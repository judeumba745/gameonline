/* Terrain de tournoi (Dames, Morpion, Échecs, Puissance 4) au style GameOnline.
   Le navigateur ne fait qu'afficher et envoyer le coup voulu : le serveur contrôle le tour, la légalité de chaque coup,
   le gagnant (définitif, personne ne peut le modifier) et la programmation du match suivant. */
(function () {
  var GAME = window.TJ_GAME || 'dame';
  var NOMS = { dame: 'Dames', morpion: 'Morpion', echecs: 'Échecs', puissance4: 'Puissance 4', billard: 'Billard' };
  var COUL = { dame: ['red', 'blue'], morpion: ['X', 'O'], echecs: ['white', 'black'], puissance4: ['red', 'yellow'], billard: ['a', 'b'] };
  var POINT = { red: '#e32636', blue: '#1f6be0', yellow: '#ffd21a', white: '#f4f4f4', black: '#161616', X: '#ff4d6d', O: '#ffd21a' };
  var q = new URLSearchParams(location.search), matchId = q.get('matchId');
  var token = q.get('token') || (function () { try { return localStorage.getItem('gameonline_token'); } catch (e) { return null; } })();
  var socket, match, state, side = 1, locked = true, sel = null, attente = false, last = [], fini = false, attenteT;
  var h = function (t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };

  var css = document.createElement('style');
  css.textContent = '' +
  'html,body{margin:0;min-height:100%}' +
  'body{background:radial-gradient(130% 55% at 50% 0%,#0a3a1c 0%,#041a0c 40%,#010503 100%) fixed;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;padding:0 10px 30px}' +
  '#tj{max-width:520px;margin:auto}' +
  '.tj-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 2px 8px}' +
  '.tj-logo{display:flex;align-items:center;gap:10px}' +
  '.tj-k{width:42px;height:42px;border-radius:12px;background:linear-gradient(180deg,#ffe14d,#ffb800);color:#111;font-weight:900;font-size:26px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 14px rgba(255,200,0,.6)}' +
  '.tj-brand{font-weight:900;font-size:18px;letter-spacing:.5px}.tj-brand b{color:#2dff7a}' +
  '.tj-sub{font-size:12px;color:#e8ffe8;font-style:italic;border-bottom:2px solid #00ff66;display:inline-block;padding-bottom:1px}' +
  '.tj-back{background:transparent;border:1.5px solid #13803a;color:#e8ffe8;border-radius:14px;padding:9px 13px;font-weight:700;font-size:13px;text-decoration:none}' +
  '.tj-badge{display:inline-block;margin:4px 0 10px;padding:7px 16px;border-radius:20px;background:linear-gradient(180deg,#ffe14d,#ffb800);color:#111;font-weight:900;font-size:14px;box-shadow:0 0 14px rgba(255,200,0,.5)}' +
  '.tj-vs{display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:6px}' +
  '.tj-pl{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:16px;background:linear-gradient(135deg,rgba(16,52,28,.96),rgba(3,10,6,.98) 60%);border:1.5px solid #13803a;position:relative}' +
  '.tj-pl.actif{border-color:#2dff7a;box-shadow:0 0 16px rgba(0,255,102,.5)}' +
  '.tj-av{width:46px;height:46px;border-radius:50%;background:#0e2a18;border:2px solid #19e060;display:flex;align-items:center;justify-content:center;font-weight:900;color:#2dff7a;font-size:16px}' +
  '.tj-nom{font-weight:800;font-size:13px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.tj-moi{font-size:10px;font-weight:900;background:#2dff7a;color:#04120a;border-radius:8px;padding:1px 7px}' +
  '.tj-pt{width:12px;height:12px;border-radius:50%;border:1.5px solid #fff;display:inline-block}' +
  '.tj-x{font-weight:900;color:#ffd21a;font-size:18px}' +
  '.tj-meta{text-align:center;color:#aeb8c7;font-size:12.5px;margin:2px 0 4px;min-height:16px}' +
  '.tj-foot{text-align:center;color:#7fa58c;font-size:11.5px;margin-top:10px}' +
  '#tjToast{position:fixed;left:12px;right:12px;bottom:18px;z-index:50;background:#2a0d0d;border:1.5px solid #ff6a6a;color:#ffd0d0;border-radius:14px;padding:11px 14px;text-align:center;font-weight:700;font-size:14px;display:none}' +
  '#tjOver{position:fixed;inset:0;z-index:40;background:rgba(1,8,4,.93);display:none;align-items:center;justify-content:center;padding:18px;overflow:auto}' +
  '.tj-card{width:min(100%,390px);text-align:center;padding:26px 20px;border-radius:24px;background:linear-gradient(135deg,rgba(16,52,28,.98),rgba(3,10,6,.99) 60%);border:2px solid #13803a;box-shadow:0 0 30px rgba(0,255,102,.3)}' +
  '.tj-card.gold{border-color:#ffd21a;box-shadow:0 0 36px rgba(255,210,26,.55)}' +
  '.tj-big{font-size:64px;line-height:1.1}.tj-tit{font-size:26px;font-weight:900;margin:6px 0 4px}.tj-card.gold .tj-tit{color:#ffd21a}' +
  '.tj-txt{color:#d9e0e9;font-size:14.5px;line-height:1.5;margin:8px 0}' +
  '.tj-sceau{display:inline-block;margin:6px 0;padding:6px 12px;border-radius:12px;background:#0b1a11;border:1px solid #1c7a3a;color:#9fe7b6;font-size:12.5px;font-weight:700}' +
  '.tj-wait{margin-top:10px;padding:11px;border-radius:14px;background:#0b1a11;border:1.5px dashed #1c7a3a;color:#cfe9d8;font-size:13.5px;font-weight:700}' +
  '.tj-btn{display:inline-block;margin-top:14px;padding:13px 24px;border:0;border-radius:16px;background:linear-gradient(180deg,#19d65d,#079a3b);color:#fff;font-weight:900;font-size:15px;text-decoration:none;box-shadow:0 0 16px rgba(0,255,102,.5)}' +
  '.tj-btn.no{background:linear-gradient(180deg,#3a4350,#222a34);box-shadow:none;margin-left:8px}' +
  '.tj-btn.red{background:linear-gradient(180deg,#ff5a5a,#c21d1d);box-shadow:0 0 16px rgba(255,80,80,.5)}' +
  '.tj-chrono{margin:8px auto 0;max-width:260px;text-align:center;font-weight:900;font-size:14px;color:#9fe7b6;background:#0b1a11;border:1.5px solid #1c7a3a;border-radius:14px;padding:6px 12px}' +
  '.tj-chrono.urgent{color:#ffd0d0;background:#2a0d0d;border-color:#ff6a6a;animation:tjPulse .8s infinite alternate}' +
  '@keyframes tjPulse{from{box-shadow:0 0 0 rgba(255,80,80,0)}to{box-shadow:0 0 16px rgba(255,80,80,.7)}}' +
  '.tj-quit{display:block;margin:14px auto 0;padding:11px 22px;border-radius:16px;border:1.5px solid #ff6a6a;background:linear-gradient(180deg,#3a1212,#1a0707);color:#ffb3b3;font-weight:800;font-size:14px;font-family:inherit;cursor:pointer}' +
  '.tj-quit:disabled{opacity:.4}';
  document.head.appendChild(css);

  var root = document.getElementById('tj');
  root.innerHTML = '' +
    '<div class="tj-head"><div class="tj-logo"><span class="tj-k">K</span><div><div class="tj-brand">GAME<b>ONLINE</b></div><div class="tj-sub">Tournoi · ' + NOMS[GAME] + '</div></div></div>' +
    '<a class="tj-back" href="/tableau.html">‹ Tableau</a></div>' +
    '<div style="text-align:center"><span class="tj-badge">🏆 Tournoi — ' + NOMS[GAME] + '</span></div>' +
    '<div class="tj-vs" id="tjVs"></div><div class="tj-meta" id="tjMeta">Connexion au serveur…</div>' +
    '<div class="gp-turn" id="tjTurn">Vérification de l’accès…</div><div class="tj-chrono" id="tjChrono" style="display:none"></div><div id="tjBoard"></div>' +
    '<button type="button" class="tj-quit" id="tjQuit">🏳️ Abandonner</button>' +
    '<div class="tj-foot">🛡️ Chaque coup est contrôlé par le serveur · un seul coup par tour</div>' +
    '<div id="tjToast"></div><div id="tjOver"></div>';
  var $ = function (id) { return document.getElementById(id); };

  function fmt(d) { try { return new Date(d).toLocaleString('fr-FR', { timeZone: 'Africa/Kinshasa', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function toast(m) { var t = $('tjToast'); t.textContent = m; t.style.display = 'block'; clearTimeout(t._t); t._t = setTimeout(function () { t.style.display = 'none'; }, 3500); }
  function fatal(m) { locked = true; $('tjTurn').className = 'gp-turn'; $('tjTurn').textContent = m; }
  function nom(p) { return p ? (p.isAI ? 'IA' : ((p.firstname || '') + ' ' + (p.name || '')).trim() || 'Joueur') : '—'; }
  function ini(p) { return p ? (p.isAI ? 'IA' : ((p.firstname || '?')[0] + (p.name || '')[0] || '').toUpperCase()) : '?'; }
  function monTour() { return !!state && !locked && !fini && state.currentPlayer === COUL[GAME][side - 1]; }

  function entete() {
    if (!match) return;
    var cartes = [match.p1, match.p2].map(function (p, i) {
      var c = COUL[GAME][i], actif = state && !fini && state.currentPlayer === c;
      return '<div class="tj-pl' + (actif ? ' actif' : '') + '"><div class="tj-av">' + h(ini(p)) + '</div><div class="tj-nom">' + h(nom(p)) + '</div>' +
        '<div><span class="tj-pt" style="background:' + POINT[c] + '"></span>' + (side === i + 1 ? ' <span class="tj-moi">VOUS</span>' : '') + '</div></div>';
    });
    $('tjVs').innerHTML = cartes[0] + '<span class="tj-x">VS</span>' + cartes[1];
    $('tjMeta').textContent = match.datetime ? 'Match du ' + fmt(match.datetime) : '';
  }
  /* Chrono de 60 s par tour : le serveur est le juge, ici on ne fait qu'afficher le temps restant */
  var LIMITE = 60, finTour = 0, chronoT = null;
  function remettreChrono() { finTour = Date.now() + LIMITE * 1000; }
  function majChrono() {
    var c = $('tjChrono'); if (!c) return;
    if (!state || locked || fini) { c.style.display = 'none'; return; }
    var r = Math.max(0, Math.ceil((finTour - Date.now()) / 1000)), moi = monTour();
    c.style.display = 'block';
    c.className = 'tj-chrono' + (moi && r <= 15 ? ' urgent' : '');
    c.textContent = (moi ? '⏱ À vous : ' : '⏳ Adversaire : ') + r + ' s' + (moi ? ' · sinon vous perdez' : '');
  }
  chronoT = setInterval(majChrono, 500);
  function demanderAbandon() {
    if (fini || locked) return;
    ecran('', '🏳️', 'Abandonner ?',
      '<div class="tj-txt">Si vous abandonnez, <b>vous perdez ce match</b> et vous êtes éliminé du tournoi.</div>',
      '<div><button type="button" class="tj-btn red" id="tjQuitOui">Oui, abandonner</button><button type="button" class="tj-btn no" id="tjQuitNon">Continuer</button></div>');
    $('tjQuitNon').onclick = function () { $('tjOver').style.display = 'none'; };
    $('tjQuitOui').onclick = function () {
      this.disabled = true;
      try { socket.emit('tournamentResign', { matchId: matchId, token: token }); } catch (e) {}
    };
  }
  $('tjQuit').addEventListener('click', demanderAbandon);

  function render() {
    if (!state) return;
    entete();
    if (GAME === 'billard') {
      $('tjBoard').innerHTML = '<div style="font-weight:800">Manche ' + ((match.drawCount || 0) + 1) + ' · ' + state.score.a + ' – ' + state.score.b + '</div><canvas width="360" height="640"></canvas>';
      var cle = JSON.stringify(state.coup), nouveau = state.coup && cle !== window.__coupVu; window.__coupVu = cle;
      GOBillard.monter($('tjBoard').lastChild, state.board, monTour(), function (a, f) { envoyer({ a: a, f: f }); }, nouveau ? [state.coup] : []);
    } else $('tjBoard').innerHTML = GOPlateau.grille(GAME, state.board, { sel: sel, last: last });
    var t = $('tjTurn');
    if (fini) { t.className = 'gp-turn'; t.textContent = 'Match terminé'; return; }
    if (locked) { t.className = 'gp-turn'; t.textContent = 'En attente du lancement par le serveur…'; return; }
    var m = monTour();
    majChrono();
    t.className = 'gp-turn' + (m ? ' me' : '');
    t.textContent = m ? '🟢 À vous de jouer' : '⏳ Tour de l’adversaire';
  }

  /* un seul envoi par tour : on attend la réponse du serveur avant d'accepter un autre coup */
  function envoyer(move) {
    if (!monTour() || attente) return;
    attente = true; clearTimeout(attenteT); attenteT = setTimeout(function () { attente = false; }, 4000);
    socket.emit('tournamentMove', { matchId: matchId, token: token, move: move });
  }
  function proprietaire(v) {
    if (!v) return 0;
    if (GAME === 'dame') return v % 2 ? 1 : 2;
    return v === v.toUpperCase() ? 1 : 2;
  }
  $('tjBoard').addEventListener('click', function (e) {
    var c = e.target.closest && e.target.closest('[data-c]'); if (!c || !state) return;
    var i = Number(c.dataset.c);
    if (!monTour() || attente) return;
    if (GAME === 'morpion') return envoyer({ index: i });
    if (GAME === 'puissance4') return envoyer({ col: i });
    var v = state.board[i];
    if (sel === null) { if (proprietaire(v) === side) { sel = i; render(); } return; }
    if (sel === i) { sel = null; render(); return; }
    if (proprietaire(v) === side) { sel = i; render(); return; }
    var from = sel; sel = null; envoyer({ from: from, to: i });
  });

  function ecran(classe, grand, titre, texte, extra) {
    var o = $('tjOver');
    o.innerHTML = '<div class="tj-card ' + classe + '"><div class="tj-big">' + grand + '</div><div class="tj-tit">' + titre + '</div>' + texte + (extra || '') + '</div>';
    o.style.display = 'flex';
  }
  function prochain(texte) { var p = $('tjNext'); if (p) p.textContent = texte; }
  function finDeMatch(d) {
    fini = true; locked = true; sel = null; render();
    try { $('tjQuit').style.display = 'none'; $('tjChrono').style.display = 'none'; } catch (e) {}
    if (d.winner === 'draw') {
      fini = false;
      return ecran('', '🤝', 'Match nul', '<div class="tj-txt">Le serveur recrée automatiquement une nouvelle partie. Reste sur cette page.</div>');
    }
    var gagne = d.winnerSide === side;
    if (d.reason) {
      var raison = d.reason === 'abandon' ? 'abandonné' : 'temps';
      if (gagne) {
        ecran('gold', '🏆', 'VICTOIRE !',
          '<div class="tj-txt">' + (raison === 'abandonné' ? 'Votre adversaire a <b>abandonné</b>.' : 'Votre adversaire n’a pas joué pendant <b>1 minute</b>.') + '</div>' +
          '<div class="tj-sceau">🔒 Victoire enregistrée par le serveur</div>',
          '<div class="tj-wait" id="tjNext">⏳ Vous attendez que le serveur programme ton prochain match. Vous serez prévenu par notification.</div>' +
          '<a class="tj-btn" href="/tableau.html">Retour au tableau</a>');
        try { socket.emit('tournoi:hello', { token: token }); } catch (e) {}
      } else {
        ecran('', raison === 'abandonné' ? '🏳️' : '⏱️', raison === 'abandonné' ? 'Vous avez abandonné' : 'Temps écoulé',
          '<div class="tj-txt">' + (raison === 'abandonné' ? 'Vous perdez ce match et vous êtes éliminé du tournoi.' : 'Vous n’avez pas joué pendant 1 minute : match perdu, vous êtes éliminé du tournoi.') + '</div>' +
          '<div class="tj-sceau">🔒 Résultat enregistré par le serveur</div>',
          '<a class="tj-btn" href="/tableau.html">Retour au tableau</a>');
      }
      return;
    }
    if (gagne) {
      ecran('gold', '🏆', 'CHAMPION !',
        '<div class="tj-txt">Vous remportez ce match' + (d.winnerName ? ', <b>' + h(d.winnerName) + '</b>' : '') + '.</div>' +
        '<div class="tj-sceau">🔒 Victoire enregistrée par le serveur — personne ne peut la modifier</div>',
        '<div class="tj-wait" id="tjNext">⏳ Vous attendez que le serveur programme ton prochain match. Vous serez prévenu par notification.</div>' +
        '<a class="tj-btn" href="/tableau.html">Retour au tableau</a>');
      try { socket.emit('tournoi:hello', { token: token }); } catch (e) {}
    } else {
      ecran('', '🏁', 'Match terminé',
        '<div class="tj-txt">' + (d.winnerName ? '<b>' + h(d.winnerName) + '</b> est déclaré champion de ce match.' : 'Votre adversaire est déclaré champion de ce match.') + '</div>' +
        '<div class="tj-sceau">🔒 Résultat enregistré par le serveur</div>',
        '<a class="tj-btn" href="/tableau.html">Retour au tableau</a>');
    }
  }

  function connecter(acces) {
    socket = io();
    var rejoindre = function () { socket.emit('joinTournamentMatch', { matchId: matchId, token: token }); socket.emit('tournoi:hello', { token: token }); };
    socket.on('connect', rejoindre);
    socket.on('tournamentError', function (m) {
      attente = false; sel = null;
      if (!state) return fatal(m);
      toast(m); render();
    });
    socket.on('tournamentState', function (d) {
      match = d; state = d.state; side = d.side || side; locked = !d.started; attente = false; remettreChrono();
      if (d.started) { fini = false; $('tjOver').style.display = 'none'; }
      render();
    });
    socket.on('matchStarted', function (d) {
      match = d; state = d.state; locked = false; fini = false; attente = false; sel = null; last = []; remettreChrono();
      try { $('tjQuit').style.display = ''; } catch (e) {}
      $('tjOver').style.display = 'none'; render();
      if (d.rematch) toast('🔁 Nouvelle partie : le nul est rejoué');
    });
    socket.on('state', function (d) {
      last = GOPlateau.dernier(GAME, state && state.board, d.state.board); state = d.state; locked = false; attente = false; sel = null; remettreChrono(); render();
    });
    socket.on('gameOver', finDeMatch);
    socket.on('opponentLeft', function (d) { toast((d && d.msg) || 'Adversaire déconnecté. Le serveur maintient la partie.'); });
    socket.on('tournoi:notice', function (m) { if (fini && m && m.text) prochain(m.text); });
    socket.on('tournamentFinished', function (d) {
      if (d && d.winner && String(d.winner.id) === String(token).split('.')[0]) {
        ecran('gold', '👑', 'CHAMPION DU TOURNOI',
          '<div class="tj-txt">Félicitations ! Vous remportez le tournoi' + (d.prime ? ' et <b>' + Number(d.prime).toLocaleString('fr-FR') + ' pts</b>' : '') + '.</div>' +
          '<div class="tj-sceau">🔒 Titre enregistré par le serveur</div>', '<a class="tj-btn" href="/tableau.html">Retour au tableau</a>');
      }
    });
  }

  (async function boot() {
    if (!matchId || !token) return fatal('Paramètres du match manquants.');
    try {
      var r = await fetch('/api/tournament/match/access', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ matchId: matchId, token: token }) });
      var d = await r.json();
      if (!r.ok || !d.success) return fatal(d.error || 'Accès refusé.');
      match = d; state = d.state; side = d.side || 1; locked = true;
      render(); connecter(d);
    } catch (e) { fatal('Serveur injoignable.'); }
  })();
})();
