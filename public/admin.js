(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PW_KEY = 'bingoAdminPw';
  const LABEL = { bingo: 'Bingo', rifa: 'Rifa', karaoke: 'Karaoke' };
  const ICON = { bingo: '🎵', rifa: '🎟', karaoke: '🎤' };
  const NEW_LABEL = { bingo: 'Nuevo bingo', rifa: 'Nueva rifa', karaoke: 'Nuevo karaoke' };
  const PREP_MS = 4000; // karaoke: tiempo mostrando "¡Prepárate!" antes de que suene

  let password = null;
  let masterSock = null; // listado de eventos (/admin)
  let socket = null;     // evento abierto (/admin/<slug>)
  let R = null;          // { role, rooms }
  let current = null;    // slug del evento abierto
  let S = null;          // estado del evento abierto
  let settingsMode = false;
  let songsSig = '', lastWinners = null, rfSig = '', textSig = '';
  let pendingYtImport = null;
  let waitingFor = null; // slug de un evento recién creado que aún no aparece en el listado
  let adminOffset = 0;
  const isMasterRole = () => R?.role === 'master';

  // ═════════════ Entrar ═════════════
  $('loginForm').addEventListener('submit', (e) => { e.preventDefault(); connect($('pw').value); });
  try { const pw = sessionStorage.getItem(PW_KEY); if (pw) connect(pw); } catch {}
  $('logoutBtn').addEventListener('click', () => {
    try { sessionStorage.removeItem(PW_KEY); } catch {}
    location.hash = '#/';
    location.reload();
  });

  function showLogin(msg) {
    try { sessionStorage.removeItem(PW_KEY); } catch {}
    $('login').classList.remove('hidden');
    $('app').classList.add('hidden');
    $('loginErr').textContent = msg || '';
  }

  function connect(pw) {
    if (masterSock) masterSock.disconnect();
    password = pw;
    $('loginErr').textContent = 'Conectando…';
    masterSock = io('/admin', { auth: { password: pw } });
    masterSock.on('connect', () => {
      try { sessionStorage.setItem(PW_KEY, pw); } catch {}
      $('loginErr').textContent = '';
      $('login').classList.add('hidden');
      $('app').classList.remove('hidden');
    });
    masterSock.on('connect_error', (err) => {
      if (err.message === 'Contraseña incorrecta') { masterSock.disconnect(); showLogin(err.message); }
    });
    masterSock.on('disconnect', (reason) => { if (reason !== 'io client disconnect') toast('Conexión perdida con el servidor, reconectando…'); });
    masterSock.on('rooms', (data) => {
      const first = !R;
      R = data;
      document.body.classList.toggle('role-room', !isMasterRole());
      $('roleInfo').textContent = isMasterRole() ? '' : 'Entraste con la contraseña de un evento';
      if (current && !R.rooms.some((r) => r.slug === current)) { closeRoom(); location.hash = '#/'; }
      renderHome();
      fillCopySelect();
      if (first) route(false); // un link viejo a un evento que ya no existe lleva a la lista
      else if (waitingFor && R.rooms.some((r) => r.slug === waitingFor)) route(true);
    });
  }

  function call(ev, data) {
    return new Promise((resolve) => {
      if (!socket) { toast('⚠️ Primero abre un evento'); return resolve({ ok: false }); }
      socket.timeout(60000).emit(ev, data || {}, (err, r) => {
        if (err) r = { ok: false, error: 'El servidor no respondió' };
        if (!r.ok) toast('⚠️ ' + (r.error || 'Error'));
        resolve(r);
      });
    });
  }
  function mcall(ev, data) {
    return new Promise((resolve) => {
      masterSock.timeout(90000).emit(ev, data || {}, (err, r) => {
        if (err) r = { ok: false, error: 'El servidor no respondió' };
        if (!r.ok) toast('⚠️ ' + (r.error || 'Error'));
        resolve(r);
      });
    });
  }

  async function copyLink(url) {
    try { await navigator.clipboard.writeText(url); toast('📋 Copiado: ' + url); } catch { prompt('Copia este link:', url); }
  }
  async function eventUrl(slug) {
    return (await fetch(`/b/${slug}/config.json`).then((x) => x.json()).catch(() => null))?.joinUrl || `${location.origin}/b/${slug}`;
  }

  // ═════════════ Navegación (#/ · #/nuevo/<tipo> · #/evento/<slug>[/ajustes]) ═════════════
  function page(name) {
    for (const p of ['home', 'create', 'event']) $('v-' + p).classList.toggle('hidden', p !== name);
    window.scrollTo(0, 0);
  }

  function route(allowWait = false) {
    if (!R) return;
    const [a, b, c] = location.hash.replace(/^#\/?/, '').split('/');
    if (a === 'nuevo' && LABEL[b] && isMasterRole()) return showCreate(b);
    if (a === 'evento' && R.rooms.some((r) => r.slug === b)) { waitingFor = null; return showEvent(b, c === 'ajustes'); }
    // Recién creado: todavía no llega en el listado; se abre apenas llegue
    if (a === 'evento' && b && allowWait) { waitingFor = b; return; }
    waitingFor = null;
    if (!isMasterRole() && R.rooms.length === 1) { location.hash = '#/evento/' + R.rooms[0].slug; return; }
    closeRoom();
    page('home');
  }
  window.addEventListener('hashchange', () => route(true));

  // ═════════════ 1. Eventos abiertos ═════════════
  fetch('/config.json').then((r) => r.json()).then((c) => ($('homeUrl').textContent = c.joinUrl)).catch(() => {});
  $('copyHome').addEventListener('click', () => copyLink($('homeUrl').textContent || location.origin + '/'));

  function statusOf(r) {
    if (r.type === 'bingo') return r.phase === 'playing' ? `🎶 En juego · canción ${r.drawn} de ${r.songs}` : `Preparando · ${r.songs} canciones`;
    if (r.type === 'rifa') {
      if (r.drawing) return '🎉 ¡Rifando ahora!';
      return `${r.prize ? 'Premio: ' + esc(r.prize) + ' · ' : ''}${r.taken}/${r.totalBalls} balotas · inscripción ${r.raffleOpen ? 'abierta' : 'cerrada'}` +
        (r.raffleWinners ? ` · ${r.raffleWinners} ganador${r.raffleWinners > 1 ? 'es' : ''}` : '');
    }
    return r.kNow ? `🎤 Cantando: ${esc(r.kNow)}` : `${r.kSongs} ${r.kSongs === 1 ? 'canción' : 'canciones'}`;
  }

  function cardHtml(r) {
    const slug = esc(r.slug);
    const actions = r.open
      ? `<a class="btnlike primary small" href="#/evento/${slug}">Administrar</a>
         <a class="btnlike small" href="#/evento/${slug}/ajustes">⚙ Ajustes</a>
         <button class="small" data-copy="${slug}">Copiar link</button>
         <a class="btnlike small" target="_blank" href="/b/${slug}/pantalla">Pantalla ↗</a>`
      : `${isMasterRole() ? `<button class="small primary" data-reopen="${slug}">Reabrir</button>` : ''}
         <a class="btnlike small" href="#/evento/${slug}">Ver</a>
         ${isMasterRole() ? `<button class="small danger" data-del="${slug}">Borrar</button>` : ''}`;
    return `<div class="evcard admin t-${r.type}">
      <div class="evtop"><span class="evicon">${ICON[r.type]}</span>
        <div><small class="evkind">${LABEL[r.type]}</small><b>${esc(r.name)}</b>${r.hasPassword ? ' <span title="Tiene contraseña propia">🔒</span>' : ''}</div></div>
      <p class="evstatus">${statusOf(r)}</p>
      <p class="hint">👥 ${r.online} conectados · ${r.players} participantes</p>
      <div class="row">${actions}</div>
    </div>`;
  }

  function renderHome() {
    if (!R) return;
    $('createBar').classList.toggle('hidden', !isMasterRole());
    const open = R.rooms.filter((r) => r.open), closed = R.rooms.filter((r) => !r.open);
    const order = { bingo: 0, rifa: 1, karaoke: 2 };
    open.sort((a, b) => order[a.type] - order[b.type] || a.createdAt - b.createdAt);
    $('openList').innerHTML = open.map(cardHtml).join('');
    $('openEmpty').classList.toggle('hidden', open.length > 0);
    $('closedBox').classList.toggle('hidden', !closed.length);
    $('closedCount').textContent = closed.length;
    $('closedList').innerHTML = closed.map(cardHtml).join('');
  }

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-copy],[data-reopen],[data-del]');
    if (!t) return;
    if (t.dataset.copy) copyLink(await eventUrl(t.dataset.copy));
    if (t.dataset.reopen) mcall('room:update', { slug: t.dataset.reopen, open: true });
    if (t.dataset.del) deleteEvent(t.dataset.del);
  });

  async function deleteEvent(slug) {
    const room = R.rooms.find((r) => r.slug === slug);
    const typed = prompt(`Esto borra "${room?.name}" con sus participantes y datos.\nSi solo quieres esconderlo, usa "Cerrar evento".\n\nEscribe BORRAR para confirmar:`);
    if (typed !== 'BORRAR') return;
    const r = await mcall('room:delete', { slug });
    if (r.ok) { toast('Evento borrado'); if (current === slug) { closeRoom(); location.hash = '#/'; } }
  }

  // ═════════════ 2. Crear evento ═════════════
  let createType = 'bingo';
  function fillCopySelect() {
    const bingos = (R?.rooms || []).filter((r) => r.type === 'bingo' && r.songs);
    const html = '<option value="">(ninguno)</option>' + bingos.map((r) => `<option value="${esc(r.slug)}">${esc(r.name)} (${r.songs} canciones)</option>`).join('');
    if ($('cCopy').dataset.sig !== html) { const v = $('cCopy').value; $('cCopy').dataset.sig = html; $('cCopy').innerHTML = html; $('cCopy').value = v; }
  }

  function showCreate(type) {
    closeRoom();
    createType = type;
    page('create');
    $('cHead').textContent = `${ICON[type]} ${NEW_LABEL[type]}`;
    $('cGo').textContent = type === 'bingo' ? 'Crear bingo' : type === 'rifa' ? 'Crear rifa' : 'Crear karaoke';
    $('cName').placeholder = type === 'bingo' ? 'Ej: Bingo Torre 5' : type === 'rifa' ? 'Ej: Rifa de la ancheta' : 'Ej: Karaoke navideño';
    document.querySelectorAll('#v-create [data-for]').forEach((el) => el.classList.toggle('hidden', el.dataset.for !== type));
    $('cMsg').textContent = '';
    $('cName').focus();
  }

  $('cGo').addEventListener('click', async () => {
    const name = $('cName').value.trim();
    if (!name) { $('cName').focus(); return toast('Escribe el nombre'); }
    const d = { type: createType, name, password: $('cPw').value.trim() };
    let ytList = null;
    if (createType === 'bingo') {
      const pl = $('cPlaylist').value.trim();
      const lines = [];
      if (/spotify\.com/.test(pl)) lines.push(pl);
      else if (/[?&]list=/.test(pl)) ytList = pl;
      else if (pl) lines.push(pl);
      if ($('cSongs').value.trim()) lines.push($('cSongs').value.trim());
      d.songsText = lines.join('\n');
      d.copyFrom = $('cCopy').value || null;
      d.clipSeconds = $('cClip').value;
    } else if (createType === 'rifa') {
      Object.assign(d, { prize: $('cPrize').value, from: $('cFrom').value, to: $('cTo').value });
    } else if ($('ckTitle').value.trim()) {
      d.song = { title: $('ckTitle').value, yt: $('ckYt').value, start: $('ckStart').value, duration: $('ckDur').value, raw: $('ckRaw').value };
    }
    $('cGo').disabled = true;
    $('cMsg').textContent = d.songsText ? 'Creando y leyendo las canciones…' : 'Creando…';
    const r = await mcall('room:create', d);
    $('cGo').disabled = false;
    $('cMsg').textContent = '';
    if (!r.ok) return;
    if (r.songs) toast(`✔ ${r.songs.added} canciones agregadas` + (r.songs.notes?.length ? ' · ' + r.songs.notes.join(' · ') : '') + (r.songs.failed.length ? ` · ${r.songs.failed.length} no se pudieron leer` : ''));
    else toast('✔ Creado');
    for (const id of ['cName', 'cPlaylist', 'cSongs', 'cPw', 'cPrize', 'ckTitle', 'ckYt', 'ckStart', 'ckRaw']) $(id).value = '';
    $('cCopy').value = '';
    if (ytList) { pendingYtImport = ytList; location.hash = `#/evento/${r.slug}/ajustes`; }
    else location.hash = `#/evento/${r.slug}`;
  });

  // ═════════════ 3. Evento abierto ═════════════
  function showEvent(slug, settings) {
    if (current !== slug) openRoom(slug);
    settingsMode = settings;
    page('event');
    applyMode();
  }

  function closeRoom() {
    if (socket) { socket.disconnect(); socket = null; }
    stopAudio();
    clearTimeout(kPlayTimer);
    current = null; S = null;
  }

  function openRoom(slug) {
    closeRoom();
    current = slug;
    songsSig = ''; lastWinners = null; rfSig = ''; textSig = ''; kFormSig = '';
    editingK = null; syncing = null; preview = null;
    $('kFormBox').classList.add('hidden'); $('syncBox').classList.add('hidden'); $('kPreview').classList.add('hidden');
    for (const id of ['evName', 'stats', 'phaseBadge', 'evType']) $(id).textContent = '';
    $('screenLink').href = `/b/${slug}/pantalla`;
    $('playerLink').href = `/b/${slug}`;
    $('adminQr').src = `/b/${slug}/qr.svg`;
    $('joinUrl').textContent = '';
    eventUrl(slug).then((u) => { if (current === slug) $('joinUrl').textContent = u; });

    socket = io('/admin/' + slug, { auth: { password } });
    socket.on('connect_error', (err) => { if (err.message === 'Contraseña incorrecta') toast('⚠️ Esta contraseña no sirve para este evento'); });
    socket.on('disconnect', (reason) => { if (reason !== 'io client disconnect') toast('Conexión perdida con el servidor, reconectando…'); });
    socket.on('state', (s) => {
      if (s.slug !== current) return;
      S = s; adminOffset = s.serverNow - Date.now();
      render();
      if (pendingYtImport && S.type === 'bingo') runPendingImport();
    });
  }

  $('settingsBtn').addEventListener('click', () => {
    location.hash = settingsMode ? `#/evento/${current}` : `#/evento/${current}/ajustes`;
  });
  $('copyEvent').addEventListener('click', async () => copyLink(await eventUrl(current)));

  function applyMode() {
    document.querySelectorAll('#v-event .main > .tab').forEach((t) => t.classList.add('hidden'));
    const PLAY = { bingo: '🎵 ¡Jugar al bingo!', rifa: '🎟 ¡Ir a la rifa!', karaoke: '🎤 ¡Ir al karaoke!' };
    $('settingsBtn').textContent = settingsMode ? PLAY[S?.type] || '← Volver' : '⚙ Ajustes';
    $('settingsBtn').classList.toggle('primary', !settingsMode);
    $('settingsBtn').classList.toggle('playcta', settingsMode);
    document.querySelector('#v-event .evbar').classList.toggle('sticky', settingsMode);
    if (!S) return;
    if (settingsMode) {
      $('set-' + S.type).classList.remove('hidden');
      $('set-common').classList.remove('hidden');
    } else {
      $('op-' + S.type).classList.remove('hidden');
    }
  }

  function render() {
    if (!S) return;
    $('evName').textContent = S.name;
    $('evType').textContent = `${ICON[S.type]} ${LABEL[S.type]}`;
    $('closedWarn').classList.toggle('hidden', S.open);
    const online = S.players.filter((p) => p.online).length;
    $('stats').textContent = `👥 ${online} conectados · ${S.players.length} participantes`;
    $('playerBox').classList.toggle('hidden', S.type === 'rifa');
    document.querySelectorAll('#set-common [data-only]').forEach((el) => el.classList.toggle('hidden', el.dataset.only !== S.type));
    applyMode();
    if (S.type === 'bingo') renderBingo();
    if (S.type === 'rifa') renderRifa();
    if (S.type === 'karaoke') renderKaraoke();
    renderCommon();
  }

  // ═════════════ Sonido: YouTube y muestras de Spotify ═════════════
  let yt = null, ytReady = false, pendingClip = null, stopTimer = null, fadeTimer = null, masterVol = 100, playingKind = null;
  const au = $('spAudio');
  window.onYouTubeIframeAPIReady = () => {
    yt = new YT.Player('yt', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => { ytReady = true; yt.setVolume(masterVol); if (pendingYtImport) runPendingImport(); },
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
    if (!fadeTimer) { if (ytReady) yt.setVolume(masterVol); au.volume = masterVol / 100; }
  });

  /**
   * Reproduce un fragmento: YouTube si tiene link, si no la muestra de Spotify; si no hay audio, lo pone el animador.
   * opts.event: aviso al servidor cuando de verdad empieza a sonar. opts.seconds: duración. opts.start: segundo inicial.
   */
  function playClip(song, opts = {}) {
    const seconds = opts.seconds || 10;
    stopAudio();
    $('ytErr').innerHTML = '';
    if (song.yt && ytReady) {
      pendingClip = { event: opts.event, seconds, kind: 'yt' };
      yt.setVolume(masterVol);
      yt.loadVideoById({ videoId: song.yt, startSeconds: opts.start || 0 });
      return;
    }
    if (song.yt && !ytReady) toast('El reproductor de YouTube aún no carga');
    if (song.preview) {
      pendingClip = { event: opts.event, seconds, kind: 'au' };
      au.volume = masterVol / 100;
      au.src = song.preview + (opts.start ? '#t=' + opts.start : '');
      au.play().catch(() => onClipError('el navegador bloqueó el audio; toca la página e intenta de nuevo'));
      return;
    }
    if (opts.event) {
      socket.emit(opts.event, {});
      toast('Esta canción no tiene audio en el panel: ponla tú. La cuenta ya partió.');
    }
  }

  function clipStarted(kind) {
    if (!pendingClip || pendingClip.kind !== kind) return;
    const { event, seconds } = pendingClip;
    pendingClip = null;
    playingKind = kind;
    if (event) socket?.emit(event, {});
    clearTimeout(stopTimer);
    stopTimer = setTimeout(fadeOut, Math.max(0, seconds * 1000 - 1200));
  }
  function onYtState(e) { if (e.data === YT.PlayerState.PLAYING) clipStarted('yt'); }
  au.addEventListener('playing', () => clipStarted('au'));
  au.addEventListener('error', () => { if (pendingClip?.kind === 'au') onClipError('no se pudo cargar la muestra de Spotify'); });

  function onYtError(e) {
    const why = { 2: 'link inválido', 5: 'error del reproductor', 100: 'el video no existe o es privado', 101: 'el dueño no permite reproducirlo fuera de YouTube', 150: 'el dueño no permite reproducirlo fuera de YouTube' }[e.data] || 'error ' + e.data;
    onClipError(why);
  }
  function onClipError(why) {
    const event = pendingClip?.event;
    pendingClip = null;
    toast(`⚠️ No se pudo reproducir (${why}).`);
    $('ytErr').innerHTML = `No se pudo reproducir (${esc(why)}). Cambia el link en ⚙ Ajustes.` +
      (event ? ' <button id="manualCount" class="small">Seguir igual sin audio</button>' : '');
    $('manualCount')?.addEventListener('click', () => { socket.emit(event, {}); $('ytErr').innerHTML = ''; });
  }

  function setVol(v) { if (playingKind === 'yt' && ytReady) yt.setVolume(v); if (playingKind === 'au') au.volume = v / 100; }
  function fadeOut() {
    let v = masterVol;
    const step = Math.max(1, masterVol / 10);
    clearInterval(fadeTimer);
    fadeTimer = setInterval(() => {
      v -= step;
      if (v <= 0) { clearInterval(fadeTimer); fadeTimer = null; stopAudio(); } else setVol(v);
    }, 120);
  }
  function stopAudio() {
    clearTimeout(stopTimer);
    clearInterval(fadeTimer); fadeTimer = null;
    pendingClip = null; playingKind = null;
    if (ytReady) { try { yt.pauseVideo(); yt.setVolume(masterVol); } catch {} }
    try { au.pause(); au.volume = masterVol / 100; } catch {}
  }
  const fadeIfPlaying = () => { clearTimeout(stopTimer); if (playingKind) fadeOut(); };

  // ═════════════ Bingo ═════════════
  const songById = (id) => S?.songs.find((s) => s.id === id);
  const clipSeconds = () => S?.settings.clipSeconds || 10;
  const startOf = (song) => (song.yt ? song.start ?? S?.settings.defaultStart ?? 0 : song.start ?? 0);
  const playBingo = (song, report) => playClip(song, { event: report ? 'clip:playing' : null, seconds: clipSeconds(), start: startOf(song) });

  $('startBtn').addEventListener('click', async () => {
    if (confirm('¿Empezar la partida? Se repartirá un cartón nuevo a cada jugador.')) await call('game:start');
  });
  $('introCdBtn').addEventListener('click', () => call('intro:countdown'));
  $('introClearBtn').addEventListener('click', () => call('intro:clear'));
  $('endBtn').addEventListener('click', async () => {
    if (!confirm('¿Terminar la partida? Los cartones se borran.')) return;
    stopAudio();
    await call('game:end');
  });
  $('nextBtn').addEventListener('click', async () => {
    $('nextBtn').disabled = true;
    const r = await call('draw:next');
    $('nextBtn').disabled = false;
    if (r.ok) playBingo(r.song, true);
  });
  $('replayBtn').addEventListener('click', () => {
    const song = S?.game.current && songById(S.game.current.songId);
    if (!song) return toast('No hay canción actual');
    playBingo(song, true);
  });
  $('stopBtn').addEventListener('click', () => { stopAudio(); call('clip:stop'); });
  $('undoBtn').addEventListener('click', async () => {
    if (!confirm('¿Quitar la última canción de la lista de sonadas?')) return;
    stopAudio();
    await call('draw:undo');
  });
  $('pending').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-id]');
    const song = b && songById(b.dataset.id);
    if (!song || !confirm(`¿Marcar "${song.title}" como la canción que está sonando?`)) return;
    const r = await call('draw:pick', { songId: song.id });
    if (r.ok) playBingo(r.song, true);
  });
  $('pendingFilter').addEventListener('input', () => renderBingo());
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
  $('playerFilter').addEventListener('input', () => renderPlayers());
  $('playerRows').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-id]');
    if (b && confirm('¿Sacar a este jugador?')) call('player:remove', { id: b.dataset.id });
  });

  // Canciones
  $('addBtn').addEventListener('click', async () => {
    const text = $('addText').value.trim();
    if (!text) return;
    $('addBtn').disabled = true;
    $('addMsg').textContent = 'Buscando títulos…';
    const r = await call('songs:add', { text });
    $('addBtn').disabled = false;
    if (!r.ok) return ($('addMsg').textContent = '');
    $('addMsg').textContent = songsReport(r);
    $('addText').value = r.failed.join('\n');
  });
  const songsReport = (r) => `Agregadas: ${r.added}. Repetidas: ${r.skipped}.` +
    (r.notes?.length ? ' ' + r.notes.join(' · ') + '.' : '') + (r.failed.length ? ` No se pudieron leer: ${r.failed.length}.` : '');

  $('plBtn').addEventListener('click', () => importPlaylist($('plUrl').value.trim()));

  async function importPlaylist(url) {
    if (!url) return;
    if (/spotify\.com/.test(url)) {
      $('plBtn').disabled = true;
      $('plMsg').textContent = 'Leyendo Spotify…';
      const r = await call('songs:add', { text: url });
      $('plBtn').disabled = false;
      if (r.ok) { $('plMsg').textContent = songsReport(r); $('plUrl').value = ''; }
      return;
    }
    const m = url.match(/[?&]list=([A-Za-z0-9_-]+)/);
    if (!m) return ($('plMsg').textContent = 'Ese link no parece una playlist. Copia el link de la playlist de Spotify o YouTube.');
    if (!ytReady) return ($('plMsg').textContent = 'El reproductor de YouTube aún no carga, espera unos segundos.');
    $('plBtn').disabled = true;
    $('plMsg').textContent = 'Leyendo la playlist de YouTube…';
    stopAudio();
    yt.cuePlaylist({ listType: 'playlist', list: m[1] });
    const ids = await waitFor(() => { const p = yt.getPlaylist(); return p && p.length ? p : null; }, 15000);
    if (!ids) { $('plBtn').disabled = false; return ($('plMsg').textContent = 'No pude leer la playlist. ¿Es pública o “no listada”?'); }
    $('plMsg').textContent = `Encontré ${ids.length} videos, buscando los títulos…`;
    const r = await call('songs:add', { text: ids.map((id) => 'https://youtu.be/' + id).join('\n') });
    $('plBtn').disabled = false;
    if (r.ok) { $('plMsg').textContent = songsReport(r); $('plUrl').value = ''; }
  }
  function runPendingImport() {
    if (!pendingYtImport || !ytReady || !socket?.connected || !S) return;
    const url = pendingYtImport;
    pendingYtImport = null;
    $('plUrl').value = url;
    importPlaylist(url);
  }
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
  $('clearSongs').addEventListener('click', () => { if (confirm('¿Borrar TODAS las canciones?')) call('songs:clear'); });
  $('songRows').addEventListener('change', (e) => {
    const f = e.target.dataset.f, id = e.target.closest('tr')?.dataset.id;
    if (f && id) call('songs:update', { id, [f]: e.target.value });
  });
  $('songRows').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const id = e.target.closest('tr')?.dataset.id;
    const song = id && songById(id);
    if (!b || !song) return;
    if (b.dataset.a === 'play') {
      if (!song.yt && !song.preview) return toast('Esta canción no tiene audio en el panel');
      playBingo(song, false);
    }
    if (b.dataset.a === 'del' && confirm(`¿Borrar "${song.title}"?`)) call('songs:remove', { id });
  });
  $('setClip').addEventListener('change', (e) => call('settings:set', { clipSeconds: e.target.value }));
  $('setStart').addEventListener('change', (e) => call('settings:set', { defaultStart: e.target.value }));
  $('setReveal').addEventListener('change', (e) => call('settings:set', { revealTitles: e.target.checked }));
  $('cdSecs').addEventListener('change', (e) => call('settings:set', { countdownSeconds: e.target.value }));

  const sourceIcon = (s) => (s.yt ? '▶' : s.preview ? '🟢' : '🎧');

  function renderBingo() {
    const g = S.game;
    const playing = g.phase === 'playing';
    $('phaseBadge').textContent = playing ? `EN JUEGO · ${g.drawn.length}/${S.songs.length} canciones` : 'PREPARANDO';
    $('phaseBadge').classList.toggle('live', playing);
    if (lastWinners !== null && g.winners.length > lastWinners) {
      const w = g.winners[g.winners.length - 1];
      toast(`🏆 ${w.name} ganó ${w.pattern}`);
    }
    lastWinners = g.winners.length;

    $('setupBox').classList.toggle('hidden', playing);
    $('playBox').classList.toggle('hidden', !playing);
    if (!playing) {
      $('setupInfo').textContent = `Hay ${S.songs.length} canciones y ${S.players.length} jugadores esperando.`;
      let warn = '';
      if (S.songs.length < S.minSongs) warn = `Necesitas al menos ${S.minSongs} canciones para armar los cartones (recomendado: 60 a 100). Agrégalas en ⚙ Ajustes.`;
      else if (S.songs.length < 50) warn = `Con ${S.songs.length} canciones los cartones se parecen mucho y habrá muchos ganadores a la vez. Recomendado: 60 a 100.`;
      const noAudio = S.songs.filter((s) => !s.yt && !s.preview).length;
      if (noAudio) warn += (warn ? '<br>' : '') + `${noAudio} canciones no tienen audio en el panel: esas las tendrás que poner tú.`;
      $('setupWarn').innerHTML = warn ? `<div class="warn">${warn}</div>` : '';
      const counting = g.intro?.stage === 'countdown';
      $('startBtn').disabled = $('introCdBtn').disabled = S.songs.length < S.minSongs || counting;
      $('introClearBtn').classList.toggle('hidden', !counting);
    } else {
      const cur = g.current;
      const song = cur && songById(cur.songId);
      $('nowTitle').textContent = song ? `#${cur.n} · ${song.title}` : '—';
      if (!song) $('nowMeta').textContent = 'Presiona “Siguiente canción” para empezar.';
      else if (!cur.endsAt) $('nowMeta').textContent = song.yt || song.preview ? 'Cargando el audio…' : '';
      else if (!cur.ended) $('nowMeta').textContent = `Sonando para los jugadores (${S.settings.clipSeconds}s)`;
      else $('nowMeta').textContent = 'Terminó el fragmento.';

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
      $('pending').innerHTML = left.map((s) => `<li><button data-id="${s.id}">${sourceIcon(s)} ${esc(s.title)}</button></li>`).join('') || '<li class="hint">No quedan canciones.</li>';
      $('drawnCount').textContent = g.drawn.length;
      $('drawn').innerHTML = g.drawn.map((id) => `<li>${esc(songById(id)?.title || '?')}</li>`).join('');
    }
    renderPlayers();

    // Ajustes del bingo
    const locked = g.phase !== 'setup';
    $('songsLocked').classList.toggle('hidden', !locked);
    $('addBtn').disabled = locked; $('plBtn').disabled = locked; $('clearSongs').disabled = locked;
    $('songCount').textContent = S.songs.length;
    const sig = JSON.stringify([locked, S.songs, S.settings.defaultStart]);
    if (sig !== songsSig && !$('songRows').contains(document.activeElement)) {
      songsSig = sig;
      $('songRows').innerHTML = S.songs.map((s, i) => `
        <tr data-id="${s.id}">
          <td>${i + 1} ${sourceIcon(s)}</td>
          <td><input data-f="title" value="${esc(s.title)}" ${locked ? 'disabled' : ''}></td>
          <td><input data-f="yt" value="${esc(s.yt || '')}" placeholder="${s.preview ? '(Spotify)' : '(sin video)'}" style="min-width:110px"></td>
          <td class="num"><input data-f="start" value="${s.start ?? ''}" placeholder="${s.yt ? S.settings.defaultStart : 0}"></td>
          <td style="white-space:nowrap"><button class="small" data-a="play" title="Probar">▶</button>
            <button class="small danger" data-a="del" ${locked ? 'disabled' : ''} title="Borrar">✕</button></td>
        </tr>`).join('');
    }
    const st = S.settings;
    if (document.activeElement !== $('setClip')) $('setClip').value = st.clipSeconds;
    if (document.activeElement !== $('setStart')) $('setStart').value = st.defaultStart;
    if (document.activeElement !== $('cdSecs')) $('cdSecs').value = st.countdownSeconds;
    $('setReveal').checked = st.revealTitles;
  }

  function renderPlayers() {
    $('playersCount').textContent = S.players.length;
    const q = $('playerFilter').value.trim().toLowerCase();
    const list = S.players.filter((p) => !q || p.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
    $('playersInfo').textContent = `${S.players.length} jugadores, ${S.players.filter((p) => p.online).length} conectados ahora.`;
    $('playerRows').innerHTML = list.map((p) => `
      <tr><td><span class="dot ${p.online ? 'on' : ''}"></span>${esc(p.name)}</td>
        <td>${p.hasCard ? p.marks : '—'}</td><td>${p.wins ? '🏆 ' + p.wins : ''}</td>
        <td><button class="small danger" data-id="${p.id}">Sacar</button></td></tr>`).join('');
  }

  function bingoTick() {
    const i = S?.type === 'bingo' && S.game.intro;
    let status = '';
    if (i?.stage === 'countdown') {
      const left = Math.ceil((i.endsAt - (Date.now() + adminOffset)) / 1000);
      status = left > 0 ? `En los celulares: “El bingo empieza en ${left}…”` : 'Repartiendo los cartones…';
    }
    if ($('introStatus').textContent !== status) $('introStatus').textContent = status;
  }

  // ═════════════ Rifa ═════════════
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
  $('rfFilter').addEventListener('input', () => renderRifa());
  $('rfRows').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-n]');
    if (b && confirm(`¿Liberar la balota ${b.dataset.n}? La persona tendrá que escoger otra.`)) call('raffle:remove', { number: Number(b.dataset.n) });
  });

  function renderRifa() {
    const r = S.raffle;
    const total = r.to - r.from + 1;
    $('phaseBadge').textContent = r.drawing ? 'RIFANDO…' : r.open ? 'INSCRIPCIÓN ABIERTA' : 'INSCRIPCIÓN CERRADA';
    $('phaseBadge').classList.toggle('live', r.open || !!r.drawing);
    $('rfBadge').textContent = $('phaseBadge').textContent;
    $('rfBadge').classList.toggle('live', r.open || !!r.drawing);
    $('rfPrizeNow').textContent = r.prize || '(sin premio definido: ponlo en ⚙ Ajustes)';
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
    const sig = JSON.stringify([r.prize, r.from, r.to]);
    if (sig !== rfSig && !['rfPrize', 'rfFrom', 'rfTo'].some((f) => document.activeElement === $(f))) {
      rfSig = sig;
      $('rfPrize').value = r.prize; $('rfFrom').value = r.from; $('rfTo').value = r.to;
    }
  }

  // ═════════════ Karaoke ═════════════
  let kPlayTimer = null, editingK = null, kFormSig = '', preview = null, syncing = null;
  const kSongs = () => S?.karaoke.songs || [];
  const kById = (id) => kSongs().find((s) => s.id === id);
  const fmt = (t) => { const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };

  $('kOpList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-sing]');
    if (!b) return;
    const r = await call('karaoke:play', { id: b.dataset.sing });
    if (!r.ok) return;
    const s = r.song;
    clearTimeout(kPlayTimer);
    stopAudio();
    kPlayTimer = setTimeout(() => {
      if (s.yt) playClip(s, { event: 'karaoke:playing', seconds: s.duration, start: s.start });
      else { socket.emit('karaoke:playing', {}); toast('Esta canción no tiene video: ponla tú. La letra ya está corriendo.'); }
    }, PREP_MS);
  });
  $('kStopBtn').addEventListener('click', () => { clearTimeout(kPlayTimer); fadeIfPlaying(); call('karaoke:stop'); });

  $('kSetList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    const id = b.dataset.id, s = kById(id);
    if (b.dataset.k === 'edit') openKForm(s);
    if (b.dataset.k === 'del' && confirm(`¿Borrar "${s.title}" del karaoke?`)) { call('karaoke:remove', { id }); if (editingK === id) closeKForm(); }
    if (b.dataset.k === 'up' || b.dataset.k === 'down') call('karaoke:move', { id, dir: b.dataset.k === 'up' ? -1 : 1 });
  });
  $('kNewBtn').addEventListener('click', () => openKForm(null));
  $('kCancel').addEventListener('click', closeKForm);

  function openKForm(s) {
    editingK = s?.id || null;
    $('kFormHead').textContent = s ? `Editar: ${s.title}` : 'Nueva canción';
    $('kTitle').value = s?.title || '';
    $('kYt').value = s?.yt ? 'https://youtu.be/' + s.yt : '';
    $('kStart').value = s?.start || 0;
    $('kDur').value = s?.duration || 60;
    $('kRaw').value = s?.raw || '';
    $('kMsg').textContent = '';
    $('kFormBox').classList.remove('hidden');
    $('kTitle').focus();
  }
  function closeKForm() {
    editingK = null; syncing = null; preview = null; stopAudio();
    $('kFormBox').classList.add('hidden'); $('syncBox').classList.add('hidden'); $('kPreview').classList.add('hidden');
  }
  async function saveK() {
    const d = { title: $('kTitle').value, yt: $('kYt').value, start: $('kStart').value, duration: $('kDur').value, raw: $('kRaw').value };
    const r = editingK ? await call('karaoke:update', { id: editingK, ...d }) : await call('karaoke:add', d);
    if (!r.ok) return null;
    editingK = r.song.id;
    $('kFormHead').textContent = `Editar: ${r.song.title}`;
    $('kMsg').textContent = `Guardado ✔ (${r.song.lines.length} versos)`;
    return r.song;
  }
  $('kSave').addEventListener('click', saveK);

  $('kTest').addEventListener('click', async () => {
    const s = await saveK();
    if (!s) return;
    if (!s.yt) return toast('Pon el link de YouTube para probar');
    preview = s;
    $('kPreview').classList.remove('hidden');
    playClip(s, { seconds: s.duration, start: s.start });
  });
  $('kStopTest').addEventListener('click', () => { stopAudio(); preview = null; $('kPreview').classList.add('hidden'); });

  $('kSync').addEventListener('click', async () => {
    const lines = $('kRaw').value.split(/\r?\n/).map((x) => x.trim())
      .filter((x) => x && !/^\[[a-z]+:.*\]$/i.test(x))
      .map((x) => x.replace(/^\[?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?\]?\s*/, ''))
      .filter(Boolean);
    if (!lines.length) return toast('Primero pega la letra');
    const s = await saveK();
    if (!s) return;
    if (!s.yt) return toast('Pon el link de YouTube para marcar los tiempos');
    preview = null;
    $('kPreview').classList.add('hidden');
    syncing = { lines, times: [], idx: 0 };
    $('syncBox').classList.remove('hidden');
    updateSync();
    playClip(s, { seconds: s.duration + 15, start: s.start });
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
    if (syncing.idx >= syncing.lines.length) finishSync(); else updateSync();
  }
  async function finishSync() {
    if (!syncing) return;
    const s = syncing;
    syncing = null;
    $('syncBox').classList.add('hidden');
    stopAudio();
    $('kRaw').value = s.lines.map((l, i) => (s.times[i] != null ? `${fmt(s.times[i])} ${l}` : l)).join('\n');
    if (await saveK()) $('kMsg').textContent += ' — tiempos marcados. Revisa con “▶ Probar con letra”.';
  }
  $('syncMark').addEventListener('click', (e) => { e.currentTarget.blur(); syncMark(); });
  $('syncDone').addEventListener('click', finishSync);
  document.addEventListener('keydown', (e) => {
    if (syncing && e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) { e.preventDefault(); syncMark(); }
  });

  function renderKaraoke() {
    const cur = S.karaoke.current, cs = cur && kById(cur.songId);
    $('phaseBadge').textContent = cs ? 'CANTANDO' : 'EN PAUSA';
    $('phaseBadge').classList.toggle('live', !!cs);
    $('kNowTitle').textContent = cs ? cs.title : '—';
    const songs = kSongs();
    $('kOpList').innerHTML = songs.map((s) => `
      <li class="${cs?.id === s.id ? 'current' : ''}"><div><b>${esc(s.title)}</b>
        <div class="hint">${s.yt ? '▶ YouTube' : '🎧 sin video (la pones tú)'} · ${s.lines.length} versos · ${s.duration}s</div></div>
        <button class="primary" data-sing="${s.id}">▶ Cantar</button></li>`).join('')
      || '<li class="hint">No hay canciones. Agrégalas en ⚙ Ajustes.</li>';
    $('kSetList').innerHTML = songs.map((s, i) => `
      <li><div><b>${esc(s.title)}</b><div class="hint">${s.yt ? '▶ YouTube' : '🎧 sin video'} · ${s.lines.length} versos</div></div>
        <span class="row">
          <button class="small" data-k="up" data-id="${s.id}" ${i === 0 ? 'disabled' : ''}>▲</button>
          <button class="small" data-k="down" data-id="${s.id}" ${i === songs.length - 1 ? 'disabled' : ''}>▼</button>
          <button class="small" data-k="edit" data-id="${s.id}">Editar letra</button>
          <button class="small danger" data-k="del" data-id="${s.id}">✕</button>
        </span></li>`).join('') || '<li class="hint">Todavía no hay canciones.</li>';
  }

  function karaokeTick() {
    if (preview && ytReady) {
      const t = yt.getCurrentTime();
      Intro.renderLyrics($('kPreview'), preview.lines, t, '');
      if (t > preview.start + preview.duration + 1) preview = null;
    }
    if (S?.type !== 'karaoke') return;
    const cur = S.karaoke.current, s = cur && kById(cur.songId);
    const box = $('kLive');
    box.classList.toggle('hidden', !s);
    let meta = '';
    if (s) {
      const nowS = Date.now() + adminOffset;
      if (!cur.playingAt) { meta = 'En los celulares: “¡Prepárate, vamos a cantar!”…'; Intro.renderLyrics(box, s.lines.slice(0, 2), null, ''); }
      else if (cur.ended || nowS >= cur.endsAt) { meta = 'Terminó la canción.'; Intro.renderLyrics(box, [], null, '¡Bien cantado! 👏'); }
      else { meta = 'Así va la letra en los celulares:'; Intro.renderLyrics(box, s.lines, s.start + (nowS - cur.playingAt) / 1000, ''); }
    } else meta = 'Elige una canción y toca ▶ Cantar.';
    if ($('kNowMeta').textContent !== meta) $('kNowMeta').textContent = meta;
  }

  // ═════════════ Ajustes comunes ═════════════
  const textFields = { setBrand: 'brand', setTitle: 'eventTitle', setHeader: 'gameHeader', setWelcome: 'welcome' };
  for (const [id, key] of Object.entries(textFields)) $(id).addEventListener('change', (e) => call('settings:set', { [key]: e.target.value }));
  $('evRenameBtn').addEventListener('click', () => call('event:name', { name: $('evRename').value }).then((r) => r.ok && toast('Nombre guardado ✔')));
  $('evOpenBtn').addEventListener('click', () => {
    if (S.open && !confirm('¿Cerrar el evento? Los vecinos dejan de verlo (no se borra nada).')) return;
    call('event:open', { open: !S.open });
  });
  $('reopenBtn').addEventListener('click', () => call('event:open', { open: true }));
  $('evPwBtn').addEventListener('click', async () => {
    const pw = prompt(`Contraseña propia para el animador de "${S.name}".\nDéjala vacía para quitarla (solo entraría la contraseña principal).`, '');
    if (pw === null) return;
    const r = await mcall('room:update', { slug: current, password: pw });
    if (r.ok) toast(pw ? '🔒 Contraseña guardada' : 'Contraseña quitada');
  });
  $('evDupBtn').addEventListener('click', async () => {
    const name = prompt('Nombre del evento nuevo (copia de este, sin participantes):', S.name + ' (copia)');
    if (!name) return;
    const r = await mcall('room:create', { type: S.type, name, copyFrom: current });
    if (r.ok) { toast('✔ Copia creada'); location.hash = `#/evento/${r.slug}/ajustes`; }
  });
  $('evDelBtn').addEventListener('click', () => deleteEvent(current));

  function renderCommon() {
    const st = S.settings;
    const sig = JSON.stringify([st.brand, st.eventTitle, st.gameHeader, st.welcome, S.name]);
    const editing = [...Object.keys(textFields), 'evRename'].some((f) => document.activeElement === $(f));
    if (sig !== textSig && !editing) {
      textSig = sig;
      for (const [id, key] of Object.entries(textFields)) $(id).value = st[key] || '';
      $('evRename').value = S.name;
    }
    $('evOpenBtn').textContent = S.open ? 'Cerrar evento' : 'Reabrir evento';
    $('evOpenBtn').className = S.open ? 'small' : 'small primary';
    $('evPwInfo').textContent = S.hasPassword ? 'Tiene contraseña propia 🔒' : 'Sin contraseña propia';
  }

  // ═════════════ Animación del panel ═════════════
  function tick() {
    requestAnimationFrame(tick);
    bingoTick();
    karaokeTick();
  }
  requestAnimationFrame(tick);

  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 5000);
  }
})();
