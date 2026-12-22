'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const G = require('./lib/game');
const { resolveLines, parseYouTubeId, parseStart } = require('./lib/songs');
const { parseLyrics } = require('./lib/lyrics');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'bingo';
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 1000;
const FALSE_CLAIM_LOCK_MS = 20_000;
const MIN_SONGS = 24;
const PUB = path.join(__dirname, 'public');

// ───────────────────────── Estado ─────────────────────────
function defaultState() {
  return {
    songs: [], // { id, title, yt, start }
    settings: {
      clipSeconds: 10,
      defaultStart: 40,
      revealTitles: false,
      pattern: 'line',
      customMask: Array(25).fill(false),
      brand: 'Salitre Living',
      gameHeader: 'Torre 4 - Novenitas 2026 - SL',
      eventTitle: 'Bingo Novena · Día 7 · Torre 4',
      welcome:
        'Gracias, vecinos, por participar de esta actividad. Esperamos que la lechona y la novena hayan sido de tu agrado… ¡Vamos por esos premios! Aquí te traemos el Bingo Musical 🎶',
      countdownSeconds: 5,
      // Canción de calentamiento: lines = [{ t, text }] con t = segundo del video
      warmup: { title: '', yt: null, start: 0, duration: 30, raw: '', lines: [] },
    },
    // intro: null | { stage: 'sing', playingAt, endsAt, ended } | { stage: 'countdown', endsAt }
    game: { id: 0, phase: 'setup', drawn: [], current: null, winners: [], claims: [], intro: null },
    players: {}, // token -> { token, id, name, card, marks, wins, lockUntil }
    // Rifa: tickets = { "23": idJugador }, draws = [{ number, playerId, name, prize, at }]
    raffle: { from: 1, to: 50, prize: '', open: false, tickets: {}, draws: [] },
  };
}

const SEED_FILE = path.join(__dirname, 'seed.json');

function loadState() {
  const base = defaultState();
  try {
    let s;
    if (!fs.existsSync(DATA_FILE) && fs.existsSync(SEED_FILE)) {
      // Primer arranque en un servidor nuevo: canciones y ajustes desde seed.json
      s = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
      console.log('Cargando canciones y ajustes iniciales desde seed.json');
    } else {
      s = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
    const st = {
      ...base, ...s,
      settings: { ...base.settings, ...s.settings },
      game: { ...base.game, ...s.game },
      raffle: { ...base.raffle, ...s.raffle },
    };
    if (st.game.current) st.game.current.ended = true;
    st.game.intro = null;
    console.log(`Estado cargado: ${st.songs.length} canciones, ${Object.keys(st.players).length} jugadores`);
    return st;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('No se pudo leer el estado guardado:', e.message);
    return base;
  }
}

const state = loadState();
let songMap = new Map();
const reindex = () => { songMap = new Map(state.songs.map((s) => [s.id, s])); };
reindex();
const byId = new Map(); // id público -> jugador
for (const p of Object.values(state.players)) byId.set(p.id, p);
let usedCards = new Set();
const rebuildUsedCards = () => {
  usedCards = new Set([...byId.values()].filter((p) => p.card).map((p) => G.cardKey(p.card)));
};
rebuildUsedCards();

function persist() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error('No se pudo guardar el estado:', e.message);
  }
}
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persist(); }, 1000);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { persist(); process.exit(0); });

const newId = (bytes = 4) => crypto.randomBytes(bytes).toString('hex');

// ───────────────────────── HTTP ─────────────────────────
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');

function lanIp() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
}
function joinUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL.replace(/\/?$/, '/');
  let host = req.get('host') || `localhost:${PORT}`;
  if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) {
    const ip = lanIp();
    if (ip) host = host.replace(/^(localhost|127\.0\.0\.1)/, ip);
  }
  return `${req.protocol}://${host}/`;
}

