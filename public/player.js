(() => {
  const $ = (id) => document.getElementById(id);
  // El bingo sale del link: /b/<slug>
  const SLUG = decodeURIComponent(location.pathname.split('/')[2] || '');
  const TOKEN_KEY = 'bingoMusicalToken:' + SLUG;
  const store = {
    get() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
    set(v) { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch {} },
  };

  let token = store.get();
  let me = null;
  let game = null;
  let offset = 0; // reloj del servidor - reloj local
  let cardSig = '';
  const now = () => Date.now() + offset;

  const socket = io('/b/' + SLUG);
  // Si el bingo no existe (o lo borraron) se vuelve a la lista de bingos
  socket.on('connect_error', (err) => { if (err.message === 'Invalid namespace') location.href = '/'; });
  socket.on('room:deleted', () => { alert('Este bingo terminó.'); location.href = '/'; });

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
    if (g.current && prevN !== undefined && g.current.n !== prevN) {
      try { navigator.vibrate?.(120); } catch {}
    }
    show();
  });
  socket.on('me', (m) => setMe(m));
  socket.on('marks', (marks) => { if (me) { me.marks = marks; renderCard(); } });
  socket.on('winner', (w) => toast(`🎉 ${w.name} cantó ${w.pattern}`));
  socket.on('kicked', () => { token = null; store.set(null); me = null; show(); });

  function setMe(m) {
    me = m;
    token = m.token;
    store.set(token);
    show();
  }

  // ── Vistas ──
  function view(name) {
    for (const v of ['loading', 'join', 'wait', 'intro', 'game']) $('v-' + v).classList.toggle('hidden', v !== name);
  }
  function show() {
    if (!game) return view('loading');
    renderRaffle();
    document.querySelectorAll('[data-ev="header"]').forEach((el) => (el.textContent = game.gameHeader || ''));
    document.querySelectorAll('[data-ev="brand"]').forEach((el) => (el.textContent = game.brand || ''));
    document.querySelectorAll('[data-ev="title"]').forEach((el) => (el.textContent = game.eventTitle || ''));
    document.querySelectorAll('[data-ev="welcome"]').forEach((el) => (el.textContent = game.welcome || ''));
    document.title = game.eventTitle ? `${game.eventTitle} · Bingo Musical` : 'Bingo Musical';
    if (!me) return view('join');
    if (game.intro && game.phase !== 'playing') return view('intro');
    if (game.phase !== 'playing' || !me.card) {
      $('waitName').textContent = me.name;
      return view('wait');
    }
    view('game');
    $('meName').textContent = me.name;
    renderCard();
    renderStatus();
  }

  // ── Unirse ──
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

  // ── Cartón ──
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

  // ── Estado de la canción ──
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

  const introEls = { sing: $('introSing'), count: $('introCount'), title: $('introTitle'), lyrics: $('introLyrics'), num: $('introNum') };

  const drawEls = { box: $('drawOverlay'), label: $('drawLabel'), num: $('drawNum'), who: $('drawWho') };

  function tick() {
    requestAnimationFrame(tick);
    if (game?.raffle) RaffleDraw.update(drawEls, game.raffle, now(), me?.raffleNumber ?? null);
    if (game?.intro && game.phase !== 'playing' && me) return Intro.update(introEls, game.intro, now());
    if (!game || game.phase !== 'playing') return;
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
  let rPaidOk = false;   // ya marcó "YA PAGUÉ MI CUOTA" y presionó Seguir
  let rPanelOpen = false;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Tarjeta de la rifa dentro de cada vista (entrada, espera y juego). */
  function raffleCardHtml(r, mine, compact) {
    const prize = r.prize ? `<div class="rc-prize">Premio: <b>${esc(r.prize)}</b></div>` : '';
    if (compact) {
      if (mine !== null) return `<span>🎟 Tu balota de la rifa: <b class="rc-num">${mine}</b></span>`;
      return `<span>🎟 ¡Hay rifa!</span><button class="primary small" data-open-raffle>Participar</button>`;
    }
    if (mine !== null)
      return `<div class="rc-title">🎟 Tu balota de la rifa</div><div class="ball rc-ball">${mine}</div>${prize}<div class="hint">¡Mucha suerte! Se rifa cuando el animador lo diga.</div>`;
    if (!me)
      return `<div class="rc-title">🎟 ¡Hay rifa!</div>${prize}<div class="hint">Escribe tu nombre y entra para escoger tu balota.</div>`;
    return `<div class="rc-title">🎟 ¡Hay rifa!</div>${prize}<button class="primary bigbtn" data-open-raffle>Participar en la rifa</button>`;
  }

  function renderRaffle() {
    const r = game?.raffle;
    const mine = me?.raffleNumber ?? null;
    const showCard = !!r && (r.open || mine !== null);
    document.querySelectorAll('[data-raffle]').forEach((el) => {
      el.classList.toggle('hidden', !showCard);
      if (!showCard) return;
      const html = raffleCardHtml(r, mine, el.classList.contains('compact'));
      if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
    });
    if (!rPanelOpen || !r) return;

    $('rafflePrize').textContent = r.prize ? `Premio: ${r.prize}` : '';
    $('rafflePrize').classList.toggle('hidden', !r.prize);
    const step = mine !== null ? 'Mine' : !r.open ? 'Closed' : !rPaidOk ? 'Pay' : 'Pick';
    for (const s of ['Mine', 'Closed', 'Pay', 'Pick']) $('rStep' + s).classList.toggle('hidden', s !== step);
    if (step === 'Mine') $('rMyNum').textContent = mine;
    if (step === 'Pick') renderGrid(r);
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

  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-open-raffle]')) return;
    rPanelOpen = true;
    $('rMsg').textContent = '';
    $('rafflePanel').classList.remove('hidden');
    renderRaffle();
  });
  $('raffleClose').addEventListener('click', () => {
    rPanelOpen = false;
    $('rafflePanel').classList.add('hidden');
  });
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

  // Mantener la pantalla encendida mientras juegan
  let wakeLock = null;
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && me) keepAwake(); });
})();
