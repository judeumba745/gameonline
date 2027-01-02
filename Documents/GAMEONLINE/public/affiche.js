/* GameOnline - affiche de lancement
   L'admin envoie une affiche depuis le dashboard : à l'ouverture du site (ou de l'application) le joueur la voit en premier.
   La croix la ferme ; elle ne revient pas tant que la même affiche est active (jusqu'à la prochaine ouverture de l'application). */
(function () {
  'use strict';
  if (window.__goAffiche) return; window.__goAffiche = 1;
  var chemin = location.pathname.toLowerCase();
  var PAGES = ['/tableau.html'];
  if (PAGES.indexOf(chemin) < 0) return;
  var CLE = 'go_affiche_vue', CLE_VUES = 'go_affiches_vues', DELAI = 120000;
  var ids = [], minuteur = null, marque = null;

  /* une fois par connexion : une nouvelle connexion réaffiche l'affiche */
  function session() { try { return localStorage.getItem('gameonline_token') || '1'; } catch (e) { return '1'; } }
  function vues() { try { return JSON.parse(localStorage.getItem(CLE_VUES)) || []; } catch (e) { return []; } }
  /* prochaine affiche pas encore regardée ; quand toutes l'ont été, on recommence */
  function prochaine(sauf) {
    var v = vues(), reste = ids.filter(function (i) { return v.indexOf(i) < 0; });
    if (!reste.length) {
      try { localStorage.removeItem(CLE_VUES); } catch (e) {}
      reste = ids.filter(function (i) { return i !== sauf; });
      if (!reste.length) reste = ids;
    }
    return reste[0];
  }
  function noter(id) {
    var v = vues(); if (v.indexOf(id) < 0) v.push(id);
    try { localStorage.setItem(CLE_VUES, JSON.stringify(v)); sessionStorage.setItem(CLE, session()); } catch (e) {}
  }
  function image(id) {
    return fetch('/api/affiche/' + id, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { return d.image; });
  }

  function ouvrir(id, src) {
    var doc = document, o = doc.createElement('div');
    o.id = 'goAfficheBox'; o.setAttribute('role', 'dialog');
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483500;display:flex;align-items:center;justify-content:center;padding:24px 16px;box-sizing:border-box;background:rgba(0,0,0,.88)';
    var cadre = doc.createElement('div'); cadre.style.cssText = 'position:relative;max-width:min(100%,520px);max-height:100%;display:flex';
    var img = doc.createElement('img'); img.alt = 'Affiche GameOnline'; img.src = src;
    img.style.cssText = 'display:block;max-width:100%;max-height:calc(100vh - 80px);max-height:calc(100dvh - 80px);object-fit:contain;border-radius:14px';
    var x = doc.createElement('button'); x.type = 'button'; x.setAttribute('aria-label', 'Fermer'); x.textContent = '✕';
    x.style.cssText = 'position:absolute;top:-16px;right:-8px;width:40px;height:40px;border-radius:50%;border:0;background:#fff;color:#111;font:900 20px/1 sans-serif;cursor:pointer;padding:0';
    var courant = id;
    function suivre() {
      clearTimeout(marque); clearTimeout(minuteur);
      /* comptée comme regardée après 2 secondes à l'écran */
      marque = setTimeout(function () { noter(courant); }, 2000);
      /* sans clic sur la croix : affiche suivante au bout de 2 minutes */
      if (ids.length > 1) minuteur = setTimeout(function () {
        var n = prochaine(courant);
        image(n).then(function (s) { if (o.parentNode && s) { courant = n; img.src = s; suivre(); } }).catch(suivre);
      }, DELAI);
    }
    function fermer() { clearTimeout(marque); clearTimeout(minuteur); noter(courant); o.remove(); }
    x.addEventListener('click', fermer);
    cadre.appendChild(img); cadre.appendChild(x); o.appendChild(cadre); doc.body.appendChild(o);
    suivre();
  }

  function charger() {
    try { if (sessionStorage.getItem(CLE) === session()) return; } catch (e) {}
    fetch('/api/affiche', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      ids = (d && d.ids) || []; if (!ids.length) return;
      var id = prochaine();
      return image(id).then(function (src) { if (src && !document.getElementById('goAfficheBox')) ouvrir(id, src); });
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', charger); else charger();
})();
