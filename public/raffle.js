// Animación del sorteo de la rifa (celulares y pantalla grande).
window.RaffleDraw = {
  key: null,
  dismissed: null,
  lastSpin: 0,
  vibrated: null,

  /** els = { box, label, num, who }. myNumber = balota del jugador (null en la pantalla). */
  update(els, r, nowServer, myNumber) {
    let key = null;
    if (r?.drawing) key = 'd' + r.drawing.endsAt;
    else if (r?.last && nowServer - r.last.at < 25000) key = 'l' + r.last.at;
    this.key = key;
    const show = !!key && key !== this.dismissed;
    els.box.classList.toggle('hidden', !show);
    if (!show) return;

    if (r.drawing) {
      // Números girando
      if (nowServer - this.lastSpin > 90) {
        this.lastSpin = nowServer;
        const pool = r.drawing.pool;
        els.num.textContent = pool[Math.floor(Math.random() * pool.length)];
      }
      const label = '🎟 Rifando' + (r.prize ? ': ' + r.prize : '') + '…';
      if (els.label.textContent !== label) els.label.textContent = label;
      els.who.textContent = myNumber != null ? `Tu balota: ${myNumber}` : '';
      els.box.classList.remove('win');
    } else {
      const mine = myNumber != null && myNumber === r.last.number;
      els.num.textContent = r.last.number;
      els.label.textContent = '¡Balota ganadora!';
      els.who.textContent = mine
        ? '🎉 ¡GANASTE! Acércate a reclamar tu premio'
        : `Ganó ${r.last.name}` + (r.last.prize ? ` · ${r.last.prize}` : '');
      els.box.classList.toggle('win', mine);
      if (mine && this.vibrated !== key) {
        this.vibrated = key;
        try { navigator.vibrate?.([300, 100, 300, 100, 600]); } catch {}
      }
    }
  },

  dismiss() { this.dismissed = this.key; },
};
