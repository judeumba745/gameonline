/* GameOnline - affiche de lancement
   L'admin envoie une affiche depuis le dashboard : à l'ouverture du site (ou de l'application) le joueur la voit en premier.
   La croix la ferme ; elle ne revient pas tant que la même affiche est active (jusqu'à la prochaine ouverture de l'application). */
(function () {
  'use strict';
  if (window.__goAffiche) return; window.__goAffiche = 1;
  var chemin = location.pathname.toLowerCase();
  var PAGES = ['/', '/index.html', '/login.html', '/inscription.html', '/tableau.html', '/paris.html', '/tournoi.html'];
  if (PAGES.indexOf(chemin) < 0) return;
  var CLE = 'go_affiche_vue';

  function afficher(a) {
    var doc = document;
    if (doc.getElementById('goAfficheBox')) return;
    var img = new Image();
    img.onload = function () {
      if (doc.getElementById('goAfficheBox')) return;
      var o = doc.createElement('div');
      o.id = 'goAfficheBox';
      o.setAttribute('role', 'dialog');
      o.style.cssText = 'position:fixed;inset:0;z-index:2147483500;display:flex;align-items:center;justify-content:center;' +
        'padding:calc(16px + env(safe-area-inset-top)) 16px calc(16px + env(safe-area-inset-bottom));box-sizing:border-box;' +
        'background:rgba(0,0,0,.88);opacity:0;transition:opacity .25s ease';
      var cadre = doc.createElement('div');
      cadre.style.cssText = 'position:relative;max-width:min(100%,520px);max-height:100%;display:flex;border-radius:20px;' +
        'border:2px solid #19e060;box-shadow:0 0 34px rgba(0,255,102,.45);background:#031208;transform:scale(.94);transition:transform .25s ease';
      img.alt = 'Affiche GameOnline';
      img.style.cssText = 'display:block;max-width:100%;max-height:calc(100vh - 80px);max-height:calc(100dvh - 80px);object-fit:contain;border-radius:18px;-webkit-user-drag:none';
      var x = doc.createElement('button');
      x.type = 'button'; x.setAttribute('aria-label', 'Fermer'); x.textContent = '✕';
      x.style.cssText = 'position:absolute;top:-14px;right:-10px;width:40px;height:40px;border-radius:50%;border:2px solid #fff;' +
        'background:linear-gradient(180deg,#ff5a5a,#c21d1d);color:#fff;font:900 20px/1 sans-serif;cursor:pointer;' +
        'box-shadow:0 0 14px rgba(255,60,60,.7);display:flex;align-items:center;justify-content:center;padding:0';
      function fermer() {
        try { sessionStorage.setItem(CLE, String(a.id)); } catch (e) {}
        o.style.opacity = '0';
        setTimeout(function () { if (o.parentNode) o.parentNode.removeChild(o); }, 260);
      }
      x.addEventListener('click', function (e) { e.stopPropagation(); fermer(); });
      o.addEventListener('click', function (e) { if (e.target === o) fermer(); });
      cadre.appendChild(img); cadre.appendChild(x); o.appendChild(cadre);
      doc.body.appendChild(o);
      requestAnimationFrame(function () { o.style.opacity = '1'; cadre.style.transform = 'scale(1)'; });
    };
    img.src = a.image;
  }

  function charger() {
    fetch('/api/affiche', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      var a = d && d.affiche; if (!a || !a.image) return;
      var vu = null; try { vu = sessionStorage.getItem(CLE); } catch (e) {}
      if (vu === String(a.id)) return;
      afficher(a);
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', charger); else charger();
})();