app.get('/health', (req, res) => res.json({ ok: true, online: io.of('/').sockets.size }));
app.get('/config.json', (req, res) => res.json({ joinUrl: joinUrl(req) }));
app.get('/qr.svg', async (req, res, next) => {
  try {
    const svg = await QRCode.toString(joinUrl(req), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-cache').send(svg);
  } catch (e) { next(e); }
});
app.get('/admin', (req, res) => res.sendFile(path.join(PUB, 'admin.html')));
app.get('/pantalla', (req, res) => res.sendFile(path.join(PUB, 'pantalla.html')));
app.use(express.static(PUB));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6, pingInterval: 20000, pingTimeout: 30000 });

// ───────────────────────── Vistas del estado ─────────────────────────
const titleOf = (id) => songMap.get(id)?.title || '?';

function publicGame() {
  const g = state.game, s = state.settings, cur = g.current;
  let revealed = null;
  if (s.revealTitles) {
    revealed = g.drawn.filter((id) => !(cur && cur.songId === id && !cur.ended)).map(titleOf);
  }
  return {
    phase: g.phase,
    gameId: g.id,
    brand: s.brand,
    gameHeader: s.gameHeader,
    eventTitle: s.eventTitle,
    welcome: s.welcome,
    intro: publicIntro(),
    raffle: publicRaffle(),
    pattern: s.pattern,
    patternName: G.PATTERNS[s.pattern],
    mask: s.customMask,
    total: state.songs.length,
    drawnCount: g.drawn.length,
    clipSeconds: s.clipSeconds,
    current: cur
      ? { n: cur.n, drawnAt: cur.drawnAt, endsAt: cur.endsAt, ended: !!cur.ended,
          title: s.revealTitles && cur.ended ? titleOf(cur.songId) : null }
      : null,
    revealed,
    winners: g.winners.map((w) => ({ name: w.name, pattern: w.pattern, n: w.n })),
    serverNow: Date.now(),
  };
}

function publicIntro() {
  const i = state.game.intro;
  if (!i) return null;
  if (i.stage === 'countdown') return { stage: 'countdown', endsAt: i.endsAt };
  const w = state.settings.warmup;
  return { stage: 'sing', title: w.title, start: w.start, playingAt: i.playingAt, endsAt: i.endsAt, ended: !!i.ended, lines: w.lines };
}

// ── Rifa ──
let raffleDrawing = null; // { endsAt, pool } mientras giran los números
let raffleLast = null; // { number, name, prize, at } último resultado, para mostrarlo
const raffleNumberOf = (p) => {
  for (const [n, id] of Object.entries(state.raffle.tickets)) if (id === p.id) return Number(n);
  return null;
};
function publicRaffle() {
  const r = state.raffle;
  return {
    open: r.open, from: r.from, to: r.to, prize: r.prize,
    taken: Object.keys(r.tickets).map(Number),
    winners: r.draws.map((d) => ({ number: d.number, name: d.name, prize: d.prize })),
    drawing: raffleDrawing,
    last: raffleLast,
  };
}

function playerView(p) {
  return {
    token: p.token,
    id: p.id,
    name: p.name,
    raffleNumber: raffleNumberOf(p),
    card: p.card ? p.card.map((id) => (id === null ? null : titleOf(id))) : null,
    marks: p.marks || null,
    lockUntil: p.lockUntil || 0,
    gameId: state.game.id,
  };
}

const isOnline = (p) => !!io.of('/').adapter.rooms.get('p:' + p.id)?.size;

function adminState() {
  const g = state.game;
  return {
    songs: state.songs,
    settings: state.settings,
    game: {
      phase: g.phase, id: g.id, drawn: g.drawn, current: g.current, intro: g.intro,
      winners: g.winners, claims: g.claims.slice(-60).reverse(),
    },
    players: [...byId.values()].map((p) => ({
      id: p.id, name: p.name, online: isOnline(p), hasCard: !!p.card,
      marks: p.marks ? p.marks.filter(Boolean).length - 1 : 0,
      wins: (p.wins || []).length,
    })),
    raffle: {
      ...state.raffle,
      drawing: raffleDrawing,
      participants: Object.entries(state.raffle.tickets)
        .map(([n, id]) => {
          const p = byId.get(id);
          return { number: Number(n), id, name: p?.name || '?', online: p ? isOnline(p) : false };
        })
        .sort((a, b) => a.number - b.number),
    },
    online: io.of('/').sockets.size,
    minSongs: MIN_SONGS,
    patterns: G.PATTERNS,
    serverNow: Date.now(),
  };
}

