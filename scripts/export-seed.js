'use strict';
// Copia las canciones y ajustes de data/state.json a seed.json (sin jugadores ni partida),
// para que el servidor publicado arranque con la misma configuración.
// Uso: npm run seed
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'data', 'state.json');
const dst = path.join(__dirname, '..', 'seed.json');
const s = JSON.parse(fs.readFileSync(src, 'utf8'));
fs.writeFileSync(dst, JSON.stringify({ songs: s.songs, settings: s.settings }, null, 1));
console.log(`seed.json listo: ${s.songs.length} canciones, previa "${s.settings.warmup?.title || '(sin canción)'}"`);
