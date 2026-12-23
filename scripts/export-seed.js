'use strict';
// Copia las canciones y ajustes de un bingo a seed.json (sin jugadores ni partida), para que un
// servidor nuevo arranque con esa configuración como primer bingo.
// Uso: npm run seed              (toma el primer bingo)
//      npm run seed -- torre-4   (toma ese bingo)
const fs = require('fs');
const path = require('path');

const roomsDir = path.join(__dirname, '..', 'data', 'rooms');
const files = fs.readdirSync(roomsDir).filter((f) => f.endsWith('.json'));
if (!files.length) throw new Error('No hay bingos guardados en data/rooms');
const wanted = process.argv[2];
const file = wanted ? `${wanted}.json` : files[0];
if (!files.includes(file)) throw new Error(`No existe el bingo "${wanted}". Hay: ${files.map((f) => f.slice(0, -5)).join(', ')}`);

const s = JSON.parse(fs.readFileSync(path.join(roomsDir, file), 'utf8'));
const dst = path.join(__dirname, '..', 'seed.json');
fs.writeFileSync(dst, JSON.stringify({
  meta: { name: s.meta?.name, slug: file.slice(0, -5) },
  songs: s.songs,
  settings: s.settings,
  raffle: { from: s.raffle?.from, to: s.raffle?.to, prize: s.raffle?.prize },
}, null, 1));
console.log(`seed.json listo desde "${s.meta?.name}": ${s.songs.length} canciones, previa "${s.settings.warmup?.title || '(sin canción)'}"`);
