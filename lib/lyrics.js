'use strict';
// Letra sincronizada. Formato por línea: "0:12.5 Verso" o "[00:12.50] Verso" (LRC). Sin tiempo = se reparte solo.

const TIME_RE = /^\[?(\d{1,2}):(\d{1,2}(?:[.,]\d{1,3})?)\]?\s*(.*)$/;
const LRC_META = /^\[[a-z]+:.*\]$/i; // [ar:Artista], [ti:Título]…

/** Devuelve [{ t, text }] con t = segundo del video en que entra el verso. */
function parseLyrics(raw, start, duration) {
  const items = [];
  for (const line of String(raw || '').split(/\r?\n/).slice(0, 300)) {
    const s = line.trim();
    if (!s || LRC_META.test(s)) continue;
    const m = s.match(TIME_RE);
    if (m) {
      const text = m[3].trim();
      if (text) items.push({ t: Number(m[1]) * 60 + parseFloat(m[2].replace(',', '.')), text: text.slice(0, 200) });
    } else {
      items.push({ t: null, text: s.slice(0, 200) });
    }
  }
  // Los versos sin tiempo se reparten entre el anterior y el siguiente que sí tienen
  const end = start + duration;
  let lastIdx = -1, lastT = start;
  for (let i = 0; i <= items.length; i++) {
    if (i < items.length && items[i].t === null) continue;
    const nextT = i < items.length ? items[i].t : end;
    const gap = i - lastIdx;
    for (let k = lastIdx + 1; k < i; k++) {
      // Sin verso anterior con tiempo: el primero parte justo en el inicio
      const frac = lastIdx === -1 ? k / i : (k - lastIdx) / gap;
      items[k].t = +(lastT + (nextT - lastT) * frac).toFixed(2);
    }
    if (i < items.length) { lastIdx = i; lastT = items[i].t; }
  }
  return items.sort((a, b) => a.t - b.t);
}

function formatTime(t) {
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

module.exports = { parseLyrics, formatTime };
