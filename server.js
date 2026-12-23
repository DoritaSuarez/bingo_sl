'use strict';
// Servidor de eventos independientes: bingos, rifas y karaokes (cada uno en lib/room.js).
//   Vecinos:   /                       un solo link: escriben su nombre una vez y ven los eventos abiertos
//              /b/<slug>              link directo a un evento     /b/<slug>/pantalla  para proyectar
//   Panel:     /admin                 eventos abiertos, crear y administrar
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { createRoom, normalize, makeKaraokeSong, TYPES } = require('./lib/room');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'bingo';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ROOMS_DIR = path.join(DATA_DIR, 'rooms');
const PEOPLE_FILE = path.join(DATA_DIR, 'people.json');
const LEGACY_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'state.json'); // versión de un solo bingo
const SEED_FILE = path.join(__dirname, 'seed.json');
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 1000;
const MAX_ROOMS = 60;
const PUB = path.join(__dirname, 'public');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const isMaster = (pw) => typeof pw === 'string' && crypto.timingSafeEqual(sha(pw), sha(ADMIN_PASSWORD));
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const newId = (bytes = 4) => crypto.randomBytes(bytes).toString('hex');
const fnOr = (ack) => (typeof ack === 'function' ? ack : () => {});
const cleanName = (s, max = 30) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

function slugify(name) {
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'evento';
}

// ───────────────────────── HTTP + Socket.IO ─────────────────────────
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6, pingInterval: 20000, pingTimeout: 30000 });

