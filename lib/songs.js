'use strict';
// Convierte líneas de texto (títulos, links de YouTube / YouTube Music / Spotify) en canciones.

const YT_RE = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/;
const SP_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/;

function parseYouTubeId(s) {
  if (!s) return null;
  s = String(s).trim();
  const m = s.match(YT_RE);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  return null;
}

/** "45", "1:30" -> segundos */
function parseStart(s) {
  if (s === null || s === undefined || s === '') return null;
  s = String(s).trim();
  let m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = s.match(/^\d{1,4}$/);
  if (m) return Number(s);
  return null;
}

function cleanTitle(t) {
  return String(t)
    .replace(/\s*[([][^)\]]*(official|oficial|video|vídeo|audio|lyric|letra|visualizer|hd|4k|remaster|videoclip|en vivo|live)[^)\]]*[)\]]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'bingo-musical' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function youtubeTitle(id) {
  const j = await getJson(
    'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id)
  );
  const title = cleanTitle(j.title || '');
  const author = String(j.author_name || '');
  // Canales automáticos de YouTube Music: "Artista - Topic" y el título es solo la canción
  const topic = author.match(/^(.*) - Topic$/);
  if (topic && !title.includes(' - ')) return `${title} - ${topic[1]}`;
  return title;
}

async function spotifyTitle(id) {
  const j = await getJson(
    'https://open.spotify.com/oembed?url=' + encodeURIComponent('https://open.spotify.com/track/' + id)
  );
  return cleanTitle(j.title || '');
}

/** Formato por línea: "Título | link | inicio"  (cada parte es opcional, en cualquier orden) */
async function resolveLine(line) {
  const parts = line.split('|').map((s) => s.trim()).filter(Boolean);
  let title = null, yt = null, sp = null, start = null;
  for (const part of parts) {
    const ytm = part.match(YT_RE);
    const spm = part.match(SP_RE);
    if (ytm) {
      yt = ytm[1];
      const t = part.match(/[?&]t=(\d+)s?/);
      if (t && start === null) start = Number(t[1]);
    } else if (spm) {
      sp = spm[1];
    } else if (title && parseStart(part) !== null) {
      start = parseStart(part);
    } else if (title && /^[A-Za-z0-9_-]{11}$/.test(part) && !yt) {
      yt = part; // id de YouTube suelto después del título
    } else if (!title) {
      title = part.slice(0, 120);
    }
  }
  if (!title && yt) title = await youtubeTitle(yt);
  if (!title && sp) title = await spotifyTitle(sp);
  if (!title) throw new Error('sin título');
  return { title: title.slice(0, 120), yt, start };
}

async function resolveLines(lines, concurrency = 6) {
  const out = new Array(lines.length);
  let next = 0;
  async function worker() {
    while (next < lines.length) {
      const i = next++;
      try {
        out[i] = { ok: true, song: await resolveLine(lines[i]) };
      } catch (e) {
        out[i] = { ok: false, line: lines[i], error: e.message };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, worker));
  return out;
}

module.exports = { resolveLines, parseYouTubeId, parseStart, cleanTitle };
