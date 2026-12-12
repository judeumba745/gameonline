/* GameOnline - bouton Retour des pages de jeu
   - jeux contre l'IA (dames, morpion, puissance 4, échecs)  -> /tableau.html
   - page des paris (Paris.html)                              -> /tableau.html
   - jeux de paris (dames/morpion/puissance 4/échecs PARIS, chevaux, course) -> /Paris.html
   Aviator et loterie ont déjà leur propre bouton Retour. */
(function () {
  'use strict';
  var page = location.pathname.toLowerCase().replace(/^\/+/, '');
  var q = new URLSearchParams(location.search);
  var VERS_TABLEAU = ['jeu.html', 'jeu2.html', 'morpion.html', 'puissance4.html', 'echecs.html', 'paris.html'];
  var VERS_PARIS = ['jeu3.html', 'morpion2.html', 'puissance42.html', 'echecs2.html', 'chevaux.html', 'course.html'];
  var cible = null, prudent = false;
  if (VERS_TABLEAU.indexOf(page) > -1) cible = '/tableau.html';
  else if (VERS_PARIS.indexOf(page) > -1) { cible = '/Paris.html'; prudent = true; }
  if (!cible) return;
  /* match de tournoi en ligne : pas de bouton (on ne quitte pas un match officiel par erreur) */
  if (page === 'jeu.html' && (q.get('matchId') || q.get('code'))) return;

  function monter() {
    if (document.getElementById('goRetour') || document.querySelector('a.back')) return;
    var b = document.createElement('button');
    b.id = 'goRetour'; b.type = 'button'; b.textContent = '\u2190 Retour';
    b.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9999;color:#fff;background:#0c2a16;border:1.5px solid #19e060;' +
      'padding:11px 17px;border-radius:14px;font:700 15px sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45)';
    var attente = null;
    b.addEventListener('click', function () {
      /* partie de pari en cours : il faut toucher deux fois pour quitter (évite de perdre une mise par erreur) */
      var fini = document.getElementById('gameOver');
      var termine = fini && getComputedStyle(fini).display !== 'none';
      if (prudent && !termine && !attente) {
        b.textContent = '\u26A0 Quitter ? Touche encore';
        b.style.borderColor = '#ffd21a';
        attente = setTimeout(function () { attente = null; b.textContent = '\u2190 Retour'; b.style.borderColor = '#19e060'; }, 3500);
        return;
      }
      location.href = cible;
    });
    document.body.appendChild(b);
  }
  if (document.body) monter(); else document.addEventListener('DOMContentLoaded', monter);
})();
