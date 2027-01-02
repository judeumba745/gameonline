/* GameOnline - suivi des retraits : la demande tourne tant que l'admin n'a pas cliqué « Payer » */
(function () {
  var CLE = 'go_retraits_attente', boite = null, payes = [], occupe = false;
  function jeton() {
    var t = localStorage.getItem('gameonline_token'); if (t) return t;
    try { var p = JSON.parse(sessionStorage.getItem('parisPlayer') || 'null'); if (p && p.id) return p.id; } catch (e) {}
    return null;
  }
  function fmt(n) { return Number(n || 0).toLocaleString('fr-FR') + ' pts'; }
  function dessiner(attente) {
    if (!boite) {
      var s = document.createElement('style');
      s.textContent = '#goRetraits{position:fixed;top:8px;left:50%;transform:translateX(-50%);width:min(92%,380px);z-index:29000;pointer-events:none}'
        + '#goRetraits div{display:flex;align-items:center;gap:10px;background:#0b1a11;border:1px solid #ffd21a;color:#fff;border-radius:12px;padding:10px 14px;margin-bottom:6px;font:bold 13px sans-serif}'
        + '#goRetraits .ok{border-color:#2dff7a;color:#2dff7a}'
        + '#goRetraits i{width:18px;height:18px;flex-shrink:0;border:3px solid #444;border-top-color:#ffd21a;border-radius:50%;animation:goTourne .8s linear infinite}'
        + '@keyframes goTourne{to{transform:rotate(360deg)}}';
      document.head.appendChild(s);
      boite = document.createElement('div'); boite.id = 'goRetraits'; document.body.appendChild(boite);
    }
    boite.innerHTML = attente.map(function (w) { return '<div><i></i>Retrait de ' + fmt(w.points) + ' en cours…</div>'; }).join('')
      + payes.map(function (w) { return '<div class="ok">✅ Retrait de ' + fmt(w.points) + ' payé</div>'; }).join('');
  }
  async function suivre() {
    var tk = jeton(); if (!tk || occupe) return;
    occupe = true;
    try {
      var r = await fetch('/api/player/withdraw/status?token=' + encodeURIComponent(tk), { cache: 'no-store' });
      var d = await r.json();
      if (d && d.success && !d.offline) {
        var avant = []; try { avant = JSON.parse(localStorage.getItem(CLE) || '[]'); } catch (e) {}
        var attente = d.withdrawals.filter(function (w) { return w.status === 'pending'; });
        d.withdrawals.forEach(function (w) {
          if (w.status !== 'paid' || avant.indexOf(w.id) < 0) return;
          payes.push(w);
          setTimeout(function () { payes.splice(payes.indexOf(w), 1); suivre(); }, 8000);
          if (typeof window.chargerPoints === 'function') window.chargerPoints();
        });
        localStorage.setItem(CLE, JSON.stringify(attente.map(function (w) { return w.id; })));
        dessiner(attente);
      }
    } catch (e) { /* réseau : on garde l'affichage */ }
    occupe = false;
  }
  function demarrer() { suivre(); setInterval(suivre, 5000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer); else demarrer();
})();
