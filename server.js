'use strict';
// Servidor de varios bingos independientes. Cada bingo ("sala") vive en lib/room.js.
//   Jugadores:  /b/<slug>            Pantalla: /b/<slug>/pantalla
//   Panel:      /admin               (elige el bingo; la contraseña principal crea y borra bingos)
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { createRoom, normalize } = require('./lib/room');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'bingo';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ROOMS_DIR = path.join(DATA_DIR, 'rooms');
const LEGACY_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'state.json'); // versión de un solo bingo
const SEED_FILE = path.join(__dirname, 'seed.json');
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 1000;
const MAX_ROOMS = 50;
const PUB = path.join(__dirname, 'public');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const isMaster = (pw) => typeof pw === 'string' && crypto.timingSafeEqual(sha(pw), sha(ADMIN_PASSWORD));
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function slugify(name) {
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'bingo';
}

// ───────────────────────── HTTP + Socket.IO ─────────────────────────
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6, pingInterval: 20000, pingTimeout: 30000 });

// ───────────────────────── Registro de bingos ─────────────────────────
const rooms = new Map(); // slug -> room

function openRoom(slug, state) {
  const room = createRoom({
    io, slug, state, isMaster, maxPlayers: MAX_PLAYERS,
    file: path.join(ROOMS_DIR, slug + '.json'),
    onChange: notifyMasters,
  });
  rooms.set(slug, room);
  return room;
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
      console.error(`No se pudo cargar el bingo "${slug}":`, e.message);
    }
  }
  if (rooms.size) return;

  // Primer arranque: migrar el bingo único anterior, o partir del seed.json
  let initial = null, from = '';
  if (fs.existsSync(LEGACY_FILE)) {
    initial = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
    from = LEGACY_FILE;
  } else if (fs.existsSync(SEED_FILE)) {
    initial = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    from = 'seed.json';
  }
  const st = normalize(initial || {});
  const name = st.meta?.name !== 'Bingo' ? st.meta.name : (st.settings.eventTitle || 'Bingo principal');
  st.meta = { ...st.meta, name };
  const slug = initial?.meta?.slug || slugify(st.settings.gameHeader?.split(' - ')[0] || name);
  const room = openRoom(SLUG_RE.test(slug) ? slug : 'principal', st);
  room.persistNow();
  if (from === LEGACY_FILE) fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.migrado');
  console.log(`Bingo "${name}" creado en /b/${room.slug}` + (from ? ` (desde ${path.basename(from)})` : ''));
}

// ── Panel principal: listado de bingos, crear, duplicar, borrar ──
const master = io.of('/admin');
master.use((socket, next) => {
  const pw = socket.handshake.auth?.password;
  if (isMaster(pw)) { socket.data.role = 'master'; return next(); }
  const allowed = [...rooms.values()].filter((r) => r.ownsPassword(pw)).map((r) => r.slug);
  if (allowed.length) { socket.data.role = 'room'; socket.data.allowed = allowed; return next(); }
  setTimeout(() => next(new Error('Contraseña incorrecta')), 800);
});

function roomsFor(socket) {
  const list = [...rooms.values()].map((r) => r.summary()).sort((a, b) => a.createdAt - b.createdAt);
  return {
    role: socket.data.role,
    rooms: socket.data.role === 'master' ? list : list.filter((r) => socket.data.allowed.includes(r.slug)),
  };
}

let masterTimer = null;
function notifyMasters() {
  if (masterTimer) return;
  masterTimer = setTimeout(() => {
    masterTimer = null;
    for (const s of master.sockets.values()) s.emit('rooms', roomsFor(s));
  }, 1000);
}

