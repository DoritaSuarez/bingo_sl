'use strict';
// Simula N jugadores conectados a la vez y mide cuánto tarda cada canción en llegarles.
// Uso:  N=250 URL=http://localhost:3000 ADMIN_PASSWORD=bingo [SLUG=torre-4] node scripts/loadtest.js
// ⚠️ Termina la partida en curso y agrega canciones de prueba: úsalo contra un servidor de pruebas.
const { io } = require('socket.io-client');

const URL = process.env.URL || 'http://localhost:3000';
const N = Number(process.env.N) || 250;
const DRAWS = Number(process.env.DRAWS) || 25;
const PW = process.env.ADMIN_PASSWORD || 'bingo';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))] : NaN;

async function main() {
  const SLUG = process.env.SLUG || (await (await fetch(URL + '/api/bingos')).json())[0]?.slug;
  if (!SLUG) throw new Error('No hay bingos en el servidor');
  console.log('Bingo de prueba: /b/' + SLUG);
  const admin = io(URL + '/admin/' + SLUG, { auth: { password: PW }, transports: ['websocket'] });
  let adminState = null;
  admin.on('state', (s) => (adminState = s));
  await new Promise((res, rej) => { admin.once('connect', res); admin.once('connect_error', rej); });
  const call = (ev, d) => new Promise((r) => admin.emit(ev, d || {}, r));
  while (!adminState) await sleep(50);

  await call('game:end');
  if (adminState.songs.length < 75) {
    const text = Array.from({ length: 75 }, (_, i) => `Canción de prueba ${i + 1} - Artista ${i + 1}`).join('\n');
    await call('songs:add', { text });
  }
  await call('settings:set', { pattern: 'line', clipSeconds: 10 });

  // ── Conectar jugadores en ráfaga (como cuando todos escanean el QR a la vez) ──
  console.log(`Conectando ${N} jugadores…`);
  const bots = [];
  const t0 = Date.now();
  await Promise.all(Array.from({ length: N }, async (_, i) => {
    await sleep(Math.random() * 3000);
    const s = io(URL + '/b/' + SLUG, { reconnection: true, forceNew: true });
    const bot = { i, s, me: null, seen: new Map(), disconnects: 0 };
    bots.push(bot);
    s.on('disconnect', () => bot.disconnects++);
    s.on('me', (m) => (bot.me = m));
    s.on('game', (g) => {
      if (g.current && !bot.seen.has(g.current.n)) bot.seen.set(g.current.n, Date.now() - g.current.drawnAt);
    });
    await new Promise((res) => s.once('connect', res));
    const r = await new Promise((res) => s.emit('join', { name: `Bot ${i}` }, res));
    bot.me = r.me;
  }));
  console.log(`  ${N} conectados y registrados en ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const t1 = Date.now();
  await call('game:start');
  while (bots.some((b) => !b.me?.card)) {
    if (Date.now() - t1 > 15000) throw new Error('No todos recibieron cartón');
    await sleep(50);
  }
  console.log(`  Cartones repartidos a todos en ${Date.now() - t1} ms`);
  const uniq = new Set(bots.map((b) => [...b.me.card].sort().join('|')));
  console.log(`  Cartones distintos: ${uniq.size}/${N}`);

  // ── Ronda: el bot 0 marca la fila de arriba con las canciones que va a sonar ──
  const titleToId = new Map(adminState.songs.map((s) => [s.title, s.id]));
  // esperar estado admin fresco con las canciones de prueba
  await sleep(600);
  for (const s of adminState.songs) titleToId.set(s.title, s.id);
  const target = bots[0].me.card.slice(0, 5).map((t) => titleToId.get(t));

  let falseOk = 0, falseRejected = 0;
  for (let d = 0; d < DRAWS; d++) {
    const r = d < 5 ? await call('draw:pick', { songId: target[d] }) : await call('draw:next');
    if (!r.ok) throw new Error('Fallo al sacar canción: ' + r.error);
    await call('clip:playing');
    // Todos marcan algo al mismo tiempo (ráfaga de eventos)
    for (const b of bots) {
      if (b.i === 0) continue;
      b.s.emit('mark', { i: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13][Math.floor(Math.random() * 13)], on: true });
    }
    // Algunos tramposos cantan bingo sin tenerlo
    if (d === 3) {
      const res = await Promise.all(bots.slice(1, 21).map((b) => new Promise((r) => b.s.emit('claim', {}, r))));
      for (const x of res) x.ok ? falseOk++ : falseRejected++;
    }
    await sleep(250);
  }
  // El bot 0 marca su fila de arriba y canta
  for (let i = 0; i < 5; i++) bots[0].s.emit('mark', { i, on: true });
  await sleep(200);
  const win = await new Promise((r) => bots[0].s.emit('claim', {}, r));
  // y un falso positivo: bot 1 marca su fila completa sin que haya sonado
  for (let i = 0; i < 5; i++) bots[1].s.emit('mark', { i, on: true });
  await sleep(200);
  const fake = await new Promise((r) => setTimeout(() => bots[1].s.emit('claim', {}, r), 21000));

  await sleep(1000);
  // ── Resultados ──
  const lat = [];
  let missing = 0;
  for (const b of bots) for (let n = 1; n <= DRAWS; n++) {
    if (b.seen.has(n)) lat.push(b.seen.get(n)); else missing++;
  }
  console.log('\n──── Resultados ────');
  console.log(`Jugadores: ${N} · Canciones sorteadas: ${DRAWS}`);
  console.log(`Avisos de canción entregados: ${lat.length}/${N * DRAWS} (faltaron ${missing})`);
  console.log(`Latencia de entrega: p50 ${pct(lat, 0.5)} ms · p95 ${pct(lat, 0.95)} ms · máx ${Math.max(...lat)} ms`);
  console.log(`Desconexiones durante la prueba: ${bots.reduce((a, b) => a + b.disconnects, 0)}`);
  console.log(`BINGO legítimo del bot 0: ${win.ok ? 'ACEPTADO ✅' : 'RECHAZADO ❌ ' + win.reason}`);
  console.log(`BINGO falso (fila marcada sin sonar): ${fake.ok ? 'ACEPTADO ❌' : 'RECHAZADO ✅ — ' + fake.reason}`);
  console.log(`BINGOs de tramposos al azar: ${falseRejected} rechazados, ${falseOk} aceptados`);

  await call('game:end');
  for (const b of bots) b.s.close();
  admin.close();
  const ok = missing === 0 && win.ok && !fake.ok;
  console.log(ok ? '\nPRUEBA OK' : '\nPRUEBA CON PROBLEMAS');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
