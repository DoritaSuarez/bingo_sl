// Vista compartida de la previa (karaoke + cuenta regresiva) para celulares, pantalla y panel.
window.Intro = {
  /** Índice del verso que está sonando en el segundo t del video (-1 = aún no empieza). */
  index(lines, t) {
    let i = -1;
    for (let k = 0; k < lines.length; k++) {
      if (lines[k].t <= t) i = k;
      else break;
    }
    return i;
  },

  /** Dibuja: verso anterior (tenue), actual (grande) y los 2 siguientes. Solo redibuja si algo cambió. */
  renderLyrics(el, lines, t, msg) {
    const i = t == null ? -1 : this.index(lines, t);
    const key = `${t == null ? 'pre' : i}|${msg || ''}|${lines.length}|${lines[0]?.text || ''}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.innerHTML = '';
    if (msg) {
      const p = document.createElement('p');
      p.className = 'lyr-msg';
      p.textContent = msg;
      el.appendChild(p);
    }
    if (!lines.length) return;
    const from = Math.max(0, i - 1);
    const to = Math.min(lines.length, Math.max(i, 0) + 3);
    for (let k = from; k < to; k++) {
      const d = document.createElement('div');
      d.className = 'lyr ' + (k === i ? 'cur' : k < i ? 'past' : 'next');
      d.textContent = lines[k].text;
      el.appendChild(d);
    }
  },

  /**
   * Actualiza una vista de previa a partir del estado `intro` del servidor.
   * els = { sing, count, title, lyrics, num }. nowServer = hora del servidor en ms.
   */
  update(els, intro, nowServer) {
    const sing = intro.stage === 'sing';
    els.sing.classList.toggle('hidden', !sing);
    els.count.classList.toggle('hidden', sing);
    if (sing) {
      const title = intro.title ? `🎵 ${intro.title}` : '';
      if (els.title.textContent !== title) els.title.textContent = title;
      if (!intro.playingAt) {
        this.renderLyrics(els.lyrics, intro.lines.slice(0, 2), null, 'La canción empieza en un momento…');
      } else if (intro.ended || nowServer >= intro.endsAt) {
        this.renderLyrics(els.lyrics, [], null, '¡Bien cantado! 👏 El bingo empieza muy pronto');
      } else {
        const t = intro.start + (nowServer - intro.playingAt) / 1000;
        this.renderLyrics(els.lyrics, intro.lines, t, '');
      }
    } else {
      const left = Math.ceil((intro.endsAt - nowServer) / 1000);
      const txt = left > 0 ? String(left) : '¡A jugar!';
      if (els.num.textContent !== txt) {
        els.num.textContent = txt;
        els.num.classList.remove('pop');
        void els.num.offsetWidth; // reinicia la animación
        els.num.classList.add('pop');
      }
    }
  },
};
