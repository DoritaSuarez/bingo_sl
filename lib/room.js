'use strict';
// Un evento ("sala"): bingo, rifa o karaoke. Cada evento es independiente:
// jugadores en el namespace /b/<slug> y panel en /admin/<slug>.
// Los vecinos tienen una identidad única (people) que comparten entre eventos.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const G = require('./game');
const { resolveLines, parseYouTubeId, parseStart } = require('./songs');
const { parseLyrics } = require('./lyrics');

const FALSE_CLAIM_LOCK_MS = 20_000;
const MIN_SONGS = 24;
const TYPES = { bingo: 'Bingo', rifa: 'Rifa', karaoke: 'Karaoke' };

const newId = (bytes = 4) => crypto.randomBytes(bytes).toString('hex');
const fnOr = (ack) => (typeof ack === 'function' ? ack : () => {});
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function defaultState() {
  return {
    meta: { name: 'Evento', type: 'bingo', open: true, passHash: null, createdAt: Date.now() },
    songs: [], // bingo: { id, title, yt, start, sp, preview }
    settings: {
      clipSeconds: 10,
      defaultStart: 40,
      revealTitles: false,
      pattern: 'line',
      customMask: Array(25).fill(false),
      brand: 'Bingo y Pachanga',
      gameHeader: '',
      eventTitle: '',
      welcome: '',
      countdownSeconds: 5,
      warmup: { title: '', yt: null, start: 0, duration: 30, raw: '', lines: [] }, // (versión anterior)
    },
    // intro: null | { stage: 'countdown', endsAt }
    game: { id: 0, phase: 'setup', drawn: [], current: null, winners: [], claims: [], intro: null },
    players: {}, // token -> { token, id, name, card, marks, wins, lockUntil }
    // Rifa: tickets = { "23": idJugador }, draws = [{ number, playerId, name, prize, at }]
    raffle: { from: 1, to: 50, prize: '', open: false, tickets: {}, draws: [] },
    // Karaoke: songs = [{ id, title, yt, start, duration, raw, lines }]
    karaoke: { songs: [] },
  };
}

/** Completa un estado guardado (o parcial) con los valores por defecto. */
function normalize(s) {
  const base = defaultState();
  const st = {
    ...base, ...s,
    meta: { ...base.meta, ...s.meta },
    settings: { ...base.settings, ...s.settings, warmup: { ...base.settings.warmup, ...s.settings?.warmup } },
    game: { ...base.game, ...s.game },
    raffle: { ...base.raffle, ...s.raffle },
    karaoke: { ...base.karaoke, ...s.karaoke },
  };
  if (!TYPES[st.meta.type]) st.meta.type = 'bingo';
  if (st.game.current) st.game.current.ended = true;
  st.game.intro = null;
  return st;
}

function makeKaraokeSong(d, prev = {}) {
  const raw = (v) => String(v ?? '').trim();
  const song = { id: prev.id || 'k' + newId(4), ...prev };
  if ('title' in d) song.title = raw(d.title).slice(0, 120);
  if ('yt' in d) {
    const id = parseYouTubeId(raw(d.yt));
    if (raw(d.yt) && !id) throw new Error('Link de YouTube no válido');
    song.yt = id;
  }
  if ('start' in d) song.start = parseStart(d.start) ?? 0;
  if ('duration' in d) song.duration = Math.min(600, Math.max(5, Math.round(Number(d.duration)) || 60));
  if ('raw' in d) song.raw = String(d.raw || '').slice(0, 20000);
  song.start ??= 0; song.duration ??= 60; song.raw ??= ''; song.yt ??= null;
  if (!song.title) throw new Error('Escribe el nombre de la canción');
  song.lines = parseLyrics(song.raw, song.start, song.duration);
  return song;
}

/**
 * @param {object} o
 * @param {import('socket.io').Server} o.io
 * @param {string} o.slug
 * @param {string} o.file        archivo donde se guarda
 * @param {object} o.state       estado inicial (se normaliza)
 * @param {(pw:string)=>boolean} o.isMaster
 * @param {{get(token:string):object|null, create(name:string):object}} o.people  identidad compartida
 * @param {()=>void} o.onChange  avisa al registro que cambió algo (para los listados)
 * @param {number} o.maxPlayers
 */
