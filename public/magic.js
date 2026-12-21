/*========================================================
BOULE MAGIQUE — côté joueur
Ajouter dans la page, juste avant </body> :
  tableau.html : <script src="/magic.js" data-scope="tableau"></script>   (boule + tous les messages)
  aviator.html : <script src="/magic.js" data-scope="aviator"></script>   (messages Aviator seulement)
  loterie.html : <script src="/magic.js" data-scope="loterie"></script>   (messages Loterie seulement)
Les jeux contre l'IA et les pages de match de tournoi n'ont rien à ajouter : aucun message n'y apparaît.
========================================================*/
(function () {
  'use strict';
  if (window.__magicBoule) return; window.__magicBoule = true;

  var script = document.currentScript;
  var SCOPE = (script && script.getAttribute('data-scope')) || 'tableau';
  var TOKEN = null;
  try { TOKEN = localStorage.getItem('gameonline_token'); } catch (e) {}
  if (!TOKEN) return;

  var doc = document, sock = null, statut = null, planChoisi = null, envoi = false;
  var LIBELLE = { aviator: 'Aviator', loterie: 'Loterie', sport: 'Paris sportifs', tournoi: 'Tournoi' };

  function el(tag, cls, txt) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt; /* textContent : jamais de HTML venant du serveur */
    return e;
  }
  function pts(n) { return Number(n || 0).toLocaleString('fr-FR'); }

  /*---------- Style ----------*/
  var css = '' +
    '#magicToasts{position:fixed;left:50%;top:calc(8px + env(safe-area-inset-top));transform:translateX(-50%);width:min(440px,94vw);z-index:30002;display:flex;flex-direction:column;gap:8px;pointer-events:none}' +
    '.mg-t{pointer-events:auto;position:relative;background:linear-gradient(135deg,#1b0b3d,#0b1a11);border:1px solid #b985ff;color:#fff;border-radius:12px;padding:10px 34px 10px 12px;box-shadow:0 0 18px rgba(150,90,255,.55);transform:translateY(-130%);opacity:0;transition:transform .4s,opacity .4s;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}' +
    '.mg-t.in{transform:translateY(0);opacity:1}' +
    '.mg-th{font-size:11px;font-weight:800;color:#d9b8ff;letter-spacing:.3px;margin-bottom:3px}' +
    '.mg-tx{font-size:14px;font-weight:700;line-height:1.35;color:#fff;word-break:break-word}' +
    '.mg-li{font-size:13px;font-weight:700;line-height:1.4;color:#fff;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.08);word-break:break-word}' +
    '.mg-li:last-of-type{border-bottom:0}' +
    '.mg-an{font-size:11px;color:#9fe8b8;margin-top:4px}' +
    '.mg-x{position:absolute;right:6px;top:6px;width:24px;height:24px;border:0;border-radius:50%;background:rgba(255,255,255,.15);color:#fff;font-size:13px;line-height:24px;padding:0;cursor:pointer}' +
    '#magicBall{position:fixed;right:10px;top:42%;width:66px;height:66px;border-radius:50%;border:0;padding:0;z-index:9997;cursor:pointer;display:none;color:#fff;font-weight:800;-webkit-tap-highlight-color:transparent;' +
      'background:radial-gradient(circle at 32% 28%,#fff 0,#e3ccff 10%,#9556ff 42%,#2a0f6b 100%);box-shadow:0 0 20px 5px rgba(150,90,255,.8),inset 0 0 14px rgba(255,255,255,.4)}' +
    '#magicBall.show{display:flex;flex-direction:column;align-items:center;justify-content:center;animation:mbPop .8s cubic-bezier(.2,1.6,.4,1),mbFloat 3s ease-in-out .8s infinite}' +
    '#magicBall b{font-size:24px;line-height:1;filter:drop-shadow(0 0 4px #fff)}' +
    '#magicBall small{font-size:8px;margin-top:2px;text-shadow:0 0 4px #000}' +
    '@keyframes mbPop{0%{transform:scale(0) rotate(-200deg);opacity:0}100%{transform:scale(1) rotate(0);opacity:1}}' +
    '@keyframes mbFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-9px)}}' +
    '#magicModal{display:none;position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:30001;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}' +
    '#magicModal.open{display:flex}' +
    '.mg-box{position:relative;background:linear-gradient(160deg,#1b0b3d,#0b1a11);border:1px solid #b985ff;border-radius:14px;padding:16px;width:100%;max-width:400px;max-height:88vh;overflow-y:auto;box-sizing:border-box;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}' +
    '.mg-box h3{margin:0 0 8px;font-size:18px;color:#d9b8ff}' +
    '.mg-box p{margin:0 0 10px;font-size:13px;line-height:1.45;color:#ddd}' +
    '.mg-box ul{margin:0 0 12px;padding-left:18px;font-size:12px;color:#bbb;line-height:1.5}' +
    '.mg-plan{display:flex;justify-content:space-between;align-items:center;width:100%;box-sizing:border-box;margin:6px 0;padding:12px;border-radius:10px;border:2px solid #3a2a66;background:#120a28;color:#fff;font-size:15px;cursor:pointer}' +
    '.mg-plan b{color:#00ff66}' +
    '.mg-plan.sel{border-color:#00ff66;background:#10301d}' +
    '#mgOk{width:100%;margin-top:10px;padding:13px;border:0;border-radius:10px;background:#00ff66;color:#000;font-weight:800;font-size:15px;cursor:pointer}' +
    '#mgOk:disabled{background:#333;color:#888;cursor:not-allowed}' +
    '#mgMsg{min-height:18px;margin-top:8px;font-size:13px;color:#ff6464;text-align:center}' +
    '#mgMsg.ok{color:#00ff66}' +
    '.mg-close{position:absolute;right:8px;top:8px;background:none;border:0;color:#ff3040;font-size:18px;cursor:pointer}';
  var st = el('style'); st.textContent = css; (doc.head || doc.documentElement).appendChild(st);

  /*---------- Messages en haut de l'écran ----------*/
  var zone = null;
  function zoneToasts() {
    if (!zone) { zone = el('div'); zone.id = 'magicToasts'; doc.body.appendChild(zone); }
    return zone;
  }
  function retirer(d) {
    if (!d || !d.parentNode) return;
    d.classList.remove('in');
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 450);
  }
  function afficher(m) {
    if (!m || !doc.body) return;
    if (m.jeu === 'sport') { try { window.dispatchEvent(new Event('magic-sport')); } catch (e) {} } /* la liste des matchs étudiés se met à jour */
    var z = zoneToasts();
    var ancien = doc.getElementById('mg-t-' + m.jeu);
    if (ancien) { clearTimeout(ancien._t); ancien.remove(); } /* un seul message par jeu : le nouveau remplace l'ancien */
    var d = el('div', 'mg-t'); d.id = 'mg-t-' + m.jeu;
    d.appendChild(el('div', 'mg-th', '🔮 Boule magique · ' + (m.titre || LIBELLE[m.jeu] || '')));
    if (m.texte) d.appendChild(el('div', 'mg-tx', m.texte));
    (m.lignes || []).forEach(function (l) { d.appendChild(el('div', 'mg-li', l)); });
    if (m.analyse) d.appendChild(el('div', 'mg-an', m.analyse));
    if (m.closable) {
      var x = el('button', 'mg-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Fermer');
      x.addEventListener('click', function () { clearTimeout(d._t); retirer(d); });
      d.appendChild(x);
    }
    z.appendChild(d);
    requestAnimationFrame(function () { requestAnimationFrame(function () { d.classList.add('in'); }); });
    d._t = setTimeout(function () { retirer(d); }, m.ttl || 5000);
  }
  function infoSimple(id, titre, texte) { afficher({ jeu: id, titre: titre, texte: texte, ttl: 5000 }); }

  /*---------- Connexion temps réel ----------*/
  function chargerSocketIo(cb) {
    if (window.io) return cb();
    var s = doc.createElement('script'); s.src = '/socket.io/socket.io.js'; s.onload = cb; s.onerror = function () {};
    doc.head.appendChild(s);
  }
  function rejoindre() {
    if (sock) sock.emit('magic:join', { token: TOKEN, scope: SCOPE });
  }
  function demarrerSocket() {
    if (sock) { rejoindre(); return; }
    chargerSocketIo(function () {
      if (sock || !window.io) return;
      sock = window.io({ transports: ['websocket', 'polling'] });
      sock.on('connect', rejoindre);
      sock.on('magic:prediction', afficher);
      sock.on('magic:status', function (s) { appliquerStatut(s); if (s && s.actif) rejoindre(); });
      sock.on('magic:cashback', function (c) {
        infoSimple('cashback', 'Remboursement', '💰 +' + pts(c.points) + ' pts rendus (3 % de ta mise ' + (c.jeu || '') + ')');
        if (typeof window.chargerPoints === 'function') window.chargerPoints();
      });
    });
  }

  /*---------- La boule (page tableau seulement) ----------*/
  var boule = null, modal = null;
  function creerBoule() {
    if (boule || SCOPE !== 'tableau') return;
    boule = el('button'); boule.id = 'magicBall'; boule.type = 'button'; boule.setAttribute('aria-label', 'Boule magique');
    boule.appendChild(el('b', null, '🔮')); boule.appendChild(el('small', null, 'Magique'));
    boule.addEventListener('click', ouvrir);
    doc.body.appendChild(boule);

    modal = el('div'); modal.id = 'magicModal';
    var box = el('div', 'mg-box');
    var fermer = el('button', 'mg-close', '✕'); fermer.type = 'button'; fermer.addEventListener('click', fermerModal);
    box.appendChild(fermer);
    box.appendChild(el('h3', null, '🔮 Boule magique'));
    box.appendChild(el('p', null, 'La boule observe tous les jeux et te donne des indications avant chaque manche (ce ne sont pas des garanties).'));
    var ul = el('ul');
    ['Aviator : le crash prévu de la manche, 3 secondes avant le décollage (la boule peut se tromper)',
     'Loterie : une sélection de numéros à surveiller, dès 1 heure avant',
     'Tournoi : le favori de chaque match',
     'Paris sportifs : un match étudié chaque heure',
     '3 % de ta mise remboursés à chaque manche perdue'].forEach(function (t) { ul.appendChild(el('li', null, t)); });
    box.appendChild(ul);
    var plans = el('div'); plans.id = 'mgPlans'; box.appendChild(plans);
    var ok = el('button', null, 'Choisis un abonnement'); ok.id = 'mgOk'; ok.type = 'button'; ok.disabled = true;
    ok.addEventListener('click', activer); box.appendChild(ok);
    var msg = el('div'); msg.id = 'mgMsg'; box.appendChild(msg);
    modal.appendChild(box);
    modal.addEventListener('click', function (e) { if (e.target === modal) fermerModal(); });
    doc.body.appendChild(modal);
  }
  function dessinerPlans() {
    var z = doc.getElementById('mgPlans'); if (!z || !statut) return;
    z.textContent = '';
    (statut.plans || []).forEach(function (p) {
      var b = el('button', 'mg-plan' + (planChoisi === p.id ? ' sel' : '')); b.type = 'button';
      b.appendChild(el('span', null, p.label));
      b.appendChild(el('b', null, pts(p.prix) + ' pts'));
      b.addEventListener('click', function () { planChoisi = p.id; dessinerPlans(); majBouton(); });
      z.appendChild(b);
    });
  }
  function majBouton() {
    var ok = doc.getElementById('mgOk'); if (!ok || !statut) return;
    var p = (statut.plans || []).filter(function (x) { return x.id === planChoisi; })[0];
    ok.disabled = !p || envoi;
    ok.textContent = p ? ('Activer · ' + p.label + ' — ' + pts(p.prix) + ' pts') : 'Choisis un abonnement';
  }
  function message(t, bon) { var m = doc.getElementById('mgMsg'); if (m) { m.textContent = t || ''; m.className = bon ? 'ok' : ''; } }
  function ouvrir() { planChoisi = null; message(''); dessinerPlans(); majBouton(); modal.classList.add('open'); }
  function fermerModal() { if (modal) modal.classList.remove('open'); }

  function activer() {
    if (!planChoisi || envoi) return;
    envoi = true; majBouton(); message('Activation...');
    fetch('/api/magic/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN, plan: planChoisi }) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        envoi = false;
        if (!d.success) { message(d.error || 'Activation impossible'); majBouton(); return; }
        fermerModal();
        var fin = new Date(d.expiresAt).toLocaleString('fr-FR', { timeZone: 'Africa/Kinshasa', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        infoSimple('abo', 'Abonnement activé', '✅ Boule magique ' + d.label + ' active jusqu\'au ' + fin);
        if (typeof window.chargerPoints === 'function') window.chargerPoints();
        chargerStatut();
      })
      .catch(function () { envoi = false; message('Connexion impossible, réessaie.'); majBouton(); });
  }

  /*---------- Statut de l'abonnement ----------*/
  function appliquerStatut(s) {
    if (!s || !s.success) return;
    statut = s;
    if (SCOPE === 'tableau') {
      creerBoule();
      /* la boule disparaît quand l'abonnement est en cours et revient le jour de son expiration */
      if (boule) boule.classList.toggle('show', !!s.afficherBoule);
      if (modal && modal.classList.contains('open')) dessinerPlans();
    }
    if (s.actif) demarrerSocket();
  }
  function chargerStatut() {
    fetch('/api/magic/status?token=' + encodeURIComponent(TOKEN))
      .then(function (r) { return r.json(); })
      .then(appliquerStatut)
      .catch(function () {});
  }

  function demarrer() {
    chargerStatut();
    setInterval(chargerStatut, 60000);
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', demarrer); else demarrer();
})();
