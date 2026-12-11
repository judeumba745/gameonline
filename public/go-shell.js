/* GameOnline - habillage de l'application
   Objectif : que tout ce que le navigateur afficherait (messages avec le nom du site, bannière hors connexion,
   notification de lecture audio, menu clic long, page sans style au démarrage...) soit remplacé par du GameOnline. */
(function () {
  'use strict';
  if (window.__goShell) return; window.__goShell = true;
  var doc = document, root = doc.documentElement;

  /* ---------- 1. Pas de page "nue" au démarrage : on montre la page quand son style est prêt ---------- */
  root.style.background = '#000';
  var cache = doc.createElement('style');
  cache.id = 'goCache';
  cache.textContent = 'body{opacity:0!important}';
  (doc.head || root).appendChild(cache);
  function reveler() { var c = doc.getElementById('goCache'); if (c) c.remove(); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { requestAnimationFrame(reveler); });
  else reveler();
  setTimeout(reveler, 2500); /* sécurité : jamais d'écran noir bloqué */
  window.addEventListener('pageshow', reveler);

  /* ---------- 2. Style général : pas de rebond/rafraîchissement Chrome, pas de menu, pas de traduction ---------- */
  var st = doc.createElement('style');
  st.textContent = 'html,body{overscroll-behavior:none;-webkit-tap-highlight-color:transparent}' +
    'body{-webkit-touch-callout:none}' +
    'body :not(input):not(textarea):not([contenteditable]){-webkit-user-select:none;user-select:none}';
  (doc.head || root).appendChild(st);
  root.setAttribute('translate', 'no'); root.classList.add('notranslate');
  var mg = doc.createElement('meta'); mg.name = 'google'; mg.content = 'notranslate'; (doc.head || root).appendChild(mg);
  doc.addEventListener('contextmenu', function (e) {
    var t = e.target && e.target.tagName;
    if (t !== 'INPUT' && t !== 'TEXTAREA') e.preventDefault();
  });

  /* ---------- 3. Messages GameOnline à la place des messages du navigateur (alert) ---------- */
  var CLE = 'go_message_en_attente', file = [], ouvert = null;
  function creerBoite() {
    var o = doc.createElement('div');
    o.id = 'goMsg';
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.78);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif';
    o.innerHTML = '<div style="width:min(340px,100%);border:2px solid #ffd21a;border-radius:22px;padding:20px 18px 18px;text-align:center;color:#fff;background:linear-gradient(180deg,#0e2a17,#030b06);box-shadow:0 0 22px rgba(255,210,26,.4)">' +
      '<div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:12px"><span style="width:34px;height:34px;border-radius:50%;border:3px solid #ffd21a;color:#ffd21a;font:900 italic 22px sans-serif;display:flex;align-items:center;justify-content:center;background:#031208">K</span>' +
      '<b style="font-size:18px;font-style:italic">GAME<span style="color:#ffd21a">ONLINE</span></b></div>' +
      '<div id="goMsgTxt" style="font-size:15px;line-height:1.45;white-space:pre-wrap;word-break:break-word;margin-bottom:16px"></div>' +
      '<button id="goMsgOk" type="button" style="width:100%;border:0;border-radius:16px;padding:13px;font:900 17px sans-serif;color:#04120a;background:linear-gradient(180deg,#34ff7e,#0ec24f);cursor:pointer">OK</button></div>';
    return o;
  }
  function suivant() {
    if (ouvert || !file.length) return;
    if (!doc.body) { doc.addEventListener('DOMContentLoaded', suivant, { once: true }); return; }
    var m = file.shift();
    ouvert = creerBoite();
    ouvert.querySelector('#goMsgTxt').textContent = m;
    ouvert._m = m;
    ouvert.querySelector('#goMsgOk').addEventListener('click', function () { ouvert.remove(); ouvert = null; suivant(); });
    doc.body.appendChild(ouvert);
  }
  window.alert = function (m) { file.push(String(m == null ? '' : m)); suivant(); };
  /* si la page change avant que le joueur ait lu le message, on le réaffiche sur la page suivante */
  function sauver() {
    try {
      var reste = (ouvert ? [ouvert._m] : []).concat(file);
      if (reste.length) sessionStorage.setItem(CLE, JSON.stringify(reste));
    } catch (e) {}
  }
  window.addEventListener('pagehide', sauver);
  try {
    var s = sessionStorage.getItem(CLE);
    if (s) { sessionStorage.removeItem(CLE); JSON.parse(s).forEach(function (m) { file.push(m); }); suivant(); }
  } catch (e) {}

  /* ---------- 4. Bannière "hors connexion" GameOnline + signal de retour du réseau ---------- */
  var bandeau = null;
  function montrerBandeau(on) {
    if (!doc.body) return;
    if (on && !bandeau) {
      bandeau = doc.createElement('div');
      bandeau.id = 'goHorsLigne';
      bandeau.textContent = '📴 GameOnline — hors connexion : mise à jour automatique dès le retour du réseau';
      bandeau.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483000;background:#ffb800;color:#111;font:700 12px/1.3 sans-serif;text-align:center;padding:5px 8px;padding-top:calc(5px + env(safe-area-inset-top))';
      doc.body.appendChild(bandeau);
    } else if (!on && bandeau) { bandeau.remove(); bandeau = null; }
  }
  function etat() { montrerBandeau(!navigator.onLine); }
  window.addEventListener('offline', etat);
  window.addEventListener('online', function () { etat(); doc.dispatchEvent(new Event('go-reconnecte')); });
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', etat); else etat();

  /* ---------- 5. Lecture audio : la notification de l'appareil affiche GameOnline (pas le site) ---------- */
  function media() {
    try {
      if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'GameOnline', artist: 'Paris & jeux en direct', album: 'GameOnline',
        artwork: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]
      });
      ['previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto', 'stop'].forEach(function (a) {
        try { navigator.mediaSession.setActionHandler(a, null); } catch (e) {}
      });
    } catch (e) {}
  }
  media();
  doc.addEventListener('play', media, true);
  doc.addEventListener('playing', media, true);
})();
