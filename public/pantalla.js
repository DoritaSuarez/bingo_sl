(() => {
  const $ = (id) => document.getElementById(id);
  const CIRC = 282.7;
  const LOGO = {
    bingo: '🎵 Bingo <span>Musical</span>',
    rifa: '🎟 <span>Rifa</span>',
    karaoke: '🎤 <span>Karaoke</span>',
  };
  let game = null, offset = 0;
  const SLUG = decodeURIComponent(location.pathname.split('/')[2] || '');
  const socket = io('/b/' + SLUG);
  socket.on('connect_error', (err) => { if (err.message === 'Invalid namespace') location.href = '/'; });
  socket.on('room:deleted', () => (location.href = '/'));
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

  function list(ol, items, empty) {
    ol.innerHTML = '';
    items.forEach((t) => { const li = document.createElement('li'); li.textContent = t; ol.appendChild(li); });
    if (!items.length) ol.innerHTML = `<li class="hint">${empty}</li>`;
  }

  function render() {
    const g = game;
    $('evBrand').textContent = g.brand || '';
    $('evTitle').textContent = g.eventTitle || '';
    if ($('evLogo').innerHTML !== LOGO[g.type]) $('evLogo').innerHTML = LOGO[g.type];
    document.title = `${g.eventTitle || g.name} · Pantalla`;
    const isBingo = g.type === 'bingo';
    $('patSide').classList.toggle('hidden', !isBingo);
    $('winSide').classList.toggle('hidden', g.type === 'karaoke');
    if (isBingo) {
      $('evWelcome').textContent = g.phase === 'setup' && !g.intro ? g.welcome || '' : '';
      $('patName').textContent = g.patternName + (g.pattern === 'line' ? ' (fila, columna o diagonal)' : '');
      $('bigPat').innerHTML = cells(g).map((on) => `<i class="${on ? 'on' : ''}"></i>`).join('');
      list($('winners'), g.winners.map((w) => `${w.name} — ${w.pattern}`), 'Aún nadie');
    } else if (g.type === 'rifa') {
      const r = g.raffle, total = r.to - r.from + 1;
      $('evWelcome').textContent = r.open ? g.welcome || '' : '';
      $('rPrize').textContent = r.prize ? `Premio: ${r.prize}` : '';
      $('rState').textContent = r.open
        ? `🎟 ${r.taken.length} de ${total} balotas tomadas · ¡escanea y escoge la tuya!`
        : `${r.taken.length} balotas en juego · inscripción cerrada`;
      list($('winners'), r.winners.map((w) => `Balota ${w.number} — ${w.name}${w.prize ? ' · ' + w.prize : ''}`), 'Aún no se rifa');
    } else {
      $('evWelcome').textContent = g.karaoke?.current ? '' : g.welcome || '';
    }
    if (!g.open) $('evWelcome').textContent = 'Este evento está cerrado.';
  }

  const drawEls = { box: $('drawOverlay'), label: $('drawLabel'), num: $('drawNum'), who: $('drawWho') };
  const introEls = { sing: $('introSing'), count: $('introCount'), title: $('introTitle'), lyrics: $('introLyrics'), num: $('introNum') };
  const show = (id, on) => $(id).classList.toggle('hidden', !on);

  function tickKaraoke(nowS) {
    const cur = game.karaoke?.current;
    show('introBox', true);
    show('introSing', true); show('introCount', false);
    $('singHead').classList.toggle('hidden', !!cur?.playingAt);
    const title = cur ? `🎵 ${cur.title}` : '';
    if ($('introTitle').textContent !== title) $('introTitle').textContent = title;
    const el = $('introLyrics');
    if (!cur) return Intro.renderLyrics(el, [], null, 'Espera la próxima canción 🎶');
    if (!cur.playingAt) return Intro.renderLyrics(el, cur.lines.slice(0, 2), null, '');
    if (cur.ended || nowS >= cur.endsAt) return Intro.renderLyrics(el, [], null, '¡Bien cantado! 👏');
    if (!cur.lines.length) return Intro.renderLyrics(el, [], null, '🎶 ¡A cantar!');
    Intro.renderLyrics(el, cur.lines, cur.start + (nowS - cur.playingAt) / 1000, '');
  }

  function tick() {
    requestAnimationFrame(tick);
    if (!game) return;
    const nowS = Date.now() + offset;
    show('rifaBox', game.type === 'rifa');
    if (game.type === 'rifa') {
      show('gameBox', false); show('introBox', false);
      return RaffleDraw.update(drawEls, game.raffle, nowS, null);
    }
    if (game.type === 'karaoke') { show('gameBox', false); return tickKaraoke(nowS); }

    // Bingo
    $('singHead').classList.remove('hidden');
    const inIntro = !!game.intro && game.phase !== 'playing';
    show('introBox', inIntro);
    show('gameBox', !inIntro);
    if (inIntro) return Intro.update(introEls, game.intro, nowS);
    const cur = game.current;
    let state = '', title = '', frac = 0;
    if (game.phase !== 'playing') {
      state = '¡Escanea el código y escribe tu nombre!';
    } else if (!cur) {
      state = 'Empezamos en un momento…';
    } else if (!cur.endsAt) {
      state = 'Preparando la canción…';
    } else {
      const left = cur.endsAt - nowS;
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