const broadcastGame = () => io.emit('game', publicGame());
let adminTimer = null;
function adminDirty() {
  if (adminTimer) return;
  adminTimer = setTimeout(() => {
    adminTimer = null;
    io.of('/admin').emit('state', adminState());
    io.to('screens').emit('online', io.of('/').sockets.size);
  }, 400);
}

function deal(p) {
  const ids = state.songs.map((s) => s.id);
  let card, key, tries = 0;
  do { card = G.makeCard(ids); key = G.cardKey(card); } while (usedCards.has(key) && ++tries < 20);
  usedCards.add(key);
  p.card = card;
  p.marks = Array(25).fill(false);
  p.marks[G.FREE] = true;
  p.wins = [];
  p.lockUntil = 0;
}

let endTimer = null;
function scheduleEnd() {
  clearTimeout(endTimer);
  const cur = state.game.current;
  if (!cur || !cur.endsAt) return;
  endTimer = setTimeout(() => {
    if (state.game.current === cur) { cur.ended = true; broadcastGame(); adminDirty(); }
  }, Math.max(0, cur.endsAt - Date.now()));
}

// ───────────────────────── Jugadores ─────────────────────────
const fnOr = (ack) => (typeof ack === 'function' ? ack : () => {});

function rateLimit(socket, max) {
  let count = 0, t = Date.now();
  socket.use((packet, next) => {
    const now = Date.now();
    if (now - t > 1000) { t = now; count = 0; }
    if (++count > max) return; // se ignora el exceso
    next();
  });
}

function attach(socket, p) {
  if (socket.data.player && socket.data.player !== p) socket.leave('p:' + socket.data.player.id);
  socket.data.player = p;
  socket.join('p:' + p.id);
  adminDirty();
}

