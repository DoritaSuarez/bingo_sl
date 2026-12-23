(() => {
  const $ = (id) => document.getElementById(id);
  // El evento sale del link: /b/<slug>
  const SLUG = decodeURIComponent(location.pathname.split('/')[2] || '');
  // Identidad única del vecino (la misma para todos los eventos)
  const TOKEN_KEY = 'bingoToken';
  const store = {
    get() {
      try {
        // Compatibilidad: la versión anterior guardaba un token por bingo
        return localStorage.getItem(TOKEN_KEY) || localStorage.getItem('bingoMusicalToken:' + SLUG);
      } catch { return null; }
    },
    set(v) { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch {} },
  };

  const LOGO = {
    bingo: '🎵 Bingo <span>Musical</span>',
    rifa: '🎟 <span>Rifa</span>',
    karaoke: '🎤 <span>Karaoke</span>',
  };

  let token = store.get();
  let me = null;
  let game = null;
  let offset = 0; // reloj del servidor - reloj local
  let cardSig = '';
  const now = () => Date.now() + offset;

  const socket = io('/b/' + SLUG);
  // Si el evento no existe (o lo borraron) se vuelve a la lista de eventos
  socket.on('connect_error', (err) => { if (err.message === 'Invalid namespace') location.href = '/'; });
  socket.on('room:deleted', () => { alert('Este evento terminó.'); location.href = '/'; });

  // ── Conexión ──
  socket.on('connect', () => {
    $('offline').classList.add('hidden');
    if (!token) return show();
    socket.emit('hello', { token }, (r) => {
      if (r && r.ok) setMe(r.me);
      else { token = null; store.set(null); me = null; show(); }
    });
  });
  socket.on('disconnect', () => $('offline').classList.remove('hidden'));

  socket.on('game', (g) => {
    offset = g.serverNow - Date.now();
    const prevN = game?.current?.n;
    game = g;
    if (g.type === 'bingo' && g.current && prevN !== undefined && g.current.n !== prevN) {
      try { navigator.vibrate?.(120); } catch {}
    }
    show();
  });
  socket.on('me', (m) => setMe(m));
  socket.on('marks', (marks) => { if (me) { me.marks = marks; renderCard(); } });
  socket.on('winner', (w) => toast(`🎉 ${w.name} cantó ${w.pattern}`));
  socket.on('kicked', () => { me = null; show(); });

  function setMe(m) {
    me = m;
    token = m.token;
    store.set(token);
    show();
  }

  // ── Vistas ──
  const VIEWS = ['loading', 'closed', 'join', 'wait', 'intro', 'game', 'rifa', 'karaoke'];
  function view(name) {
    for (const v of VIEWS) $('v-' + v).classList.toggle('hidden', v !== name);
    $('backLink').classList.toggle('hidden', name === 'game');
  }
  function fillTexts() {
    const set = (sel, v) => document.querySelectorAll(sel).forEach((el) => (el.textContent = v || ''));
    set('[data-ev="header"]', game.gameHeader);
    set('[data-ev="brand"]', game.brand);
    set('[data-ev="title"]', game.eventTitle);
    set('[data-ev="welcome"]', game.welcome);
    set('[data-me="name"]', me?.name);
    document.querySelectorAll('[data-ev="logo"]').forEach((el) => { if (el.innerHTML !== LOGO[game.type]) el.innerHTML = LOGO[game.type]; });
    document.title = `${game.eventTitle || game.name} · Bingo y Pachanga`;
  }
  function show() {
    if (!game) return view('loading');
    fillTexts();
    if (!game.open) return view('closed');
    if (!me) return view('join');
    if (game.type === 'rifa') { view('rifa'); return renderRaffle(); }
    if (game.type === 'karaoke') return view('karaoke');
    // Bingo
    if (game.intro && game.phase !== 'playing') return view('intro');
    if (game.phase !== 'playing' || !me.card) return view('wait');
    view('game');
    renderCard();
    renderStatus();
  }

  // ── Unirse (solo si entró directo por el link del evento sin haber escrito su nombre) ──
  $('joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('name').value.trim();
    if (!name) return;
    $('joinErr').textContent = '';
    const btn = e.submitter || $('joinForm').querySelector('button');
    btn.disabled = true;
    socket.timeout(10000).emit('join', { name }, (err, r) => {
      btn.disabled = false;
      if (err) return ($('joinErr').textContent = 'No hubo respuesta, intenta de nuevo.');
      if (!r.ok) return ($('joinErr').textContent = r.error || 'Error');
      setMe(r.me);
    });
    keepAwake();
  });

  // ── Cartón del bingo ──
  function splitTitle(t) {
    const i = t.indexOf(' - ');
    return i > 0 ? [t.slice(0, i), t.slice(i + 3)] : [t, ''];
  }
  function renderCard() {
    if (!me || !me.card) return;
    const el = $('card');
    const sig = me.gameId + '|' + me.card.join('|');
    if (sig !== cardSig) {
      cardSig = sig;
      el.innerHTML = '';
      me.card.forEach((title, i) => {
        const b = document.createElement('div');
        b.className = 'cell';
        b.dataset.i = i;
        if (title === null) {
          b.classList.add('free');
          b.textContent = '★ LIBRE';
        } else {
          const [a, s] = splitTitle(title);
          const strong = document.createElement('b');
          strong.textContent = a;
          b.appendChild(strong);
          if (s) { const sm = document.createElement('small'); sm.textContent = s; b.appendChild(sm); }
          b.setAttribute('role', 'button');
          b.title = title;
        }
        el.appendChild(b);
      });
    }
    [...el.children].forEach((c, i) => c.classList.toggle('on', i !== 12 && !!me.marks?.[i]));
  }
  $('card').addEventListener('click', (e) => {
    const c = e.target.closest('.cell');
    if (!c || c.classList.contains('free') || !me?.marks) return;
    const i = Number(c.dataset.i);
    me.marks[i] = !me.marks[i];
    c.classList.toggle('on', me.marks[i]);
    socket.emit('mark', { i, on: me.marks[i] });
    keepAwake();
  });

  function patternCells(g) {
    if (g.pattern === 'full') return Array(25).fill(true);
    if (g.pattern === 'corners') return Array.from({ length: 25 }, (_, i) => [0, 4, 20, 24].includes(i));
    if (g.pattern === 'custom') return g.mask;
    return Array.from({ length: 25 }, (_, i) => i >= 10 && i < 15); // línea: ejemplo con la fila del medio
  }
  function renderStatus() {
    const g = game;
    const mini = $('patMini');
    mini.className = 'mini' + (g.pattern === 'line' ? ' line' : '');
    mini.innerHTML = patternCells(g).map((on) => `<i class="${on ? 'on' : ''}"></i>`).join('');
    $('patName').textContent = g.patternName + (g.pattern === 'line' ? ' (cualquiera)' : '');
    const rev = g.revealed;
    $('revealedBox').classList.toggle('hidden', !rev);
    if (rev) {
      $('revCount').textContent = rev.length;
      const ol = $('revealed');
      ol.innerHTML = '';
      rev.forEach((t) => { const li = document.createElement('li'); li.textContent = t; ol.appendChild(li); });
    }
  }

  // ── Animaciones (cuenta regresiva, karaoke, sorteo de la rifa) ──
  const introEls = { sing: $('introSing'), count: $('introCount'), title: $('introTitle'), lyrics: $('introLyrics'), num: $('introNum') };
  const drawEls = { box: $('drawOverlay'), label: $('drawLabel'), num: $('drawNum'), who: $('drawWho') };

  function tickKaraoke() {
    const cur = game.karaoke?.current;
    const title = cur ? `🎵 ${cur.title}` : '';
    if ($('kTitle').textContent !== title) $('kTitle').textContent = title;
    const el = $('kLyrics');
    if (!cur) return Intro.renderLyrics(el, [], null, 'Espera la próxima canción 🎶');
    const t = now();
    if (!cur.playingAt) return Intro.renderLyrics(el, cur.lines.slice(0, 2), null, '¡Prepárate, vamos a cantar!');
    if (cur.ended || t >= cur.endsAt) return Intro.renderLyrics(el, [], null, '¡Bien cantado! 👏');
    if (!cur.lines.length) return Intro.renderLyrics(el, [], null, '🎶 ¡A cantar!');
    Intro.renderLyrics(el, cur.lines, cur.start + (t - cur.playingAt) / 1000, '');
  }

  function tick() {
    requestAnimationFrame(tick);
    if (!game || !game.open) return;
    if (game.type === 'rifa') return RaffleDraw.update(drawEls, game.raffle, now(), me?.raffleNumber ?? null);
    if (game.type === 'karaoke') return me && tickKaraoke();
    if (game.intro && game.phase !== 'playing' && me) return Intro.update(introEls, game.intro, now());
    if (game.phase !== 'playing') return;
    const cur = game.current;
    let text, pct = 0, sub = '';
    if (!cur) {
      text = 'Esperando la primera canción…';
    } else if (!cur.endsAt) {
      text = `🎶 Canción ${cur.n} — preparando…`;
    } else {
      const left = cur.endsAt - now();
      if (left > 0 && !cur.ended) {
        text = `🎶 Canción ${cur.n} sonando… ${Math.ceil(left / 1000)}s`;
        pct = Math.min(100, (left / (game.clipSeconds * 1000)) * 100);
      } else {
        text = `Canción ${cur.n} terminó. ¿La tienes?`;
        if (cur.title) sub = `Era: ${cur.title}`;
      }
    }
    if ($('songN').textContent !== text) $('songN').textContent = text;
    if ($('songTitle').textContent !== sub) $('songTitle').textContent = sub;
    $('barFill').style.width = pct + '%';

    const btn = $('bingoBtn');
    const lock = (me?.lockUntil || 0) - now();
    if (lock > 0) {
      btn.disabled = true;
      btn.textContent = `Espera ${Math.ceil(lock / 1000)}s`;
    } else if (btn.dataset.busy !== '1') {
      btn.disabled = false;
      btn.textContent = '¡BINGO!';
    }
  }
  requestAnimationFrame(tick);

  // ── ¡BINGO! ──
  $('bingoBtn').addEventListener('click', () => {
    const btn = $('bingoBtn');
    btn.dataset.busy = '1';
    btn.disabled = true;
    btn.textContent = 'Revisando…';
    const msg = $('claimMsg');
    socket.timeout(10000).emit('claim', {}, (err, r) => {
      btn.dataset.busy = '';
      if (err) { msg.className = 'msg bad'; msg.textContent = 'No hubo respuesta, intenta de nuevo.'; return; }
      if (r.ok) {
        msg.className = 'msg ok';
        msg.textContent = `¡Ganaste ${r.pattern}! Acércate al escenario.`;
        $('celebrateText').textContent = `${r.pattern} válido ✅ Acércate al escenario y muestra esta pantalla.`;
        $('celebrate').classList.remove('hidden');
        try { navigator.vibrate?.([200, 100, 200, 100, 400]); } catch {}
      } else {
        msg.className = 'msg bad';
        msg.textContent = r.reason || 'No es válido.';
        if (r.lockUntil && me) me.lockUntil = r.lockUntil;
      }
    });
  });
  $('celebrateClose').addEventListener('click', () => $('celebrate').classList.add('hidden'));

  // ── Rifa ──
  let rPaidOk = false; // ya marcó "YA PAGUÉ MI CUOTA" y presionó Seguir

  function renderRaffle() {
    const r = game.raffle;
    const mine = me?.raffleNumber ?? null;
    $('rafflePrize').textContent = r.prize ? `Premio: ${r.prize}` : '';
    $('rafflePrize').classList.toggle('hidden', !r.prize);
    const step = mine !== null ? 'Mine' : !r.open ? 'Closed' : !rPaidOk ? 'Pay' : 'Pick';
    for (const s of ['Mine', 'Closed', 'Pay', 'Pick']) $('rStep' + s).classList.toggle('hidden', s !== step);
    if (step === 'Mine') $('rMyNum').textContent = mine;
    if (step === 'Pick') renderGrid(r);
    $('rWinners').classList.toggle('hidden', !r.winners.length);
    const ol = $('rWinnersList');
    ol.innerHTML = '';
    r.winners.forEach((w) => { const li = document.createElement('li'); li.textContent = `Balota ${w.number} — ${w.name}${w.prize ? ' · ' + w.prize : ''}`; ol.appendChild(li); });
  }

  function renderGrid(r) {
    const taken = new Set(r.taken);
    const total = r.to - r.from + 1;
    $('rFree').textContent = `${total - taken.size} libres de ${total}`;
    const g = $('rGrid');
    const sig = `${r.from}-${r.to}|${r.taken.join(',')}`;
    if (g.dataset.sig === sig) return;
    g.dataset.sig = sig;
    let html = '';
    for (let n = r.from; n <= r.to; n++) {
      const t = taken.has(n);
      html += `<button class="ball${t ? ' taken' : ''}" data-n="${n}" ${t ? 'disabled' : ''}>${n}</button>`;
    }
    g.innerHTML = html;
  }

  function pickBall(data) {
    $('rMsg').textContent = '';
    socket.timeout(10000).emit('raffle:pick', { ...data, paid: true }, (err, r) => {
      if (err) return ($('rMsg').textContent = 'No hubo respuesta, intenta de nuevo.');
      if (r.me) setMe(r.me);
      if (!r.ok) return ($('rMsg').textContent = r.error || 'No se pudo.');
      toast(`🎟 ¡Listo! Tu balota es la ${r.number}`);
    });
  }

  $('rPaid').addEventListener('change', (e) => ($('rNext').disabled = !e.target.checked));
  $('rNext').addEventListener('click', () => {
    if (!$('rPaid').checked) return;
    rPaidOk = true;
    renderRaffle();
  });
  $('rRandom').addEventListener('click', () => {
    if (confirm('¿Te asignamos una balota al azar?')) pickBall({ random: true });
  });
  $('rGrid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-n]');
    if (!b || b.disabled) return;
    if (confirm(`¿Te quedas con la balota ${b.dataset.n}?`)) pickBall({ number: Number(b.dataset.n) });
  });
  $('drawClose').addEventListener('click', () => RaffleDraw.dismiss());

  // ── Utilidades ──
  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
  }

  // Mantener la pantalla encendida mientras participan
  let wakeLock = null;
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch {}
  }
  document.addEventListener('click', () => { if (me) keepAwake(); }, { once: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && me) keepAwake(); });
})();
