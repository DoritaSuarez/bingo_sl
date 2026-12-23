'use strict';
// Convierte líneas de texto (títulos, links de YouTube / YouTube Music / Spotify) en canciones.
// Canción = { title, yt, start, sp, preview }:
//   yt      id de YouTube (suena con el reproductor de YouTube del panel)
//   sp      id de la canción en Spotify
//   preview muestra MP3 de 30 s de Spotify (suena sola en el panel si no hay YouTube)

const YT_RE = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/;
const SP_TRACK_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/;
const SP_LIST_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album)\/([A-Za-z0-9]{22})/;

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

// ── Spotify ──
// Se lee la página pública "para insertar" (open.spotify.com/embed/...). No necesita cuenta de
// desarrollador, pero no es una vía oficial: si Spotify la cambia, deja de funcionar.
async function spotifyEmbed(kind, id) {
  const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!r.ok) throw new Error('Spotify respondió ' + r.status);
  const m = (await r.text()).match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
  const entity = m && JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  if (!entity) throw new Error('No pude leer Spotify (¿la playlist es pública?)');
  return entity;
}

const spIdFromUri = (uri) => String(uri || '').split(':').pop() || null;

/** Playlist o álbum de Spotify → canciones (máximo 100, límite de Spotify). */
async function spotifyList(kind, id) {
  const e = await spotifyEmbed(kind, id);
  const songs = (e.trackList || []).map((t) => ({
    title: cleanTitle(`${t.title}${t.subtitle ? ' - ' + t.subtitle : ''}`).slice(0, 120),
    yt: null,
    start: null,
    sp: spIdFromUri(t.uri),
    preview: t.audioPreview?.url || null,
  }));
  return { name: e.name || e.title || '', songs };
}

async function spotifyTrack(id) {
  try {
    const e = await spotifyEmbed('track', id);
    const artists = (e.artists || []).map((a) => a.name).join(', ');
    return { title: cleanTitle(`${e.title || e.name}${artists ? ' - ' + artists : ''}`), preview: e.audioPreview?.url || null };
  } catch {
    // Respaldo: solo el título
    const j = await getJson('https://open.spotify.com/oembed?url=' + encodeURIComponent('https://open.spotify.com/track/' + id));
    return { title: cleanTitle(j.title || ''), preview: null };
  }
}

/** Formato por línea: "Título | link | inicio"  (cada parte es opcional, en cualquier orden) */
async function resolveLine(line) {
  const parts = line.split('|').map((s) => s.trim()).filter(Boolean);
  let title = null, yt = null, sp = null, start = null, preview = null;
  for (const part of parts) {
    const ytm = part.match(YT_RE);
    const spm = part.match(SP_TRACK_RE);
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
  if (sp) {
    const t = await spotifyTrack(sp);
    preview = t.preview;
    if (!title) title = t.title;
  }
  if (!title && yt) title = await youtubeTitle(yt);
  if (!title) throw new Error('sin título');
  return { title: title.slice(0, 120), yt, start, sp, preview };
}

/**
 * Convierte líneas en canciones. Una línea con una playlist o álbum de Spotify se expande en todas
 * sus canciones. Devuelve [{ ok, song } | { ok:false, line, error }] y avisos (ej. playlist cortada).
 */
async function resolveLines(lines, concurrency = 6) {
  const out = [];
  const notes = [];
  const single = [];
  for (const line of lines) {
    const pl = line.match(SP_LIST_RE);
    if (pl) {
      try {
        const { name, songs } = await spotifyList(pl[1], pl[2]);
        for (const song of songs) out.push({ ok: true, song });
        const noPrev = songs.filter((s) => !s.preview).length;
        notes.push(`Spotify "${name}": ${songs.length} canciones` +
          (songs.length >= 100 ? ' (Spotify entrega máximo 100)' : '') +
          (noPrev ? `; ${noPrev} sin muestra de audio (esas las pones tú)` : ''));
      } catch (e) {
        out.push({ ok: false, line, error: e.message });
      }
    } else {
      single.push(line);
    }
  }
  const res = new Array(single.length);
  let next = 0;
  async function worker() {
    while (next < single.length) {
      const i = next++;
      try {
        res[i] = { ok: true, song: await resolveLine(single[i]) };
      } catch (e) {
        res[i] = { ok: false, line: single[i], error: e.message };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, single.length) }, worker));
  return { results: [...out, ...res], notes };
}

module.exports = { resolveLines, parseYouTubeId, parseStart, cleanTitle, SP_LIST_RE };