io.on('connection', (socket) => {
  rateLimit(socket, 15);
  socket.emit('game', publicGame());

  socket.on('screen', () => { socket.join('screens'); socket.emit('online', io.of('/').sockets.size); });

  socket.on('hello', (d, ack) => {
    const reply = fnOr(ack);
    const p = typeof d?.token === 'string' ? state.players[d.token] : null;
    if (!p) return reply({ ok: false });
    attach(socket, p);
    reply({ ok: true, me: playerView(p) });
  });

  socket.on('join', (d, ack) => {
    const reply = fnOr(ack);
    const name = String(d?.name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 30);
    if (!name) return reply({ ok: false, error: 'Escribe tu nombre' });
    if (byId.size >= MAX_PLAYERS) return reply({ ok: false, error: 'El bingo está lleno' });
    const p = { token: newId(16), id: newId(4), name, card: null, marks: null, wins: [], lockUntil: 0 };
    if (state.game.phase === 'playing') deal(p);
    state.players[p.token] = p;
    byId.set(p.id, p);
    attach(socket, p);
    save();
    reply({ ok: true, me: playerView(p) });
  });

  socket.on('mark', (d) => {
    const p = socket.data.player;
    if (!p || !p.card || state.game.phase !== 'playing') return;
    const i = d?.i;
    if (!Number.isInteger(i) || i < 0 || i > 24 || i === G.FREE) return;
    p.marks[i] = !!d.on;
    save();
    socket.to('p:' + p.id).emit('marks', p.marks); // sincroniza otras pestañas del mismo jugador
  });

  socket.on('claim', (_d, ack) => {
    const reply = fnOr(ack);
    const p = socket.data.player, g = state.game, s = state.settings;
    if (!p || !p.card || g.phase !== 'playing') return reply({ ok: false, reason: 'No hay una partida en curso.' });
    const now = Date.now();
    if (p.lockUntil > now)
      return reply({ ok: false, reason: 'Espera un momento antes de volver a cantar.', lockUntil: p.lockUntil });
    if (s.pattern === 'custom' && !s.customMask.some(Boolean))
      return reply({ ok: false, reason: 'El animador aún no define la figura.' });
    const key = G.patternKey(s.pattern, s.customMask);
    const patternName = G.PATTERNS[s.pattern];
    if ((p.wins || []).includes(key)) return reply({ ok: false, reason: `Ya ganaste "${patternName}" en esta partida 🎉` });

    const res = G.checkClaim(p.card, p.marks, new Set(g.drawn), s.pattern, s.customMask);
    g.claims.push({ at: now, name: p.name, playerId: p.id, ok: res.ok, pattern: patternName, reason: res.reason || null });
    if (g.claims.length > 200) g.claims.splice(0, g.claims.length - 200);
    if (res.ok) {
      p.wins = [...(p.wins || []), key];
      const w = { name: p.name, playerId: p.id, pattern: patternName, n: g.drawn.length, at: now };
      g.winners.push(w);
      io.emit('winner', { name: w.name, pattern: w.pattern });
      broadcastGame();
      reply({ ok: true, pattern: patternName });
    } else {
      p.lockUntil = now + FALSE_CLAIM_LOCK_MS;
      reply({ ok: false, reason: res.reason, lockUntil: p.lockUntil });
    }
    save();
    adminDirty();
  });

  // Rifa: el jugador confirma que pagó y escoge (o pide al azar) una balota
  socket.on('raffle:pick', (d, ack) => {
    const reply = fnOr(ack);
    const p = socket.data.player, r = state.raffle;
    if (!p) return reply({ ok: false, error: 'Primero escribe tu nombre.' });
    if (!r.open) return reply({ ok: false, error: 'La rifa está cerrada.' });
    if (d?.paid !== true) return reply({ ok: false, error: 'Marca la casilla "Ya pagué mi cuota".' });
    if (raffleNumberOf(p) !== null) return reply({ ok: false, error: 'Ya tienes una balota.', me: playerView(p) });
    let n;
    if (d.random) {
      const free = [];
      for (let i = r.from; i <= r.to; i++) if (!r.tickets[i]) free.push(i);
      if (!free.length) return reply({ ok: false, error: 'Ya no quedan balotas libres.' });
      n = free[crypto.randomInt(free.length)];
    } else {
      n = Number(d.number);
      if (!Number.isInteger(n) || n < r.from || n > r.to) return reply({ ok: false, error: 'Esa balota no existe.' });
      if (r.tickets[n]) return reply({ ok: false, error: `La balota ${n} ya la tomó otra persona. Escoge otra.` });
    }
    r.tickets[n] = p.id;
    io.to('p:' + p.id).emit('me', playerView(p));
    broadcastGame(); save(); adminDirty();
    reply({ ok: true, number: n, me: playerView(p) });
  });

  socket.on('disconnect', () => adminDirty());
});

// ───────────────────────── Admin ─────────────────────────
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const admin = io.of('/admin');
admin.use((socket, next) => {
  const pw = socket.handshake.auth?.password;
  if (typeof pw === 'string' && crypto.timingSafeEqual(hash(pw), hash(ADMIN_PASSWORD))) return next();
  setTimeout(() => next(new Error('Contraseña incorrecta')), 800);
});

function needSetup() {
  if (state.game.phase !== 'setup') throw new Error('Termina la partida para cambiar la lista de canciones.');
}
function needPlaying() {
  if (state.game.phase !== 'playing') throw new Error('No hay una partida en curso.');
}

let introTimer = null;
function startGame() {
  if (state.songs.length < MIN_SONGS) throw new Error(`Necesitas al menos ${MIN_SONGS} canciones (tienes ${state.songs.length}).`);
  const g = state.game;
  clearTimeout(introTimer);
  g.intro = null;
  g.id += 1; g.phase = 'playing'; g.drawn = []; g.current = null; g.winners = []; g.claims = [];
  usedCards = new Set();
  for (const p of byId.values()) {
    deal(p);
    io.to('p:' + p.id).emit('me', playerView(p));
  }
  broadcastGame(); save(); adminDirty();
}

function doDraw(song) {
  const g = state.game, now = Date.now();
  if (g.current) g.current.ended = true;
  g.drawn.push(song.id);
  g.current = {
    songId: song.id, n: g.drawn.length, drawnAt: now, ended: false,
    // Con YouTube la cuenta regresiva parte cuando el panel avisa que empezó a sonar
    endsAt: song.yt ? null : now + state.settings.clipSeconds * 1000,
  };
  scheduleEnd();
  broadcastGame();
  adminDirty();
  save();
  return { song };
}

