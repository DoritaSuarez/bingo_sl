(() => {
  const $ = (id) => document.getElementById(id);
  const CIRC = 282.7;
  let game = null, offset = 0;
  const SLUG = decodeURIComponent(location.pathname.split('/')[2] || '');
  const socket = io('/b/' + SLUG);
  socket.on('connect_error', (err) => { if (err.message === 'Invalid namespace') location.href = '/'; });
  document.querySelector('.join img').src = `/b/${SLUG}/qr.svg`;

  socket.on('connect', () => socket.emit('screen'));
  socket.on('online', (n) => ($('online').textContent = n));
  socket.on('game', (g) => { game = g; offset = g.serverNow - Date.now(); render(); });

  let celebrateTimer;
  socket.on('winner', (w) => {
    $('celebrateText').textContent = `${w.name} · ${w.pattern}`;
    $('celebrate').classList.remove('hidden');
    clearTimeout(celebrateTimer);
    celebrateTimer = setTimeout(() => $('celebrate').classList.add('hidden'), 7000);
  });

  fetch(`/b/${SLUG}/config.json`).then((r) => r.json()).then((c) => ($('joinUrl').textContent = c.joinUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''))).catch(() => {});

  function cells(g) {
    if (g.pattern === 'full') return Array(25).fill(true);
    if (g.pattern === 'corners') return Array.from({ length: 25 }, (_, i) => [0, 4, 20, 24].includes(i));
    if (g.pattern === 'custom') return g.mask;
    return Array.from({ length: 25 }, (_, i) => i >= 10 && i < 15);
  }

  function render() {
    const g = game;
    $('evBrand').textContent = g.brand || '';
    $('evTitle').textContent = g.eventTitle || '';
    document.title = g.eventTitle ? `${g.eventTitle} · Pantalla` : 'Bingo Musical · Pantalla';
    // La bienvenida solo mientras se prepara (sin previa en curso)
    $('evWelcome').textContent = g.phase === 'setup' && !g.intro ? g.welcome || '' : '';
    $('patName').textContent = g.patternName + (g.pattern === 'line' ? ' (fila, columna o diagonal)' : '');
    $('bigPat').innerHTML = cells(g).map((on) => `<i class="${on ? 'on' : ''}"></i>`).join('');
    const ol = $('winners');
    ol.innerHTML = '';
    g.winners.forEach((w) => { const li = document.createElement('li'); li.textContent = `${w.name} — ${w.pattern}`; ol.appendChild(li); });
    if (!g.winners.length) ol.innerHTML = '<li class="hint">Aún nadie</li>';

    // Rifa en la barra lateral
    const r = g.raffle;
    const showRaffle = r && (r.open || r.taken.length || r.winners.length);
    $('raffleSide').classList.toggle('hidden', !showRaffle);
    if (showRaffle) {
      const total = r.to - r.from + 1;
      $('raffleInfo').textContent = (r.prize ? `· ${r.prize} ` : '') + (r.open ? `· inscripción abierta (${r.taken.length}/${total})` : `· ${r.taken.length} balotas`);
      const rw = $('raffleWinners');
      rw.innerHTML = '';
      r.winners.forEach((w) => { const li = document.createElement('li'); li.textContent = `Balota ${w.number} — ${w.name}`; rw.appendChild(li); });
    }
  }

  const drawEls = { box: $('drawOverlay'), label: $('drawLabel'), num: $('drawNum'), who: $('drawWho') };
  const introEls = { sing: $('introSing'), count: $('introCount'), title: $('introTitle'), lyrics: $('introLyrics'), num: $('introNum') };

  function tick() {
    requestAnimationFrame(tick);
    if (!game) return;
    if (game.raffle) RaffleDraw.update(drawEls, game.raffle, Date.now() + offset, null);
    const inIntro = !!game.intro && game.phase !== 'playing';
    $('introBox').classList.toggle('hidden', !inIntro);
    $('gameBox').classList.toggle('hidden', inIntro);
    if (inIntro) return Intro.update(introEls, game.intro, Date.now() + offset);
    const cur = game.current;
    let state = '', title = '', frac = 0;
    if (game.phase !== 'playing') {
      state = '¡Escanea el código y escribe tu nombre!';
    } else if (!cur) {
      state = 'Empezamos en un momento…';
    } else if (!cur.endsAt) {
      state = 'Preparando la canción…';
    } else {
      const left = cur.endsAt - (Date.now() + offset);
      if (left > 0 && !cur.ended) {
        state = `🎶 Sonando… ${Math.ceil(left / 1000)}`;
        frac = left / (game.clipSeconds * 1000);
      } else {
        state = '¿La tienes en tu cartón?';
        if (cur.title) title = cur.title;
      }
    }
    $('sNum').textContent = cur && game.phase === 'playing' ? cur.n : '–';
    $('sOf').textContent = game.phase === 'playing' ? `de ${game.total}` : '';
    if ($('sState').textContent !== state) $('sState').textContent = state;
    if ($('sTitle').textContent !== title) $('sTitle').textContent = title;
    $('ringArc').setAttribute('stroke-dashoffset', String(CIRC * (1 - Math.min(1, frac))));
  }
  requestAnimationFrame(tick);
})();
