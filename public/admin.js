(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PW_KEY = 'bingoAdminPw';

  let socket = null;
  let S = null; // último estado del servidor
  let songsSig = '';
  let lastWinners = null;
  let tab = 'juego';

  // ───────── Login ─────────
  $('loginForm').addEventListener('submit', (e) => { e.preventDefault(); connect($('pw').value); });
  try { const pw = sessionStorage.getItem(PW_KEY); if (pw) connect(pw); } catch {}

  function connect(pw) {
    if (socket) socket.disconnect();
    $('loginErr').textContent = 'Conectando…';
    socket = io('/admin', { auth: { password: pw } });
    socket.on('connect', () => {
      try { sessionStorage.setItem(PW_KEY, pw); } catch {}
      $('loginErr').textContent = '';
      $('login').classList.add('hidden');
      $('app').classList.remove('hidden');
    });
    socket.on('connect_error', (err) => {
      if (err.message === 'Contraseña incorrecta') {
        socket.disconnect();
        try { sessionStorage.removeItem(PW_KEY); } catch {}
        $('login').classList.remove('hidden');
        $('app').classList.add('hidden');
        $('loginErr').textContent = err.message;
      }
    });
    socket.on('disconnect', () => toast('Conexión perdida con el servidor, reconectando…'));
    socket.on('state', (s) => { S = s; adminOffset = s.serverNow - Date.now(); render(); });
  }

  function call(ev, data) {
    return new Promise((resolve) => {
      socket.timeout(30000).emit(ev, data || {}, (err, r) => {
        if (err) r = { ok: false, error: 'El servidor no respondió' };
        if (!r.ok) toast('⚠️ ' + (r.error || 'Error'));
        resolve(r);
      });
    });
  }

  // ───────── Pestañas ─────────
  document.querySelectorAll('.tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      tab = b.dataset.tab;
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== 't-' + tab));
      render();
    })
  );

  // ───────── Reproductor YouTube ─────────
  let yt = null, ytReady = false, pendingClip = null, stopTimer = null, fadeTimer = null, masterVol = 100;
  window.onYouTubeIframeAPIReady = () => {
    yt = new YT.Player('yt', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => { ytReady = true; yt.setVolume(masterVol); },
        onStateChange: onYtState,
        onError: onYtError,
      },
    });
  };
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(tag);

  $('vol').addEventListener('input', (e) => {
    masterVol = Number(e.target.value);
    if (ytReady && !fadeTimer) yt.setVolume(masterVol);
  });

  const clipSeconds = () => S?.settings.clipSeconds || 10;
  const startOf = (song) => (song.start ?? S?.settings.defaultStart ?? 0);
  const songById = (id) => S?.songs.find((s) => s.id === id);

  /**
   * Reproduce un fragmento de YouTube.
   * opts.event: evento a avisar al servidor cuando de verdad empieza a sonar ('clip:playing' | 'intro:playing').
   * opts.seconds: cuánto dura (por defecto, los segundos del bingo).
   */
  function playSong(song, opts = {}) {
    const seconds = opts.seconds || clipSeconds();
    stopAudio();
    $('ytErr').innerHTML = '';
    if (!song.yt) {
      if (opts.event) {
        socket.emit(opts.event, {});
        toast('Sin link de YouTube: pon la canción tú (Spotify, etc.). La cuenta ya partió.');
      }
      return;
    }
    if (!ytReady) {
      toast('El reproductor de YouTube aún no carga');
      if (opts.event) socket.emit(opts.event, {});
      return;
    }
    pendingClip = { event: opts.event, seconds };
    yt.setVolume(masterVol);
    yt.loadVideoById({ videoId: song.yt, startSeconds: startOf(song) });
  }

  function onYtState(e) {
    if (e.data === YT.PlayerState.PLAYING && pendingClip) {
      const { event, seconds } = pendingClip;
      pendingClip = null;
      if (event) socket.emit(event, {});
      clearTimeout(stopTimer);
      stopTimer = setTimeout(fadeOut, Math.max(0, seconds * 1000 - 1200));
    }
  }

  function onYtError(e) {
    const why = { 2: 'link inválido', 5: 'error del reproductor', 100: 'el video no existe o es privado', 101: 'el dueño no permite reproducirlo fuera de YouTube', 150: 'el dueño no permite reproducirlo fuera de YouTube' }[e.data] || 'error ' + e.data;
    const event = pendingClip?.event;
    pendingClip = null;
    toast(`⚠️ No se pudo reproducir el video (${why}). Cambia el link.`);
    $('ytErr').innerHTML = `No se pudo reproducir (${esc(why)}). Cambia el link en “Canciones”.` +
      (event ? ' <button id="manualCount" class="small">Seguir igual sin video</button>' : '');
    $('manualCount')?.addEventListener('click', () => { socket.emit(event, {}); $('ytErr').innerHTML = ''; });
  }

  function fadeOut() {
    if (!ytReady) return;
    let v = masterVol;
    const step = Math.max(1, masterVol / 10);
    clearInterval(fadeTimer);
    fadeTimer = setInterval(() => {
      v -= step;
      if (v <= 0) {
        clearInterval(fadeTimer); fadeTimer = null;
        yt.pauseVideo();
        yt.setVolume(masterVol);
      } else yt.setVolume(v);
    }, 120);
  }

  function stopAudio() {
    clearTimeout(stopTimer);
    clearInterval(fadeTimer); fadeTimer = null;
    pendingClip = null;
    if (ytReady) { try { yt.pauseVideo(); yt.setVolume(masterVol); } catch {} }
  }

  // ───────── Controles del juego ─────────
  $('startBtn').addEventListener('click', async () => {
    if (!confirm('¿Empezar la partida? Se repartirá un cartón nuevo a cada jugador.')) return;
    await call('game:start');
  });
  $('endBtn').addEventListener('click', async () => {
    if (!confirm('¿Terminar la partida? Los cartones se borran.')) return;
    stopAudio();
    await call('game:end');
  });
  $('nextBtn').addEventListener('click', async () => {
    $('nextBtn').disabled = true;
    const r = await call('draw:next');
    $('nextBtn').disabled = false;
    if (r.ok) playSong(r.song, { event: 'clip:playing' });
  });
  $('replayBtn').addEventListener('click', () => {
    const cur = S?.game.current;
    const song = cur && songById(cur.songId);
    if (!song) return toast('No hay canción actual');
    playSong(song, { event: 'clip:playing' });
  });
  $('stopBtn').addEventListener('click', () => { stopAudio(); call('clip:stop'); });
  $('undoBtn').addEventListener('click', async () => {
    if (!confirm('¿Quitar la última canción de la lista de sonadas?')) return;
    stopAudio();
    await call('draw:undo');
  });
  $('pending').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    const song = songById(b.dataset.id);
    if (!song || !confirm(`¿Marcar "${song.title}" como la canción que está sonando?`)) return;
    const r = await call('draw:pick', { songId: song.id });
    if (r.ok) playSong(r.song, { event: 'clip:playing' });
  });
  $('pendingFilter').addEventListener('input', () => renderGame());

  // Figuras
  $('patternPicker').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-p]');
    if (b) call('settings:set', { pattern: b.dataset.p });
  });
  $('maskEditor').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b || !S) return;
    const mask = [...S.settings.customMask];
    mask[b.dataset.i] = !mask[b.dataset.i];
    call('settings:set', { customMask: mask });
  });
  $('winners').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-w]');
    if (b && confirm('¿Quitar este ganador?')) call('winner:remove', { index: Number(b.dataset.w) });
  });

  // ───────── Canciones ─────────
  $('addBtn').addEventListener('click', async () => {
    const text = $('addText').value.trim();
    if (!text) return;
    $('addBtn').disabled = true;
    $('addMsg').textContent = 'Buscando títulos…';
    const r = await call('songs:add', { text });
    $('addBtn').disabled = false;
    if (!r.ok) return ($('addMsg').textContent = '');
    $('addMsg').textContent = `Agregadas: ${r.added}. Repetidas: ${r.skipped}.` + (r.failed.length ? ` No se pudieron leer: ${r.failed.length} (quedaron en el cuadro).` : '');
    $('addText').value = r.failed.join('\n');
  });

  $('plBtn').addEventListener('click', async () => {
    const m = $('plUrl').value.match(/[?&]list=([A-Za-z0-9_-]+)/);
    if (!m) return ($('plMsg').textContent = 'No encontré "list=" en el link. Copia el link de la playlist.');
    if (!ytReady) return ($('plMsg').textContent = 'El reproductor aún no carga, espera unos segundos.');
    $('plBtn').disabled = true;
    $('plMsg').textContent = 'Leyendo la playlist…';
    stopAudio();
    yt.cuePlaylist({ listType: 'playlist', list: m[1] });
    const ids = await waitFor(() => { const p = yt.getPlaylist(); return p && p.length ? p : null; }, 15000);
    if (!ids) {
      $('plBtn').disabled = false;
      return ($('plMsg').textContent = 'No pude leer la playlist. ¿Es pública o “no listada”?');
    }
    $('plMsg').textContent = `Encontré ${ids.length} videos, buscando los títulos…`;
    const r = await call('songs:add', { text: ids.map((id) => 'https://youtu.be/' + id).join('\n') });
    $('plBtn').disabled = false;
    if (r.ok) $('plMsg').textContent = `Listo: ${r.added} agregadas, ${r.skipped} repetidas, ${r.failed.length} con error. Revisa los títulos abajo.`;
  });

  function waitFor(fn, ms) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        let v = null;
        try { v = fn(); } catch {}
        if (v || Date.now() - t0 > ms) { clearInterval(iv); resolve(v); }
      }, 300);
    });
  }

  $('clearSongs').addEventListener('click', () => {
    if (confirm('¿Borrar TODAS las canciones?')) call('songs:clear');
  });
  $('songRows').addEventListener('change', (e) => {
    const f = e.target.dataset.f, id = e.target.closest('tr')?.dataset.id;
    if (f && id) call('songs:update', { id, [f]: e.target.value });
  });
  $('songRows').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const id = e.target.closest('tr')?.dataset.id;
    if (!b || !id) return;
    const song = songById(id);
    if (b.dataset.a === 'play' && song) {
      if (!song.yt) return toast('Esta canción no tiene link de YouTube');
      playSong(song);
    }
    if (b.dataset.a === 'del' && song && confirm(`¿Borrar "${song.title}"?`)) call('songs:remove', { id });
  });

  // ───────── Previa (karaoke + cuenta regresiva) ─────────
  const PREP_MS = 4000; // tiempo mostrando "¡Prepárate!" antes de que suene la canción
  let introPlayTimer = null;
  const warmup = () => S?.settings.warmup || {};
  const fmt = (t) => { const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };
  const fadeIfPlaying = () => { clearTimeout(stopTimer); if (ytReady && yt.getPlayerState() === 1) fadeOut(); };

  $('introSingBtn').addEventListener('click', async () => {
    if (!warmup().yt && !confirm('La canción de la previa no tiene link de YouTube (pestaña Previa). ¿Seguir igual? Tendrás que ponerla tú.')) return;
    const r = await call('intro:sing');
    if (!r.ok) return;
    const w = r.warmup;
    clearTimeout(introPlayTimer);
    stopAudio();
    introPlayTimer = setTimeout(() => playSong({ yt: w.yt, start: w.start }, { event: 'intro:playing', seconds: w.duration }), PREP_MS);
  });
  $('introCdBtn').addEventListener('click', async () => {
    clearTimeout(introPlayTimer);
    fadeIfPlaying();
    await call('intro:countdown');
  });
  $('introClearBtn').addEventListener('click', async () => {
    clearTimeout(introPlayTimer);
    fadeIfPlaying();
    await call('intro:clear');
  });

  // Formulario de la canción de la previa
  let warmSig = '';
  const warmFields = ['wTitle', 'wYt', 'wStart', 'wDur', 'wLyrics'];
  function renderWarmup() {
    const w = warmup();
    const sig = JSON.stringify([w.title, w.yt, w.start, w.duration, w.raw]);
    if (sig === warmSig || syncing || warmFields.some((f) => document.activeElement === $(f))) return;
    warmSig = sig;
    $('wTitle').value = w.title || '';
    $('wYt').value = w.yt ? 'https://youtu.be/' + w.yt : '';
    $('wStart').value = w.start || 0;
    $('wDur').value = w.duration || 30;
    $('wLyrics').value = w.raw || '';
  }
  async function saveWarmup() {
    const r = await call('warmup:set', {
      title: $('wTitle').value, yt: $('wYt').value, start: $('wStart').value,
      duration: $('wDur').value, raw: $('wLyrics').value,
    });
    if (!r.ok) return null;
    $('wMsg').textContent = `Guardado ✔ (${r.lines} versos)`;
    return r.warmup;
  }
  $('wSave').addEventListener('click', saveWarmup);

  // Probar: suena la canción y se ve la letra avanzando
  let preview = null;
  $('wTest').addEventListener('click', async () => {
    const w = await saveWarmup();
    if (!w) return;
    if (!w.yt) return toast('Pon el link de YouTube para probar');
    preview = w;
    $('wPreview').classList.remove('hidden');
    playSong({ yt: w.yt, start: w.start }, { seconds: w.duration });
  });
  $('wStop').addEventListener('click', () => { stopAudio(); preview = null; $('wPreview').classList.add('hidden'); });

  // Marcar tiempos escuchando la canción
  let syncing = null; // { lines, times, idx }
  $('wSync').addEventListener('click', async () => {
    const lines = $('wLyrics').value.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => s && !/^\[[a-z]+:.*\]$/i.test(s))
      .map((s) => s.replace(/^\[?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?\]?\s*/, ''))
      .filter(Boolean);
    if (!lines.length) return toast('Primero pega la letra');
    const w = await saveWarmup();
    if (!w) return;
    if (!w.yt) return toast('Pon el link de YouTube para marcar los tiempos');
    preview = null;
    $('wPreview').classList.add('hidden');
    syncing = { lines, times: [], idx: 0 };
    $('syncBox').classList.remove('hidden');
    updateSync();
    playSong({ yt: w.yt, start: w.start }, { seconds: w.duration + 15 }); // un poco más de margen para alcanzar a marcar
  });
  function updateSync() {
    $('syncLine').textContent = syncing.lines[syncing.idx] || '';
    const next = syncing.lines[syncing.idx + 1];
    $('syncNext').textContent = next ? 'Después: ' + next : '(último verso)';
  }
  function syncMark() {
    if (!syncing || !ytReady) return;
    syncing.times[syncing.idx] = yt.getCurrentTime();
    syncing.idx++;
    if (syncing.idx >= syncing.lines.length) finishSync();
    else updateSync();
  }
  async function finishSync() {
    if (!syncing) return;
    const s = syncing;
    syncing = null;
    $('syncBox').classList.add('hidden');
    stopAudio();
    $('wLyrics').value = s.lines.map((l, i) => (s.times[i] != null ? `${fmt(s.times[i])} ${l}` : l)).join('\n');
    const w = await saveWarmup();
    if (w) $('wMsg').textContent += ' — tiempos marcados. Revisa con “▶ Probar con letra”.';
  }
  $('syncMark').addEventListener('click', (e) => { e.currentTarget.blur(); syncMark(); });
  $('syncDone').addEventListener('click', finishSync);
  document.addEventListener('keydown', (e) => {
    if (syncing && e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      syncMark();
    }
  });

  // Vista en vivo de la previa en el panel + vista de prueba
  let adminOffset = 0;
  function introTick() {
    requestAnimationFrame(introTick);
    if (preview && ytReady) {
      const t = yt.getCurrentTime();
      Intro.renderLyrics($('wPreview'), preview.lines, t, '');
      if (t > preview.start + preview.duration + 1) preview = null;
    }
    const i = S?.game.intro;
    const box = $('introPreview');
    box.classList.toggle('hidden', !i);
    let status = '';
    if (i) {
      const nowS = Date.now() + adminOffset;
      const w = warmup();
      if (i.stage === 'countdown') {
        const left = Math.ceil((i.endsAt - nowS) / 1000);
        status = left > 0 ? `En los celulares: cuenta regresiva… ${left}` : 'Empezando el bingo…';
        Intro.renderLyrics(box, [], null, status);
      } else if (!i.playingAt) {
        status = 'En los celulares: “¡Prepárate, vamos a cantar!”. La canción parte en unos segundos…';
        Intro.renderLyrics(box, w.lines.slice(0, 2), null, '');
      } else if (i.ended || nowS >= i.endsAt) {
        status = 'Terminó la canción. Cuando quieras: ⏱ 2 · Cuenta regresiva y empezar.';
        Intro.renderLyrics(box, [], null, '¡Bien cantado! 👏');
      } else {
        status = 'Cantando… la letra va así en los celulares:';
        Intro.renderLyrics(box, w.lines, w.start + (nowS - i.playingAt) / 1000, '');
      }
    }
    if ($('introStatus').textContent !== status) $('introStatus').textContent = status;
  }
  requestAnimationFrame(introTick);

  // ───────── Rifa ─────────
  let rfSig = '';
  $('rfSave').addEventListener('click', async () => {
    const r = await call('raffle:set', { prize: $('rfPrize').value, from: $('rfFrom').value, to: $('rfTo').value });
    if (r.ok) toast('Rifa guardada ✔');
  });
  $('rfOpen').addEventListener('click', () => call('raffle:open', { open: true }));
  $('rfCloseBtn').addEventListener('click', () => call('raffle:open', { open: false }));
  $('rfDraw').addEventListener('click', () => {
    const r = S.raffle;
    const left = r.participants.filter((p) => !r.draws.some((d) => d.number === p.number)).length;
    if (confirm(`¿Rifar ahora${r.prize ? ' "' + r.prize + '"' : ''} entre ${left} balotas? Se cierra la inscripción.`)) call('raffle:draw');
  });
  $('rfHide').addEventListener('click', () => call('raffle:hide'));
  $('rfReset').addEventListener('click', () => {
    if (confirm('¿Reiniciar la rifa? Se borran TODAS las balotas tomadas y los ganadores.')) call('raffle:reset');
  });
  $('rfFilter').addEventListener('input', () => renderRaffle());
  $('rfRows').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-n]');
    if (b && confirm(`¿Liberar la balota ${b.dataset.n}? La persona tendrá que escoger otra.`)) call('raffle:remove', { number: Number(b.dataset.n) });
  });

  function renderRaffle() {
    const r = S.raffle;
    const total = r.to - r.from + 1;
    const sig = JSON.stringify([r.prize, r.from, r.to]);
    const editing = ['rfPrize', 'rfFrom', 'rfTo'].some((f) => document.activeElement === $(f));
    if (sig !== rfSig && !editing) {
      rfSig = sig;
      $('rfPrize').value = r.prize; $('rfFrom').value = r.from; $('rfTo').value = r.to;
    }
    $('rfBadge').textContent = r.drawing ? 'RIFANDO…' : r.open ? 'ABIERTA' : 'CERRADA';
    $('rfBadge').classList.toggle('live', r.open || !!r.drawing);
    $('rfStats').textContent = `${r.participants.length} de ${total} balotas tomadas (del ${r.from} al ${r.to}).`;
    $('rfOpen').disabled = r.open; $('rfCloseBtn').disabled = !r.open;
    $('rfDraw').disabled = !!r.drawing || !r.participants.length;
    $('rfWinners').innerHTML = r.draws.length
      ? r.draws.map((d) => `<li>🏆 Balota <b>${d.number}</b> — ${esc(d.name)}${d.prize ? ' · ' + esc(d.prize) : ''}</li>`).join('')
      : '<li class="hint">Todavía no se ha rifado.</li>';
    const q = $('rfFilter').value.trim().toLowerCase();
    const won = new Set(r.draws.map((d) => d.number));
    $('rfRows').innerHTML = r.participants
      .filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.number) === q)
      .map((p) => `<tr><td><b>${p.number}</b>${won.has(p.number) ? ' 🏆' : ''}</td>
        <td><span class="dot ${p.online ? 'on' : ''}"></span>${esc(p.name)}</td>
        <td><button class="small danger" data-n="${p.number}">Liberar</button></td></tr>`).join('')
      || '<tr><td colspan="3" class="hint">Nadie ha escogido balota todavía.</td></tr>';
  }

  // ───────── Jugadores / ajustes ─────────
  $('playerFilter').addEventListener('input', () => renderPlayers());
  $('playerRows').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-id]');
    if (b && confirm('¿Sacar a este jugador del bingo?')) call('player:remove', { id: b.dataset.id });
  });
  $('setClip').addEventListener('change', (e) => call('settings:set', { clipSeconds: e.target.value }));
  $('setStart').addEventListener('change', (e) => call('settings:set', { defaultStart: e.target.value }));
  $('setReveal').addEventListener('change', (e) => call('settings:set', { revealTitles: e.target.checked }));
  $('setBrand').addEventListener('change', (e) => call('settings:set', { brand: e.target.value }));
  $('setHeader').addEventListener('change', (e) => call('settings:set', { gameHeader: e.target.value }));
  $('setTitle').addEventListener('change', (e) => call('settings:set', { eventTitle: e.target.value }));
  $('setWelcome').addEventListener('change', (e) => call('settings:set', { welcome: e.target.value }));
  $('cdSecs').addEventListener('change', (e) => call('settings:set', { countdownSeconds: e.target.value }));

  fetch('/config.json').then((r) => r.json()).then((c) => ($('joinUrl').textContent = c.joinUrl)).catch(() => {});

  // ───────── Render ─────────
  function render() {
    if (!S) return;
    const g = S.game;
    const playing = g.phase === 'playing';
    const online = S.players.filter((p) => p.online).length;
    $('phaseBadge').textContent = playing ? `EN JUEGO · ${g.drawn.length}/${S.songs.length} canciones` : 'PREPARANDO';
    $('phaseBadge').classList.toggle('live', playing);
    $('stats').textContent = `👥 ${online} jugadores conectados · ${S.players.length} inscritos`;

    if (lastWinners !== null && g.winners.length > lastWinners) {
      const w = g.winners[g.winners.length - 1];
      toast(`🏆 ${w.name} ganó ${w.pattern}`);
    }
    lastWinners = g.winners.length;

    renderGame();
    renderWarmup();
    renderRaffle();
    renderSongs();
    if (tab === 'jugadores') renderPlayers();
    renderSettings();
  }

  function renderGame() {
    const g = S.game;
    const playing = g.phase === 'playing';
    $('setupBox').classList.toggle('hidden', playing);
    $('playBox').classList.toggle('hidden', !playing);

    if (!playing) {
      $('setupInfo').textContent = `Hay ${S.songs.length} canciones y ${S.players.length} jugadores inscritos esperando.`;
      let warn = '';
      if (S.songs.length < S.minSongs) warn = `Necesitas al menos ${S.minSongs} canciones para armar los cartones (recomendado: 60 a 90).`;
      else if (S.songs.length < 50) warn = `Con ${S.songs.length} canciones los cartones se parecen mucho y habrá muchos ganadores a la vez. Recomendado: 60 a 90.`;
      const noYt = S.songs.filter((s) => !s.yt).length;
      if (noYt) warn += (warn ? '<br>' : '') + `${noYt} canciones no tienen link de YouTube: esas las tendrás que poner tú desde otra app.`;
      $('setupWarn').innerHTML = warn ? `<div class="warn">${warn}</div>` : '';
      $('startBtn').disabled = S.songs.length < S.minSongs;
      return;
    }

    const cur = g.current;
    const song = cur && songById(cur.songId);
    $('nowTitle').textContent = song ? `#${cur.n} · ${song.title}` : '—';
    if (!song) $('nowMeta').textContent = 'Presiona “Siguiente canción” para empezar.';
    else if (!cur.endsAt) $('nowMeta').textContent = song.yt ? 'Cargando el video…' : '';
    else if (!cur.ended) $('nowMeta').textContent = `Sonando para los jugadores (${S.settings.clipSeconds}s)`;
    else $('nowMeta').textContent = 'Terminó el fragmento.';

    // Figuras
    $('patternPicker').innerHTML = Object.entries(S.patterns)
      .map(([k, v]) => `<button data-p="${k}" class="${S.settings.pattern === k ? 'active' : ''}">${esc(v)}</button>`).join('');
    $('maskBox').classList.toggle('hidden', S.settings.pattern !== 'custom');
    $('maskEditor').innerHTML = S.settings.customMask
      .map((on, i) => `<button data-i="${i}" class="${on ? 'on' : ''}" title="Casilla ${i + 1}">${i === 12 ? '★' : ''}</button>`).join('');

    $('winners').innerHTML = g.winners.length
      ? g.winners.map((w, i) => `<li><b>${esc(w.name)}</b> — ${esc(w.pattern)} (con ${w.n} canciones) <button class="small" data-w="${i}">quitar</button></li>`).join('')
      : '<li class="hint">Aún nadie.</li>';

    $('claims').innerHTML = g.claims.length
      ? g.claims.slice(0, 15).map((c) => `<li class="${c.ok ? 'ok' : 'bad'}">${new Date(c.at).toLocaleTimeString()} · ${c.ok ? '✅' : '❌'} ${esc(c.name)} — ${esc(c.ok ? c.pattern : c.reason)}</li>`).join('')
      : '<li class="hint">Nadie ha cantado todavía.</li>';

    const drawn = new Set(g.drawn);
    const q = $('pendingFilter').value.trim().toLowerCase();
    const left = S.songs.filter((s) => !drawn.has(s.id) && (!q || s.title.toLowerCase().includes(q)));
    $('pending').innerHTML = left.map((s) => `<li><button data-id="${s.id}">${s.yt ? '▶' : '🎧'} ${esc(s.title)}</button></li>`).join('') || '<li class="hint">No quedan canciones.</li>';

    $('drawnCount').textContent = g.drawn.length;
    $('drawn').innerHTML = g.drawn.map((id) => `<li>${esc(songById(id)?.title || '?')}</li>`).join('');
  }

  function renderSongs() {
    const locked = S.game.phase !== 'setup';
    $('songsLocked').classList.toggle('hidden', !locked);
    $('addBtn').disabled = locked; $('plBtn').disabled = locked; $('clearSongs').disabled = locked;
    $('songCount').textContent = S.songs.length;
    const sig = JSON.stringify([locked, S.songs]);
    if (sig === songsSig || $('songRows').contains(document.activeElement)) return;
    songsSig = sig;
    $('songRows').innerHTML = S.songs.map((s, i) => `
      <tr data-id="${s.id}">
        <td>${i + 1}</td>
        <td><input data-f="title" value="${esc(s.title)}" ${locked ? 'disabled' : ''}></td>
        <td><input data-f="yt" value="${esc(s.yt || '')}" placeholder="(sin video)" style="min-width:120px"></td>
        <td class="num"><input data-f="start" value="${s.start ?? ''}" placeholder="${S.settings.defaultStart}"></td>
        <td style="white-space:nowrap"><button class="small" data-a="play" title="Probar">▶</button>
          <button class="small danger" data-a="del" ${locked ? 'disabled' : ''} title="Borrar">✕</button></td>
      </tr>`).join('');
  }

  function renderPlayers() {
    const q = $('playerFilter').value.trim().toLowerCase();
    const list = S.players.filter((p) => !q || p.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
    $('playersInfo').textContent = `${S.players.length} inscritos, ${S.players.filter((p) => p.online).length} conectados ahora. Conexiones abiertas en total (incluye pantallas): ${S.online}.`;
    $('playerRows').innerHTML = list.map((p) => `
      <tr><td><span class="dot ${p.online ? 'on' : ''}"></span>${esc(p.name)}</td>
        <td>${p.hasCard ? p.marks : '—'}</td><td>${p.wins ? '🏆 ' + p.wins : ''}</td>
        <td><button class="small danger" data-id="${p.id}">Sacar</button></td></tr>`).join('');
  }

  function renderSettings() {
    const s = S.settings;
    if (document.activeElement !== $('setClip')) $('setClip').value = s.clipSeconds;
    if (document.activeElement !== $('setStart')) $('setStart').value = s.defaultStart;
    $('setReveal').checked = s.revealTitles;
    if (document.activeElement !== $('setBrand')) $('setBrand').value = s.brand || '';
    if (document.activeElement !== $('setHeader')) $('setHeader').value = s.gameHeader || '';
    if (document.activeElement !== $('setTitle')) $('setTitle').value = s.eventTitle || '';
    if (document.activeElement !== $('setWelcome')) $('setWelcome').value = s.welcome || '';
    if (document.activeElement !== $('cdSecs')) $('cdSecs').value = s.countdownSeconds;
  }

  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 4500);
  }
})();
