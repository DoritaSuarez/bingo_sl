'use strict';
// Lógica pura del bingo: cartones, figuras y validación.
const crypto = require('crypto');

const FREE = 12; // casilla central libre (índice en un cartón 5x5, fila por fila)

const LINES = [];
for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);

const CORNERS = [0, 4, 20, 24];
const ALL = Array.from({ length: 25 }, (_, i) => i);

const PATTERNS = {
  line: 'Línea',
  corners: 'Cuatro esquinas',
  full: 'Cartón lleno',
  custom: 'Figura especial',
};

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Cartón = 25 ids de canción (null en el centro). */
function makeCard(songIds) {
  const pick = shuffle([...songIds]).slice(0, 24);
  pick.splice(FREE, 0, null);
  return pick;
}

/** Clave para detectar cartones repetidos (mismo conjunto de canciones). */
function cardKey(card) {
  return card.filter(Boolean).sort().join(',');
}

function groupsFor(pattern, mask) {
  if (pattern === 'line') return LINES;
  if (pattern === 'corners') return [CORNERS];
  if (pattern === 'full') return [ALL];
  if (pattern === 'custom') return [ALL.filter((i) => mask && mask[i])];
  return [];
}

function patternKey(pattern, mask) {
  return pattern === 'custom' ? 'custom:' + mask.map((b) => (b ? 1 : 0)).join('') : pattern;
}

/**
 * Una casilla cuenta si el jugador la marcó Y la canción ya sonó.
 * Así se premia reconocer la canción y nadie gana marcando todo.
 */
function checkClaim(card, marks, drawnSet, pattern, mask) {
  const marked = (i) => i === FREE || !!marks[i];
  const valid = (i) => i === FREE || (!!marks[i] && drawnSet.has(card[i]));
  const groups = groupsFor(pattern, mask).filter((g) => g.length);
  if (!groups.length) return { ok: false, reason: 'No hay figura definida.' };
  if (groups.some((g) => g.every(valid))) return { ok: true };
  const completeButWrong = groups.some((g) => g.every(marked));
  return {
    ok: false,
    reason: completeButWrong
      ? 'Marcaste una canción que todavía no ha sonado. ¡Revisa tu cartón!'
      : 'Todavía no completas la figura.',
  };
}

module.exports = { FREE, LINES, PATTERNS, makeCard, cardKey, checkClaim, patternKey, shuffle };