function createRoom({ io, slug, file, state: initial, isMaster, people, onChange, maxPlayers = 1000 }) {
  const state = normalize(initial || {});
  const type = state.meta.type;
  const nsp = io.of('/b/' + slug);
  const adminNsp = io.of('/admin/' + slug);

  let songMap = new Map();
  const reindex = () => { songMap = new Map(state.songs.map((s) => [s.id, s])); };
  reindex();
  const byId = new Map(); // id público -> jugador
  for (const p of Object.values(state.players)) byId.set(p.id, p);
  let usedCards = new Set([...byId.values()].filter((p) => p.card).map((p) => G.cardKey(p.card)));

  // ── Guardado ──
  let saveTimer = null;
  let destroyed = false;
  function persist() {
    if (destroyed) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.error(`[${slug}] No se pudo guardar:`, e.message);
    }
  }
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; persist(); }, 1000);
  }

  // ── Vistas del estado ──
  const titleOf = (id) => songMap.get(id)?.title || '?';

  function publicIntro() {
    const i = state.game.intro;
    return i && i.stage === 'countdown' ? { stage: 'countdown', endsAt: i.endsAt } : null;
  }

  // Rifa (en memoria mientras gira)
  let raffleDrawing = null; // { endsAt, pool }
  let raffleLast = null; // { number, name, prize, at }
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

  // Karaoke (en memoria: la canción que se está cantando)
  let kCurrent = null; // { songId, playingAt, endsAt, ended }
  const kSong = (id) => state.karaoke.songs.find((s) => s.id === id);
  function publicKaraoke() {
    const s = kCurrent && kSong(kCurrent.songId);
    return {
      count: state.karaoke.songs.length,
      // Misma forma que la previa "sing" para reutilizar la vista de letras
      current: s ? { stage: 'sing', title: s.title, start: s.start, playingAt: kCurrent.playingAt, endsAt: kCurrent.endsAt, ended: !!kCurrent.ended, lines: s.lines } : null,
    };
  }

  function publicGame() {
    const g = state.game, s = state.settings, cur = g.current;
    let revealed = null;
    if (s.revealTitles) revealed = g.drawn.filter((id) => !(cur && cur.songId === id && !cur.ended)).map(titleOf);
    return {
      slug,
      type,
      open: state.meta.open,
      name: state.meta.name,
      phase: g.phase,
      gameId: g.id,
      brand: s.brand,
      gameHeader: s.gameHeader,
      eventTitle: s.eventTitle || state.meta.name,
      welcome: s.welcome,
      intro: publicIntro(),
      raffle: type === 'rifa' ? publicRaffle() : null,
      karaoke: type === 'karaoke' ? publicKaraoke() : null,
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

  const isOnline = (p) => !!nsp.adapter.rooms.get('p:' + p.id)?.size;

  function adminState() {
    const g = state.game;
    return {
      slug,
      type,
      open: state.meta.open,
      name: state.meta.name,
      hasPassword: !!state.meta.passHash,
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
      karaoke: { songs: state.karaoke.songs, current: kCurrent },
      online: nsp.sockets.size,
      minSongs: MIN_SONGS,
      patterns: G.PATTERNS,
      serverNow: Date.now(),
    };
  }

  const broadcastGame = () => nsp.emit('game', publicGame());
  let adminTimer = null;
  function adminDirty() {
    onChange?.();
    if (adminTimer) return;
    adminTimer = setTimeout(() => {
      adminTimer = null;
      adminNsp.emit('state', adminState());
      nsp.to('screens').emit('online', nsp.sockets.size);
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

  let endTimer = null, introTimer = null, raffleTimer = null, kTimer = null;
  function scheduleEnd() {
    clearTimeout(endTimer);
    const cur = state.game.current;
    if (!cur || !cur.endsAt) return;
    endTimer = setTimeout(() => {
      if (state.game.current === cur) { cur.ended = true; broadcastGame(); adminDirty(); }
    }, Math.max(0, cur.endsAt - Date.now()));
  }

  function startGame() {
    if (state.songs.length < MIN_SONGS) throw new Error(`Necesitas al menos ${MIN_SONGS} canciones (tienes ${state.songs.length}).`);
    const g = state.game;
    clearTimeout(introTimer);
    g.intro = null;
    g.id += 1; g.phase = 'playing'; g.drawn = []; g.current = null; g.winners = []; g.claims = [];
    usedCards = new Set();
    for (const p of byId.values()) {
      deal(p);
      nsp.to('p:' + p.id).emit('me', playerView(p));
    }
    broadcastGame(); save(); adminDirty();
  }

  function doDraw(song) {
    const g = state.game, now = Date.now();
    if (g.current) g.current.ended = true;
    g.drawn.push(song.id);
    g.current = {
      songId: song.id, n: g.drawn.length, drawnAt: now, ended: false,
      // Si el panel reproduce el audio, la cuenta regresiva parte cuando avisa que empezó a sonar
      endsAt: song.yt || song.preview ? null : now + state.settings.clipSeconds * 1000,
    };
    scheduleEnd();
    broadcastGame(); adminDirty(); save();
    return { song };
  }

  function needSetup() {
    if (state.game.phase !== 'setup') throw new Error('Termina la partida para cambiar la lista de canciones.');
  }
  function needPlaying() {
    if (state.game.phase !== 'playing') throw new Error('No hay una partida en curso.');
  }

  /** Agrega canciones al bingo desde texto (títulos, links o playlists de YouTube/Spotify). */
  async function addSongs(text) {
    const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 500);
    const { results, notes } = await resolveLines(lines);
    const seen = new Set(state.songs.flatMap((s) => [s.title.toLowerCase(), s.yt, s.sp].filter(Boolean)));
    let added = 0, skipped = 0;
    const failed = [];
    for (const r of results) {
      if (!r.ok) { failed.push(r.line); continue; }
      const { title, yt, start, sp, preview } = r.song;
      if (seen.has(title.toLowerCase()) || (yt && seen.has(yt)) || (sp && seen.has(sp))) { skipped++; continue; }
      seen.add(title.toLowerCase()); if (yt) seen.add(yt); if (sp) seen.add(sp);
      state.songs.push({ id: 's' + newId(4), title, yt: yt || null, start: start ?? null, sp: sp || null, preview: preview || null });
      added++;
    }
    reindex(); save(); adminDirty();
    return { added, skipped, failed, notes };
  }

  // ───────────────────────── Jugadores ─────────────────────────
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

  /** Jugador local de este evento para un vecino (lo crea si es la primera vez que entra). */
  function localPlayer(person) {
    let p = state.players[person.token];
    if (p) { p.name = person.name; return p; }
    if (byId.size >= maxPlayers) return null;
    p = { token: person.token, id: person.id, name: person.name, card: null, marks: null, wins: [], lockUntil: 0 };
    if (type === 'bingo' && state.game.phase === 'playing') deal(p);
    state.players[p.token] = p;
    byId.set(p.id, p);
    save();
    return p;
  }

  nsp.on('connection', (socket) => {
    rateLimit(socket, 15);
    socket.emit('game', publicGame());
    adminDirty();

    socket.on('screen', () => { socket.join('screens'); socket.emit('online', nsp.sockets.size); });

    socket.on('hello', (d, ack) => {
      const reply = fnOr(ack);
      const token = typeof d?.token === 'string' ? d.token : null;
      const person = token && (people.get(token) || state.players[token]);
      if (!person) return reply({ ok: false });
      const p = localPlayer(person);
      if (!p) return reply({ ok: false, error: 'Este evento está lleno' });
      attach(socket, p);
      reply({ ok: true, me: playerView(p) });
    });

    socket.on('join', (d, ack) => {
      const reply = fnOr(ack);
      const name = String(d?.name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 30);
      if (!name) return reply({ ok: false, error: 'Escribe tu nombre' });
      if (byId.size >= maxPlayers) return reply({ ok: false, error: 'Este evento está lleno' });
      const p = localPlayer(people.create(name));
      attach(socket, p);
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
        nsp.emit('winner', { name: w.name, pattern: w.pattern });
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
      if (type !== 'rifa') return reply({ ok: false, error: 'Este evento no es una rifa.' });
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
      nsp.to('p:' + p.id).emit('me', playerView(p));
      broadcastGame(); save(); adminDirty();
      reply({ ok: true, number: n, me: playerView(p) });
    });

    socket.on('disconnect', () => adminDirty());
  });

  // ───────────────────────── Panel ─────────────────────────
  const checkPassword = (pw) => {
    if (typeof pw !== 'string' || !pw) return false;
    if (isMaster(pw)) return true;
    const h = state.meta.passHash;
    return !!h && crypto.timingSafeEqual(Buffer.from(sha(pw)), Buffer.from(h));
  };

  adminNsp.use((socket, next) => {
    if (checkPassword(socket.handshake.auth?.password)) return next();
    setTimeout(() => next(new Error('Contraseña incorrecta')), 800);
  });

  adminNsp.on('connection', (socket) => {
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

    // ── Evento ──
    on('event:name', (d) => {
      const name = String(d.name || '').trim().slice(0, 60);
      if (!name) throw new Error('El nombre no puede quedar vacío.');
      state.meta.name = name;
      broadcastGame(); save(); adminDirty();
    });
    on('event:open', (d) => {
      state.meta.open = !!d.open;
      broadcastGame(); save(); adminDirty();
    });

    // ── Canciones del bingo ──
    on('songs:add', async (d) => {
      needSetup();
      return addSongs(d.text);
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

    // ── Bingo: cuenta regresiva y partida ──
    on('intro:countdown', () => {
      needSetup();
      if (state.songs.length < MIN_SONGS) throw new Error(`Necesitas al menos ${MIN_SONGS} canciones (tienes ${state.songs.length}).`);
      clearTimeout(introTimer);
      const i = { stage: 'countdown', endsAt: Date.now() + state.settings.countdownSeconds * 1000 };
      state.game.intro = i;
      introTimer = setTimeout(() => {
        if (state.game.intro !== i || state.game.phase !== 'setup') return;
        try { startGame(); } catch (e) { console.error(`[${slug}] No se pudo empezar:`, e.message); state.game.intro = null; broadcastGame(); adminDirty(); }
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
        nsp.to('p:' + p.id).emit('me', playerView(p));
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
      nsp.to('p:' + p.id).emit('kicked');
      for (const s of nsp.sockets.values()) {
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
      raffleTimer = setTimeout(() => {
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
      if (p) nsp.to('p:' + p.id).emit('me', playerView(p));
      broadcastGame(); save(); adminDirty();
    });

    on('raffle:reset', () => {
      const r = state.raffle;
      if (raffleDrawing) throw new Error('Espera a que termine el sorteo.');
      const ids = new Set(Object.values(r.tickets));
      r.tickets = {}; r.draws = []; r.open = false; raffleLast = null;
      for (const id of ids) { const p = byId.get(id); if (p) nsp.to('p:' + p.id).emit('me', playerView(p)); }
      broadcastGame(); save(); adminDirty();
    });

    on('raffle:hide', () => { raffleLast = null; broadcastGame(); adminDirty(); });

    // ── Karaoke ──
    on('karaoke:add', (d) => {
      const song = makeKaraokeSong(d);
      state.karaoke.songs.push(song);
      broadcastGame(); save(); adminDirty();
      return { song };
    });

    on('karaoke:update', (d) => {
      const i = state.karaoke.songs.findIndex((s) => s.id === d.id);
      if (i < 0) throw new Error('Canción no encontrada');
      const song = makeKaraokeSong(d, state.karaoke.songs[i]);
      state.karaoke.songs[i] = song;
      broadcastGame(); save(); adminDirty();
      return { song };
    });

    on('karaoke:remove', (d) => {
      if (kCurrent?.songId === d.id) { clearTimeout(kTimer); kCurrent = null; }
      state.karaoke.songs = state.karaoke.songs.filter((s) => s.id !== d.id);
      broadcastGame(); save(); adminDirty();
    });

    on('karaoke:move', (d) => {
      const list = state.karaoke.songs, i = list.findIndex((s) => s.id === d.id), j = i + (d.dir < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      save(); adminDirty();
    });

    /** Muestra "prepárate" con la canción elegida; el panel avisa con karaoke:playing cuando suena. */
    on('karaoke:play', (d) => {
      const s = kSong(d.id);
      if (!s) throw new Error('Canción no encontrada');
      clearTimeout(kTimer);
      kCurrent = { songId: s.id, playingAt: null, endsAt: null, ended: false };
      broadcastGame(); adminDirty();
      return { song: s };
    });

    on('karaoke:playing', () => {
      const cur = kCurrent, s = cur && kSong(cur.songId);
      if (!s) throw new Error('No hay canción elegida.');
      const now = Date.now();
      cur.playingAt = now; cur.endsAt = now + s.duration * 1000; cur.ended = false;
      clearTimeout(kTimer);
      kTimer = setTimeout(() => { if (kCurrent === cur) { cur.ended = true; broadcastGame(); adminDirty(); } }, cur.endsAt - now);
      broadcastGame(); adminDirty();
    });

    on('karaoke:stop', () => {
      clearTimeout(kTimer);
      kCurrent = null;
      broadcastGame(); adminDirty();
    });
  });

  // ───────────────────────── API para el registro ─────────────────────────
  return {
    slug,
    type,
    get name() { return state.meta.name; },
    get open() { return state.meta.open; },
    checkPassword,
    /** true si la contraseña es la propia de este evento (no la principal). */
    ownsPassword: (pw) => typeof pw === 'string' && !!state.meta.passHash && sha(pw) === state.meta.passHash,
    summary() {
      const r = state.raffle;
      const ks = kCurrent && kSong(kCurrent.songId);
      return {
        slug, type,
        name: state.meta.name,
        open: state.meta.open,
        hasPassword: !!state.meta.passHash,
        players: byId.size,
        online: nsp.sockets.size,
        createdAt: state.meta.createdAt,
        // bingo
        phase: state.game.phase,
        songs: state.songs.length,
        drawn: state.game.drawn.length,
        // rifa
        prize: r.prize,
        raffleOpen: r.open,
        taken: Object.keys(r.tickets).length,
        totalBalls: r.to - r.from + 1,
        raffleWinners: r.draws.length,
        drawing: !!raffleDrawing,
        // karaoke
        kSongs: state.karaoke.songs.length,
        kNow: ks ? ks.title : null,
      };
    },
    setName(name) { state.meta.name = name; broadcastGame(); save(); adminDirty(); },
    setOpen(open) { state.meta.open = !!open; broadcastGame(); save(); adminDirty(); },
    setPassword(pw) { state.meta.passHash = pw ? sha(pw) : null; save(); adminDirty(); },
    addSongs,
    /** Copia para duplicar: canciones, textos y configuración (sin jugadores, balotas ni partida). */
    template() {
      return JSON.parse(JSON.stringify({
        meta: { type },
        songs: state.songs,
        settings: state.settings,
        raffle: { from: state.raffle.from, to: state.raffle.to, prize: state.raffle.prize },
        karaoke: { songs: state.karaoke.songs },
      }));
    },
    /** Datos de la versión anterior (rifa y previa dentro del bingo), para separarlos en eventos propios. */
    legacyExtras() {
      return { raffle: state.raffle, warmup: state.settings.warmup, splitDone: !!state.meta.splitDone };
    },
    markSplit() { state.meta.splitDone = true; save(); },
    players: () => Object.values(state.players),
    persistNow() { clearTimeout(saveTimer); saveTimer = null; persist(); },
    destroy() {
      destroyed = true;
      clearTimeout(saveTimer); clearTimeout(adminTimer); clearTimeout(endTimer); clearTimeout(introTimer);
      clearTimeout(raffleTimer); clearTimeout(kTimer);
      nsp.emit('room:deleted');
      nsp.disconnectSockets(true);
      adminNsp.disconnectSockets(true);
      nsp.removeAllListeners(); adminNsp.removeAllListeners();
      io._nsps.delete(nsp.name);
      io._nsps.delete(adminNsp.name);
    },
  };
}

module.exports = { createRoom, normalize, defaultState, makeKaraokeSong, MIN_SONGS, TYPES };