admin.on('connection', (socket) => {
  socket.emit('state', adminState());
  const on = (name, fn) =>
    socket.on(name, async (d, ack) => {
      const reply = fnOr(ack);
      try {
        const r = await fn(d || {});
        reply({ ok: true, ...(r || {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

  on('songs:add', async (d) => {
    needSetup();
    const lines = String(d.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 500);
    const results = await resolveLines(lines);
    needSetup();
    const seen = new Set(state.songs.flatMap((s) => [s.title.toLowerCase(), s.yt].filter(Boolean)));
    let added = 0, skipped = 0;
    const failed = [];
    for (const r of results) {
      if (!r.ok) { failed.push(r.line); continue; }
      const { title, yt, start } = r.song;
      if (seen.has(title.toLowerCase()) || (yt && seen.has(yt))) { skipped++; continue; }
      seen.add(title.toLowerCase()); if (yt) seen.add(yt);
      state.songs.push({ id: 's' + newId(4), title, yt: yt || null, start });
      added++;
    }
    reindex(); save(); adminDirty();
    return { added, skipped, failed };
  });

  on('songs:update', (d) => {
    const s = songMap.get(d.id);
    if (!s) throw new Error('Canción no encontrada');
    if ('title' in d) {
      needSetup();
      const t = String(d.title).trim().slice(0, 120);
      if (!t) throw new Error('El título no puede quedar vacío');
      s.title = t;
    }
    if ('yt' in d) {
      const raw = String(d.yt || '').trim();
      const id = parseYouTubeId(raw);
      if (raw && !id) throw new Error('Link de YouTube no válido');
      s.yt = id;
    }
    if ('start' in d) s.start = parseStart(d.start);
    save(); adminDirty();
  });

  on('songs:remove', (d) => {
    needSetup();
    state.songs = state.songs.filter((s) => s.id !== d.id);
    reindex(); save(); adminDirty();
  });

  on('songs:clear', () => {
    needSetup();
    state.songs = []; reindex(); save(); adminDirty();
  });

  on('settings:set', (d) => {
    const s = state.settings;
    if ('clipSeconds' in d) s.clipSeconds = Math.min(60, Math.max(3, Math.round(Number(d.clipSeconds)) || 10));
    if ('defaultStart' in d) s.defaultStart = Math.min(600, Math.max(0, Math.round(Number(d.defaultStart)) || 0));
    if ('revealTitles' in d) s.revealTitles = !!d.revealTitles;
    if ('pattern' in d) {
      if (!G.PATTERNS[d.pattern]) throw new Error('Figura no válida');
      s.pattern = d.pattern;
    }
    if ('customMask' in d) {
      if (!Array.isArray(d.customMask) || d.customMask.length !== 25) throw new Error('Figura no válida');
      s.customMask = d.customMask.map(Boolean);
    }
    if ('brand' in d) s.brand = String(d.brand || '').trim().slice(0, 60);
    if ('gameHeader' in d) s.gameHeader = String(d.gameHeader || '').trim().slice(0, 80);
    if ('eventTitle' in d) s.eventTitle = String(d.eventTitle || '').trim().slice(0, 80);
    if ('welcome' in d) s.welcome = String(d.welcome || '').trim().slice(0, 600);
    if ('countdownSeconds' in d) s.countdownSeconds = Math.min(60, Math.max(3, Math.round(Number(d.countdownSeconds)) || 5));
    broadcastGame(); save(); adminDirty();
  });

  // ── Previa: canción para cantar + cuenta regresiva ──
  on('warmup:set', (d) => {
    const w = state.settings.warmup;
    if ('title' in d) w.title = String(d.title || '').trim().slice(0, 120);
    if ('yt' in d) {
      const raw = String(d.yt || '').trim();
      const id = parseYouTubeId(raw);
      if (raw && !id) throw new Error('Link de YouTube no válido');
      w.yt = id;
    }
    if ('start' in d) w.start = parseStart(d.start) ?? 0;
    if ('duration' in d) w.duration = Math.min(120, Math.max(5, Math.round(Number(d.duration)) || 30));
    if ('raw' in d) w.raw = String(d.raw || '').slice(0, 20000);
    w.lines = parseLyrics(w.raw, w.start, w.duration);
    broadcastGame(); save(); adminDirty();
    return { lines: w.lines.length, warmup: w };
  });

  on('intro:sing', () => {
    needSetup();
    clearTimeout(introTimer);
    state.game.intro = { stage: 'sing', playingAt: null, endsAt: null, ended: false };
    broadcastGame(); adminDirty();
    return { warmup: state.settings.warmup };
  });

  on('intro:playing', () => {
    const i = state.game.intro;
    if (!i || i.stage !== 'sing') throw new Error('La previa no está activa.');
    const now = Date.now();
    i.playingAt = now;
    i.endsAt = now + state.settings.warmup.duration * 1000;
    i.ended = false;
    clearTimeout(introTimer);
    introTimer = setTimeout(() => {
      if (state.game.intro === i) { i.ended = true; broadcastGame(); adminDirty(); }
    }, i.endsAt - now);
    broadcastGame(); adminDirty();
  });

  on('intro:countdown', () => {
    needSetup();
    if (state.songs.length < MIN_SONGS) throw new Error(`Necesitas al menos ${MIN_SONGS} canciones (tienes ${state.songs.length}).`);
    clearTimeout(introTimer);
    const i = { stage: 'countdown', endsAt: Date.now() + state.settings.countdownSeconds * 1000 };
    state.game.intro = i;
    introTimer = setTimeout(() => {
      if (state.game.intro !== i || state.game.phase !== 'setup') return;
      try { startGame(); } catch (e) { console.error('No se pudo empezar:', e.message); state.game.intro = null; broadcastGame(); adminDirty(); }
    }, i.endsAt - Date.now());
    broadcastGame(); adminDirty();
  });

  on('intro:clear', () => {
    clearTimeout(introTimer);
    state.game.intro = null;
    broadcastGame(); adminDirty();
  });

  on('game:start', () => {
    needSetup();
    startGame();
  });

  on('game:end', () => {
    const g = state.game;
    clearTimeout(endTimer);
    clearTimeout(introTimer);
    g.intro = null;
    g.phase = 'setup'; g.current = null;
    for (const p of byId.values()) {
      p.card = null; p.marks = null; p.wins = []; p.lockUntil = 0;
      io.to('p:' + p.id).emit('me', playerView(p));
    }
    usedCards = new Set();
    broadcastGame(); save(); adminDirty();
  });

  on('draw:next', () => {
    needPlaying();
    const drawn = new Set(state.game.drawn);
    const left = state.songs.filter((s) => !drawn.has(s.id));
    if (!left.length) throw new Error('Ya sonaron todas las canciones.');
    return doDraw(left[crypto.randomInt(left.length)]);
  });

  on('draw:pick', (d) => {
    needPlaying();
    const s = songMap.get(d.songId);
    if (!s) throw new Error('Canción no encontrada');
    if (state.game.drawn.includes(s.id)) throw new Error('Esa canción ya sonó.');
    return doDraw(s);
  });

  on('draw:undo', () => {
    needPlaying();
    const g = state.game;
    if (!g.drawn.length) throw new Error('No hay nada que deshacer.');
    g.drawn.pop();
    g.current = null;
    clearTimeout(endTimer);
    broadcastGame(); save(); adminDirty();
  });

  on('clip:playing', () => {
    const cur = state.game.current;
    if (!cur) throw new Error('No hay canción actual.');
    cur.endsAt = Date.now() + state.settings.clipSeconds * 1000;
    cur.ended = false;
    scheduleEnd(); broadcastGame(); adminDirty();
  });

  on('clip:stop', () => {
    const cur = state.game.current;
    if (!cur) return;
    cur.endsAt = Date.now(); cur.ended = true;
    clearTimeout(endTimer);
    broadcastGame(); adminDirty();
  });

  on('winner:remove', (d) => {
    const g = state.game;
    const w = g.winners[d.index];
    if (!w) throw new Error('Ganador no encontrado');
    g.winners.splice(d.index, 1);
    const p = byId.get(w.playerId);
    if (p && p.wins) p.wins.pop();
    broadcastGame(); save(); adminDirty();
  });

  on('player:remove', (d) => {
    const p = byId.get(d.id);
    if (!p) throw new Error('Jugador no encontrado');
    io.to('p:' + p.id).emit('kicked');
    for (const s of io.of('/').sockets.values()) {
      if (s.data.player === p) { s.data.player = null; s.leave('p:' + p.id); }
    }
    delete state.players[p.token];
    byId.delete(p.id);
    const n = raffleNumberOf(p);
    if (n !== null) { delete state.raffle.tickets[n]; broadcastGame(); }
    save(); adminDirty();
  });

  // ── Rifa ──
  on('raffle:set', (d) => {
    const r = state.raffle;
    if ('prize' in d) r.prize = String(d.prize || '').trim().slice(0, 120);
    if ('from' in d || 'to' in d) {
      const from = Math.round(Number(d.from ?? r.from)), to = Math.round(Number(d.to ?? r.to));
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from) throw new Error('Rango no válido');
      if (to - from + 1 > 1000) throw new Error('Máximo 1000 balotas');
      if ((from !== r.from || to !== r.to) && Object.keys(r.tickets).length)
        throw new Error('Ya hay balotas tomadas. Reinicia la rifa para cambiar el rango.');
      r.from = from; r.to = to;
    }
    broadcastGame(); save(); adminDirty();
  });

  on('raffle:open', (d) => {
    state.raffle.open = !!d.open;
    broadcastGame(); save(); adminDirty();
  });

  on('raffle:draw', () => {
    const r = state.raffle;
    if (raffleDrawing) throw new Error('Ya se está rifando.');
    const won = new Set(r.draws.map((x) => x.number));
    const pool = Object.keys(r.tickets).map(Number).filter((n) => !won.has(n));
    if (!pool.length) throw new Error('No hay balotas tomadas para rifar (o ya ganaron todas).');
    r.open = false; // al rifar se cierra la inscripción
    raffleDrawing = { endsAt: Date.now() + 6000, pool };
    raffleLast = null;
    setTimeout(() => {
      const number = pool[crypto.randomInt(pool.length)];
      const p = byId.get(r.tickets[number]);
      const draw = { number, playerId: r.tickets[number], name: p?.name || '?', prize: r.prize, at: Date.now() };
      r.draws.push(draw);
      raffleDrawing = null;
      raffleLast = { number, name: draw.name, prize: draw.prize, at: draw.at };
      broadcastGame(); save(); adminDirty();
    }, raffleDrawing.endsAt - Date.now());
    broadcastGame(); adminDirty();
  });

  on('raffle:remove', (d) => {
    const r = state.raffle, id = r.tickets[d.number];
    if (!id) throw new Error('Esa balota está libre.');
    delete r.tickets[d.number];
    const p = byId.get(id);
    if (p) io.to('p:' + p.id).emit('me', playerView(p));
    broadcastGame(); save(); adminDirty();
  });

  on('raffle:reset', () => {
    const r = state.raffle;
    if (raffleDrawing) throw new Error('Espera a que termine el sorteo.');
    const ids = new Set(Object.values(r.tickets));
    r.tickets = {}; r.draws = []; r.open = false; raffleLast = null;
    for (const id of ids) { const p = byId.get(id); if (p) io.to('p:' + p.id).emit('me', playerView(p)); }
    broadcastGame(); save(); adminDirty();
  });

  on('raffle:hide', () => { raffleLast = null; broadcastGame(); adminDirty(); });
});

server.listen(PORT, () => {
  console.log(`🎵 Bingo musical en http://localhost:${PORT}`);
  const ip = lanIp();
  if (ip) console.log(`   En la red local: http://${ip}:${PORT}  (panel: /admin, pantalla: /pantalla)`);
  if (!process.env.ADMIN_PASSWORD) console.warn('⚠️  Usando la contraseña de admin por defecto "bingo". Define ADMIN_PASSWORD.');
});