master.on('connection', (socket) => {
  socket.emit('rooms', roomsFor(socket));
  const on = (name, fn) =>
    socket.on(name, async (d, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (socket.data.role !== 'master') throw new Error('Solo la contraseña principal puede hacer esto.');
        reply({ ok: true, ...((await fn(d || {})) || {}) });
      } catch (e) {
        reply({ ok: false, error: e.message });
      }
    });

  on('room:create', (d) => {
    const name = String(d.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Escribe el nombre del bingo.');
    if (rooms.size >= MAX_ROOMS) throw new Error(`Máximo ${MAX_ROOMS} bingos.`);
    let slug = slugify(d.slug || name);
    for (let i = 2; rooms.has(slug); i++) slug = slugify(d.slug || name) + '-' + i;

    let st;
    if (d.copyFrom) {
      const src = rooms.get(d.copyFrom);
      if (!src) throw new Error('El bingo a duplicar no existe.');
      st = src.template();
      // El título y la franja de arriba llevan el nombre del bingo nuevo (si no, la copia diría "Torre 4")
      st.settings.eventTitle = name;
      st.settings.gameHeader = name;
    } else {
      st = {
        settings: {
          eventTitle: name, gameHeader: name,
          welcome: '¡Bienvenidos al Bingo Musical! 🎶 Escribe tu nombre y prepárate para jugar.',
        },
      };
    }
    st.meta = { name, createdAt: Date.now(), passHash: null };
    const room = openRoom(slug, st);
    const pw = String(d.password || '').trim();
    if (pw) room.setPassword(pw);
    room.persistNow();
    notifyMasters();
    return { slug };
  });

  on('room:update', (d) => {
    const room = rooms.get(d.slug);
    if (!room) throw new Error('Ese bingo no existe.');
    if ('name' in d) {
      const name = String(d.name || '').trim().slice(0, 60);
      if (!name) throw new Error('El nombre no puede quedar vacío.');
      room.setName(name);
    }
    if ('password' in d) room.setPassword(String(d.password || '').trim());
    notifyMasters();
  });

  on('room:delete', (d) => {
    const room = rooms.get(d.slug);
    if (!room) throw new Error('Ese bingo no existe.');
    room.destroy();
    rooms.delete(d.slug);
    const file = path.join(ROOMS_DIR, d.slug + '.json');
    // Se guarda una copia por si fue un error
    if (fs.existsSync(file)) fs.renameSync(file, path.join(ROOMS_DIR, `${d.slug}.borrado-${Date.now()}.bak`));
    notifyMasters();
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
const roomOr404 = (req, res, next) => (rooms.has(req.params.slug) ? next() : res.status(404).sendFile(path.join(PUB, 'inicio.html')));
const joinUrl = (req) => `${baseUrl(req)}/b/${req.params.slug}`;

app.get('/health', (req, res) => {
  let online = 0;
  for (const r of rooms.values()) online += r.summary().online;
  res.json({ ok: true, bingos: rooms.size, online });
});
app.get('/api/bingos', (req, res) =>
  res.json([...rooms.values()].map((r) => r.summary()).sort((a, b) => a.createdAt - b.createdAt)
    .map(({ slug, name, phase }) => ({ slug, name, phase }))));

// Inicio: si hay un solo bingo va directo a él; si hay varios, muestra la lista
app.get('/', (req, res) => {
  if (rooms.size === 1) return res.redirect(302, '/b/' + [...rooms.keys()][0]);
  res.sendFile(path.join(PUB, 'inicio.html'));
});
app.get('/admin', (req, res) => res.sendFile(path.join(PUB, 'admin.html')));
app.get('/pantalla', (req, res) => {
  if (rooms.size === 1) return res.redirect(302, `/b/${[...rooms.keys()][0]}/pantalla`);
  res.sendFile(path.join(PUB, 'inicio.html'));
});

app.get('/b/:slug', roomOr404, (req, res) => res.sendFile(path.join(PUB, 'index.html')));
app.get('/b/:slug/pantalla', roomOr404, (req, res) => res.sendFile(path.join(PUB, 'pantalla.html')));
app.get('/b/:slug/config.json', roomOr404, (req, res) => res.json({ joinUrl: joinUrl(req), name: rooms.get(req.params.slug).name }));
app.get('/b/:slug/qr.svg', roomOr404, async (req, res, next) => {
  try {
    const svg = await QRCode.toString(joinUrl(req), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-cache').send(svg);
  } catch (e) { next(e); }
});
app.use(express.static(PUB, { index: false }));

// ───────────────────────── Arranque ─────────────────────────
loadRooms();
function persistAll() { for (const r of rooms.values()) r.persistNow(); }
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { persistAll(); process.exit(0); });

server.listen(PORT, () => {
  console.log(`🎵 Bingo musical en http://localhost:${PORT}  (panel: /admin)`);
  const ip = lanIp();
  if (ip) console.log(`   En la red local: http://${ip}:${PORT}`);
  for (const r of rooms.values()) console.log(`   • ${r.name}: /b/${r.slug}  (pantalla: /b/${r.slug}/pantalla)`);
  if (!process.env.ADMIN_PASSWORD) console.warn('⚠️  Usando la contraseña de admin por defecto "bingo". Define ADMIN_PASSWORD.');
});
