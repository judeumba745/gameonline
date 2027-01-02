/* Billard : mêmes règles sur le serveur et dans le navigateur. Bille = [x, y, numéro] */
(function (X) {
  const R = 10, P = [[4,4],[356,4],[0,320],[360,320],[4,636],[356,636]];
  const COL = ['#fff','#ffd21a','#1e88e5','#e53935','#8e24aa','#fb8c00','#2e7d32','#8d1c1c','#111','#e8b800','#1565c0'];
  function neuf() {
    const b = [[180,480,0]];
    for (let l = 0, n = 1; l < 4; l++) for (let i = 0; i <= l; i++) b.push([180 + (i - l / 2) * 21, 200 - l * 18.5, n++]);
    return b;
  }
  function tirer(depart, a, f, film) {
    const t = depart.map(([x,y,n]) => ({ x, y, n, vx: 0, vy: 0 }));
    t[0].vx = Math.cos(a) * f; t[0].vy = Math.sin(a) * f;
    let empoche = 0, faute = false, bouge = true;
    for (let s = 0; bouge && s < 1500; s++) {
      for (let k = 0; k < 4; k++) {
        for (let i = t.length - 1; i >= 0; i--) {
          const b = t[i]; if (b.x < -50) continue;
          b.x += b.vx / 4; b.y += b.vy / 4;
          if (P.some(p => Math.hypot(b.x - p[0], b.y - p[1]) < 21)) {
            if (i) { t.splice(i, 1); empoche++; } else { faute = true; b.x = b.y = -99; b.vx = b.vy = 0; }
            continue;
          }
          if (b.x < R || b.x > 360 - R) { b.vx *= -.9; b.x = Math.max(R, Math.min(360 - R, b.x)); }
          if (b.y < R || b.y > 640 - R) { b.vy *= -.9; b.y = Math.max(R, Math.min(640 - R, b.y)); }
        }
        for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) {
          const p = t[i], q = t[j], dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
          if (d > 0 && d < 2 * R) {
            const nx = dx / d, ny = dy / d, e = (2 * R - d) / 2, v = (p.vx - q.vx) * nx + (p.vy - q.vy) * ny;
            p.x -= nx * e; p.y -= ny * e; q.x += nx * e; q.y += ny * e;
            if (v > 0) { p.vx -= v * nx; p.vy -= v * ny; q.vx += v * nx; q.vy += v * ny; }
          }
        }
      }
      bouge = false;
      for (const b of t) { b.vx *= .985; b.vy *= .985; if (Math.hypot(b.vx, b.vy) < .08) b.vx = b.vy = 0; else bouge = true; }
      if (film) film.push(t.map(b => [b.x, b.y, b.n]));
    }
    if (faute) { let y = 480; while (t.some((b, i) => i && Math.hypot(b.x - 180, b.y - y) < 22)) y += 22; t[0].x = 180; t[0].y = y; }
    return { balles: t.map(b => [b.x, b.y, b.n]), empoche, faute };
  }
  /* IA renforcée : elle essaie ses tirs avant de jouer. « bruit » = son imprécision */
  function ia(balles, bruit) {
    const q = balles[0]; let best = { note: -1e9, a: Math.random() * 7, f: 12 };
    for (const b of balles.slice(1)) for (const p of P) {
      const d = Math.hypot(p[0] - b[0], p[1] - b[1]), gx = b[0] - (p[0] - b[0]) / d * 2 * R, gy = b[1] - (p[1] - b[1]) / d * 2 * R;
      const e = Math.hypot(gx - q[0], gy - q[1]) || 1, cos = ((gx - q[0]) * (p[0] - b[0]) + (gy - q[1]) * (p[1] - b[1])) / (e * d);
      if (cos < .25) continue;
      const a = Math.atan2(gy - q[1], gx - q[0]);
      for (const f of [9, 13]) { const r = tirer(balles, a, f), note = r.empoche * 1000 - (r.faute ? 2000 : 0) + cos * 100 - d / 10; if (note > best.note) best = { note, a, f }; }
    }
    return { a: best.a + (Math.random() - .5) * bruit, f: best.f };
  }
  /* Dessin, animation et visée dans un <canvas width=360 height=640> */
  function monter(c, balles, actif, envoyer, coups) {
    const L = window.innerWidth > window.innerHeight; c.width = L ? 640 : 360; c.height = L ? 360 : 640;
    const g = c.getContext('2d'); if (L) g.setTransform(0, -1, 1, 0, 0, 360); let d0 = null, vise = null, anime = false;
    c.style.cssText = 'display:block;margin:6px auto;touch-action:none;border:10px solid #6b3f1d;border-radius:14px;background:#0b6b3a;' + (L ? 'width:min(calc(100vw - 24px),calc((100vh - 170px)*1.7778))' : 'width:min(calc(100vw - 24px),calc((100vh - 270px)*.5625))');
    const rond = (x, y, r, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    function dessin(t) {
      g.clearRect(0, 0, 360, 640); P.forEach(p => rond(p[0], p[1], 19, '#000'));
      t.forEach(([x, y, n]) => { rond(x, y, R, COL[n]); if (n) { rond(x, y, 5, '#fff'); g.fillStyle = '#000'; g.font = 'bold 7px sans-serif'; g.textAlign = 'center'; g.save(); g.translate(x, y); if (L) g.rotate(Math.PI / 2); g.fillText(n, 0, 2.5); g.restore(); } });
      if (vise) { g.strokeStyle = '#fff'; g.setLineDash([6,6]); g.beginPath(); g.moveTo(t[0][0], t[0][1]); g.lineTo(t[0][0] + Math.cos(vise.a) * vise.f * 12, t[0][1] + Math.sin(vise.a) * vise.f * 12); g.stroke(); g.setLineDash([]); }
    }
    async function rejouer() {
      anime = true;
      for (const s of coups || []) {
        const film = []; tirer(s.avant, s.a, s.f, film);
        for (let i = 0; i < film.length && c.isConnected; i += 2) { dessin(film[i]); await new Promise(requestAnimationFrame); }
      }
      anime = false; dessin(balles);
    }
    c.onpointerdown = e => { if (actif && !anime) { d0 = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId); } };
    c.onpointermove = e => { if (!d0) return; const x = d0[0] - e.clientX, y = d0[1] - e.clientY, f = Math.min(16, Math.hypot(x, y) / 10); vise = f > 1 ? { a: L ? Math.atan2(x, -y) : Math.atan2(y, x), f } : null; dessin(balles); };
    c.onpointerup = () => { if (vise) { actif = false; envoyer(vise.a, vise.f); } d0 = vise = null; };
    c.onpointercancel = () => { d0 = vise = null; dessin(balles); };
    dessin(balles); rejouer();
    /* le téléphone a tourné : on redessine la table dans le bon sens */
    window.addEventListener('resize', function tourne() {
      if (c.isConnected && (window.innerWidth > window.innerHeight) === L) return;
      window.removeEventListener('resize', tourne);
      if (c.isConnected) monter(c, balles, actif, envoyer, []);
    });
  }
  X.neuf = neuf; X.tirer = tirer; X.ia = ia; X.monter = monter;
})(typeof module === 'object' ? module.exports : (window.GOBillard = {}));
