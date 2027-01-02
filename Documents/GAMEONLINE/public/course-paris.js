/* Moteur commun des courses à pari (chevaux + voitures).
   - La mise se fait DANS la page de course (plus dans Paris.html).
   - Le serveur tire le gagnant au moment de la mise ; ici on ne fait que le MONTRER.
   - L'ordre d'arrivée affiché = l'ordre dans lequel les véhicules franchissent réellement la ligne. */
(function () {
  var $ = function (id) { return document.getElementById(id); };

  window.lancerCoursePari = function (cfg) {
    var token = localStorage.getItem('gameonline_token');
    var piste = $(cfg.pisteId);
    var choix = null, solde = 0, enCours = false;
    var NB = 4;

    if (!token) { alert('Session invalide. Reconnecte-toi.'); location.href = '/Paris.html'; return; }

    /* ---------- solde ---------- */
    function majSolde() { $('solde').textContent = Number(solde).toLocaleString('fr-FR') + ' pts'; }
    fetch('/api/player/balance?token=' + encodeURIComponent(token), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var v = d && (d.points != null ? d.points : d.balance != null ? d.balance : d.solde != null ? d.solde : d.data && d.data.points != null ? d.data.points : d.player && d.player.points);
        solde = Number(v) || 0; majSolde(); verifier();
      }).catch(function () { majSolde(); });

    /* ---------- panneau de mise ---------- */
    var zoneChoix = $('pariChoix'), inputMise = $('pariMise'), btn = $('pariBtn'), erreur = $('pariErreur');
    for (var i = 1; i <= NB; i++) {
      (function (n) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'pari-opt'; b.dataset.id = cfg.prefixe + n;
        b.innerHTML = '<span>' + cfg.icone + '</span><b>' + cfg.nom + ' ' + n + '</b>';
        b.onclick = function () {
          zoneChoix.querySelectorAll('.pari-opt').forEach(function (x) { x.classList.remove('sel'); });
          b.classList.add('sel'); choix = b.dataset.id; verifier();
        };
        zoneChoix.appendChild(b);
      })(i);
    }
    document.querySelectorAll('[data-m]').forEach(function (q) {
      q.onclick = function () { inputMise.value = q.dataset.m === 'max' ? Math.floor(solde) : q.dataset.m; verifier(); };
    });
    function verifier() {
      var m = Math.floor(Number(inputMise.value));
      var ok = !!choix && m > 0 && m <= solde;
      btn.disabled = !ok || enCours;
      erreur.textContent = m > solde ? 'Solde insuffisant.' : '';
    }
    inputMise.addEventListener('input', verifier);
    inputMise.value = 50; verifier();

    btn.onclick = async function () {
      if (enCours) return;
      var mise = Math.floor(Number(inputMise.value));
      if (!choix || !(mise > 0)) return;
      enCours = true; btn.disabled = true; erreur.textContent = '';
      try {
        var r = await fetch('/api/paris/mise', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token, jeu: cfg.jeu, mise: mise, choix: choix }) });
        var d = await r.json();
        if (!d.success) { erreur.textContent = '❌ ' + (d.error || 'Mise refusée.'); enCours = false; verifier(); return; }
        solde = d.wallet.points; majSolde();
        demarrer(d.betId, d.gagnant, mise);
      } catch (e) { erreur.textContent = '❌ Erreur de connexion au serveur.'; enCours = false; verifier(); }
    };

    /* ---------- départ ---------- */
    function demarrer(betId, gagnantServeur, mise) {
      $('pariPanel').style.display = 'none';
      $(cfg.idMon).textContent = choix.replace(cfg.prefixe, cfg.nom + ' ');
      $('mise').textContent = mise.toLocaleString('fr-FR') + ' pts';
      document.querySelector('.mine').style.display = 'grid';
      var cpt = $('compteur'); cpt.style.display = 'flex'; cpt.textContent = '3';
      var el = $(choix); if (el) el.classList.add('joueur');
      var n = 3;
      var t = setInterval(function () {
        n--;
        if (n > 0) { cpt.textContent = n; return; }
        clearInterval(t); cpt.textContent = 'GO!';
        if (window.Sons) Sons.jouer(cfg.son);
        piste.classList.add('course-active');
        setTimeout(function () { courir(betId, gagnantServeur, mise); }, 250);
      }, 1000);
    }

    /* ---------- la course ----------
       Chaque véhicule a un temps d'arrivée prévu. Le gagnant du serveur a le plus petit,
       les autres arrivent après lui, chacun à son tour. Pendant la course les positions
       varient (dépassements possibles) mais la ligne est franchie dans l'ordre prévu :
       ce que le joueur voit est donc exactement le classement affiché. */
    function courir(betId, gagnantServeur, mise) {
      var ids = []; for (var i = 1; i <= NB; i++) ids.push(cfg.prefixe + i);
      if (ids.indexOf(gagnantServeur) < 0) gagnantServeur = ids[Math.floor(Math.random() * NB)];
      var autres = ids.filter(function (x) { return x !== gagnantServeur; });
      for (var k = autres.length - 1; k > 0; k--) { var j = Math.floor(Math.random() * (k + 1)); var tmp = autres[k]; autres[k] = autres[j]; autres[j] = tmp; }
      var ordre = [gagnantServeur].concat(autres);

      var T0 = 6200 + Math.random() * 1200, tps = [T0], ecart = 0;
      for (var q = 1; q < NB; q++) { ecart += 450 + Math.random() * 450; tps.push(T0 + ecart); }

      var coureurs = ordre.map(function (id, rang) {
        return { id: id, el: $(id), T: tps[rang], rang: rang,
          a1: 0.05 + Math.random() * 0.13, k1: 1 + Math.floor(Math.random() * 2), p1: Math.random() * 6.28,
          a2: 0.03 + Math.random() * 0.06, k2: 2 + Math.floor(Math.random() * 2), p2: Math.random() * 6.28 };
      });
      var distance = piste.clientWidth - 105;
      var debut = performance.now(), fini = false;

      function f(c, u) {                       /* 0 -> 1, strictement < 1 tant que u < 1 */
        if (u >= 1) return 1;
        var w = u * (1 - u);
        var v = u + c.a1 * Math.sin(6.2832 * c.k1 * u + c.p1) * w * 0.9 + c.a2 * Math.sin(6.2832 * c.k2 * u + c.p2) * w * 0.9;
        return Math.max(0, Math.min(0.9995, v));
      }
      function image(now) {
        var t = now - debut, tout = true;
        coureurs.forEach(function (c) {
          var u = t / c.T;
          if (u < 1) tout = false;
          c.el.style.left = (distance * f(c, u)) + 'px';
        });
        if (tout && !fini) { fini = true; piste.classList.remove('course-active'); piste.classList.add('course-finished'); resultat(ordre, betId, mise); return; }
        requestAnimationFrame(image);
      }
      requestAnimationFrame(image);
    }

    /* ---------- résultat ---------- */
    async function resultat(classement, betId) {
      var liste = $('classement'), msg = $('messageResultat');
      liste.innerHTML = '';
      var sym = ['🥇', '🥈', '🥉', '4️⃣'];
      classement.forEach(function (id, i) {
        var d = document.createElement('div'); d.className = 'place' + (i === 0 ? ' premier' : '');
        d.textContent = sym[i] + ' ' + (i + 1) + ' — ' + id.replace(cfg.prefixe, cfg.nom + ' ');
        liste.appendChild(d);
      });
      var premier = classement[0], gagne = premier === choix;
      var rang = classement.indexOf(choix) + 1;
      try {
        var r = await fetch('/api/paris/resoudre', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token, betId: betId, gagne: gagne }) });
        var d = await r.json();
        if (d.success) {
          solde = d.wallet.points;
          if (gagne) { msg.textContent = '🎉 ' + cfg.votre + ' est arrivé' + cfg.e + ' 1' + cfg.er + ' ! Gain : ' + Number(d.gain).toLocaleString('fr-FR') + ' pts.'; afficherPopupGain(d.gain); }
          else { msg.textContent = cfg.votre + ' est arrivé' + cfg.e + ' ' + rang + 'e. Le gagnant est ' + premier.replace(cfg.prefixe, cfg.nom + ' ') + '.'; if (window.Sons) Sons.jouer('defaite'); }
        } else msg.textContent = 'Erreur lors du règlement : ' + (d.error || '');
      } catch (e) { msg.textContent = 'Erreur de connexion lors du règlement du pari.'; }
      majSolde();
      /* rejouer sans repasser par Paris.html */
      var rej = $('rejouer'); if (rej) rej.style.display = 'block';
      $('resultat').style.display = 'block';
    }
  };
})();