// ───────────────────────── Vecinos (identidad única) ─────────────────────────
const people = new Map(); // token -> { token, id, name, createdAt }
let peopleTimer = null;
function savePeople() {
  if (peopleTimer) return;
  peopleTimer = setTimeout(() => {
    peopleTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(PEOPLE_FILE + '.tmp', JSON.stringify([...people.values()]));
      fs.renameSync(PEOPLE_FILE + '.tmp', PEOPLE_FILE);
    } catch (e) { console.error('No se pudo guardar la lista de vecinos:', e.message); }
  }, 1000);
}
try { for (const p of JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8'))) people.set(p.token, p); } catch {}
const peopleApi = {
  get: (token) => (typeof token === 'string' ? people.get(token) || null : null),
  create(name) {
    const p = { token: newId(16), id: newId(4), name: cleanName(name), createdAt: Date.now() };
    people.set(p.token, p);
    savePeople();
    return p;
  },
};

// ───────────────────────── Registro de eventos ─────────────────────────
const rooms = new Map(); // slug -> room

function openRoom(slug, state) {
  const room = createRoom({
    io, slug, state, isMaster, people: peopleApi, maxPlayers: MAX_PLAYERS,
    file: path.join(ROOMS_DIR, slug + '.json'),
    onChange: notifyLists,
  });
  rooms.set(slug, room);
  // Los jugadores que ya existían quedan como vecinos con identidad única
  for (const p of room.players()) if (!people.has(p.token)) { people.set(p.token, { token: p.token, id: p.id, name: p.name, createdAt: Date.now() }); savePeople(); }
  return room;
}

function uniqueSlug(base) {
  let slug = slugify(base);
  for (let i = 2; rooms.has(slug); i++) slug = slugify(base) + '-' + i;
  return slug;
}

const WELCOME = {
  bingo: '¡Bienvenidos al Bingo Musical! 🎶 Escucha cada canción y márcala si está en tu cartón.',
  rifa: '¡Participa en la rifa! 🎟 Escoge tu balota y espera el sorteo.',
  karaoke: '¡A cantar! 🎤 Sigue la letra en tu celular.',
};

/** Crea un evento nuevo (bingo, rifa o karaoke). */
async function createEvent(d) {
  const type = TYPES[d.type] ? d.type : 'bingo';
  const name = cleanName(d.name, 60);
  if (!name) throw new Error('Escribe el nombre del evento.');
  if (rooms.size >= MAX_ROOMS) throw new Error(`Máximo ${MAX_ROOMS} eventos.`);
  const slug = uniqueSlug(d.slug || name);

  let st;
  if (d.copyFrom) {
    const src = rooms.get(d.copyFrom);
    if (!src) throw new Error('El evento a copiar no existe.');
    st = src.template();
  } else {
    st = { settings: { welcome: WELCOME[type] } };
  }
  st.meta = { name, type, open: true, createdAt: Date.now(), passHash: null };
  st.settings = { ...st.settings, eventTitle: name, gameHeader: name };
  if (d.clipSeconds) st.settings.clipSeconds = Math.min(60, Math.max(3, Math.round(Number(d.clipSeconds)) || 10));
  if (type === 'rifa') {
    const from = Math.round(Number(d.from ?? 1)), to = Math.round(Number(d.to ?? 50));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from || to - from + 1 > 1000) throw new Error('Rango de balotas no válido');
    st.raffle = { from, to, prize: cleanName(d.prize, 120), open: true, tickets: {}, draws: [] };
  }
  if (type === 'karaoke' && d.song?.title) st.karaoke = { songs: [...(st.karaoke?.songs || []), makeKaraokeSong(d.song)] };

  const room = openRoom(slug, st);
  const pw = String(d.password || '').trim();
  if (pw) room.setPassword(pw);
  let songs = null;
  if (type === 'bingo' && String(d.songsText || '').trim()) songs = await room.addSongs(d.songsText);
  room.persistNow();
  notifyLists();
  return { slug, songs };
}

/** La versión anterior tenía rifa y previa dentro del bingo: se separan en eventos propios (una vez). */
function splitLegacy(room) {
  if (room.type !== 'bingo') return;
  const { raffle, warmup, splitDone } = room.legacyExtras();
  if (splitDone) return;
  if (raffle.prize || Object.keys(raffle.tickets || {}).length) {
    const name = `Rifa · ${raffle.prize || room.name}`;
    openRoom(uniqueSlug('rifa-' + room.slug), normalize({
      meta: { name, type: 'rifa', open: true, createdAt: Date.now() },
      settings: { eventTitle: name, welcome: WELCOME.rifa },
      raffle: { from: raffle.from, to: raffle.to, prize: raffle.prize, open: false, tickets: {}, draws: [] },
    })).persistNow();
    console.log(`  → La rifa de "${room.name}" ahora es un evento aparte: "${name}"`);
  }
  if (warmup.yt || warmup.raw) {
    const name = `Karaoke · ${warmup.title || room.name}`;
    const song = makeKaraokeSong({ title: warmup.title || 'Canción', yt: warmup.yt || '', start: warmup.start, duration: warmup.duration, raw: warmup.raw });
    openRoom(uniqueSlug('karaoke-' + room.slug), normalize({
      meta: { name, type: 'karaoke', open: true, createdAt: Date.now() },
      settings: { eventTitle: name, welcome: WELCOME.karaoke },
      karaoke: { songs: [song] },
    })).persistNow();
    console.log(`  → La previa de "${room.name}" ahora es un karaoke aparte: "${name}"`);
  }
  room.markSplit();
}

function loadRooms() {
  fs.mkdirSync(ROOMS_DIR, { recursive: true });
  for (const f of fs.readdirSync(ROOMS_DIR)) {
    if (!f.endsWith('.json')) continue;
    const slug = f.slice(0, -5);
    if (!SLUG_RE.test(slug)) continue;
    try {
      openRoom(slug, JSON.parse(fs.readFileSync(path.join(ROOMS_DIR, f), 'utf8')));
    } catch (e) {
      console.error(`No se pudo cargar el evento "${slug}":`, e.message);
    }
  }
  if (!rooms.size) {
    // Primer arranque: migrar el bingo único anterior, o partir del seed.json
    let initial = null, from = '';
    if (fs.existsSync(LEGACY_FILE)) { initial = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')); from = LEGACY_FILE; }
    else if (fs.existsSync(SEED_FILE)) { initial = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); from = 'seed.json'; }
    if (initial) {
      const st = normalize(initial);
      const name = initial.meta?.name || st.settings.eventTitle || 'Bingo';
      st.meta = { ...st.meta, name, type: 'bingo' };
      const slug = initial.meta?.slug || slugify(st.settings.gameHeader?.split(' - ')[0] || name);
      const room = openRoom(SLUG_RE.test(slug) ? slug : 'bingo', st);
      room.persistNow();
      if (from === LEGACY_FILE) fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.migrado');
      console.log(`Bingo "${name}" creado en /b/${room.slug} (desde ${path.basename(from)})`);
    }
  }
  for (const room of [...rooms.values()]) splitLegacy(room);
}

const sortedSummaries = () => [...rooms.values()].map((r) => r.summary()).sort((a, b) => a.createdAt - b.createdAt);
/** Lo que ven los vecinos de cada evento abierto. */
const publicSummary = (s) => ({
  slug: s.slug, type: s.type, name: s.name, online: s.online,
  phase: s.phase, drawn: s.drawn, songs: s.songs,
  prize: s.prize, raffleOpen: s.raffleOpen, taken: s.taken, totalBalls: s.totalBalls, drawing: s.drawing,
  kNow: s.kNow, kSongs: s.kSongs,
});
const openEvents = () => sortedSummaries().filter((s) => s.open).map(publicSummary);

// ── Panel principal: eventos, crear, cerrar, borrar ──
const master = io.of('/admin');
master.use((socket, next) => {
  const pw = socket.handshake.auth?.password;
  if (isMaster(pw)) { socket.data.role = 'master'; return next(); }
  const allowed = [...rooms.values()].filter((r) => r.ownsPassword(pw)).map((r) => r.slug);
  if (allowed.length) { socket.data.role = 'room'; socket.data.allowed = allowed; return next(); }
  setTimeout(() => next(new Error('Contraseña incorrecta')), 800);
});

function roomsFor(socket) {
  const list = sortedSummaries();
  return {
    role: socket.data.role,
    rooms: socket.data.role === 'master' ? list : list.filter((r) => socket.data.allowed.includes(r.slug)),
  };
}

// ── Portada de los vecinos (un solo link) ──
const lobby = io.of('/lobby');

let listTimer = null;
function notifyLists() {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    for (const s of master.sockets.values()) s.emit('rooms', roomsFor(s));
    lobby.emit('events', openEvents());
  }, 800);
}

master.on('connection', (socket) => {
  socket.emit('rooms', roomsFor(socket));
  const on = (name, fn) =>
    socket.on(name, async (d, ack) => {
      const reply = fnOr(ack);
      try {
        if (socket.data.role !== 'master') throw new Error('Solo la contraseña principal puede hacer esto.');
        reply({ ok: true, ...((await fn(d || {})) || {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

  on('room:create', (d) => createEvent(d));

  on('room:update', (d) => {
    const room = rooms.get(d.slug);
    if (!room) throw new Error('Ese evento no existe.');
    if ('name' in d) {
      const name = cleanName(d.name, 60);
      if (!name) throw new Error('El nombre no puede quedar vacío.');
      room.setName(name);
    }
    if ('password' in d) room.setPassword(String(d.password || '').trim());
    if ('open' in d) room.setOpen(!!d.open);
    notifyLists();
  });

  on('room:delete', (d) => {
    const room = rooms.get(d.slug);
    if (!room) throw new Error('Ese evento no existe.');
    room.destroy();
    rooms.delete(d.slug);
    const file = path.join(ROOMS_DIR, d.slug + '.json');
    // Se guarda una copia por si fue un error
    if (fs.existsSync(file)) fs.renameSync(file, path.join(ROOMS_DIR, `${d.slug}.borrado-${Date.now()}.bak`));
    notifyLists();
  });
});

lobby.on('connection', (socket) => {
  socket.emit('events', openEvents());
  socket.on('hello', (d, ack) => {
    const p = peopleApi.get(d?.token);
    fnOr(ack)(p ? { ok: true, me: { token: p.token, name: p.name } } : { ok: false });
  });
  socket.on('register', (d, ack) => {
    const name = cleanName(d?.name);
    if (!name) return fnOr(ack)({ ok: false, error: 'Escribe tu nombre' });
    const p = peopleApi.create(name);
    fnOr(ack)({ ok: true, me: { token: p.token, name: p.name } });
  });
});

// ───────────────────────── Rutas web ─────────────────────────
function lanIp() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
}
function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  let host = req.get('host') || `localhost:${PORT}`;
  if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) {
    const ip = lanIp();
    if (ip) host = host.replace(/^(localhost|127\.0\.0\.1)/, ip);
  }
  return `${req.protocol}://${host}`;
}
const qrSvg = (url) => QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
const roomOr404 = (req, res, next) => (rooms.has(req.params.slug) ? next() : res.status(404).sendFile(path.join(PUB, 'inicio.html')));
const eventUrl = (req) => `${baseUrl(req)}/b/${req.params.slug}`;

app.get('/health', (req, res) => {
  let online = 0;
  for (const r of rooms.values()) online += r.summary().online;
  res.json({ ok: true, eventos: rooms.size, online, vecinos: people.size });
});
app.get('/api/eventos', (req, res) => res.json(openEvents()));
app.get('/api/bingos', (req, res) => res.json(openEvents())); // nombre anterior

// Portada de los vecinos: un solo link para todos los eventos
app.get('/', (req, res) => res.sendFile(path.join(PUB, 'inicio.html')));
app.get('/config.json', (req, res) => res.json({ joinUrl: baseUrl(req) + '/' }));
app.get('/qr.svg', async (req, res, next) => {
  try { res.type('image/svg+xml').set('Cache-Control', 'no-cache').send(await qrSvg(baseUrl(req) + '/')); } catch (e) { next(e); }
});
app.get('/admin', (req, res) => res.sendFile(path.join(PUB, 'admin.html')));
app.get('/pantalla', (req, res) => res.sendFile(path.join(PUB, 'inicio.html')));

app.get('/b/:slug', roomOr404, (req, res) => res.sendFile(path.join(PUB, 'index.html')));
app.get('/b/:slug/pantalla', roomOr404, (req, res) => res.sendFile(path.join(PUB, 'pantalla.html')));
app.get('/b/:slug/config.json', roomOr404, (req, res) =>
  res.json({ joinUrl: eventUrl(req), homeUrl: baseUrl(req) + '/', name: rooms.get(req.params.slug).name }));
app.get('/b/:slug/qr.svg', roomOr404, async (req, res, next) => {
  try { res.type('image/svg+xml').set('Cache-Control', 'no-cache').send(await qrSvg(eventUrl(req))); } catch (e) { next(e); }
});
app.use(express.static(PUB, { index: false }));

// ───────────────────────── Arranque ─────────────────────────
loadRooms();
function persistAll() {
  for (const r of rooms.values()) r.persistNow();
  try { fs.writeFileSync(PEOPLE_FILE, JSON.stringify([...people.values()])); } catch {}
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { persistAll(); process.exit(0); });

server.listen(PORT, () => {
  console.log(`🎵 Bingo y Pachanga en http://localhost:${PORT}  (panel: /admin)`);
  const ip = lanIp();
  if (ip) console.log(`   Link para los vecinos en la red local: http://${ip}:${PORT}/`);
  for (const r of rooms.values()) console.log(`   • ${TYPES[r.type]} "${r.name}": /b/${r.slug}${r.open ? '' : ' (cerrado)'}`);
  if (!process.env.ADMIN_PASSWORD) console.warn('⚠️  Usando la contraseña de admin por defecto "bingo". Define ADMIN_PASSWORD.');
});
