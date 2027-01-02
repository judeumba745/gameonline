/* Verrou : mot de passe à chaque ouverture du site et après 5 minutes d'inactivité */
(function () {
  var page = location.pathname.toLowerCase(), DELAI = 5 * 60 * 1000;
  if (/(login|inscription|dashboard|partenaire|sponsors|conditions)\.html$/.test(page) || window.__goVerrou) return;
  window.__goVerrou = 1;
  function lire(s, k) { try { return window[s].getItem(k); } catch (e) { return null; } }
  function noter() { try { localStorage.setItem('go_actif', Date.now()); } catch (e) {} }
  function connecte() { return lire('localStorage', 'gameonline_token') || /(^|; )go_token=./.test(document.cookie); }
  function expire() { return Date.now() - Number(lire('localStorage', 'go_actif') || 0) > DELAI; }
  var ecran = null;
  function retourLogin() {
    try { localStorage.removeItem('gameonline_token'); } catch (e) {}
    document.cookie = 'go_token=; max-age=0; path=/';
    location.replace('/login.html');
  }
  function verrouiller() {
    try { sessionStorage.removeItem('go_ouvert'); } catch (e) {}
    if (ecran || window.top !== window) return;
    ecran = document.createElement('div');
    ecran.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(2,8,5,.97);display:flex;align-items:center;justify-content:center;padding:20px;font-family:system-ui,sans-serif';
    ecran.innerHTML = '<form style="width:100%;max-width:320px;text-align:center;color:#fff;background:#06150b;border:2px solid #19e060;border-radius:18px;padding:24px"><div style="font-size:40px">🔒</div><h3>Entrez votre mot de passe</h3><input type="password" required autocomplete="current-password" style="box-sizing:border-box;width:100%;padding:13px;font-size:16px;border-radius:10px;border:1px solid #19e060;background:#000;color:#fff"><p style="color:#ff6b6b;min-height:20px"></p><button style="width:100%;padding:13px;border:0;border-radius:10px;background:#19e060;font-weight:800;font-size:16px">Valider</button><a href="#" style="display:block;margin-top:14px;color:#aaa">Changer de compte</a></form>';
    var f = ecran.firstChild, msg = f.querySelector('p');
    f.querySelector('a').onclick = function (e) { e.preventDefault(); retourLogin(); };
    f.onsubmit = function (e) {
      e.preventDefault();
      var token = lire('localStorage', 'gameonline_token') || (document.cookie.match(/(^|; )go_token=([^;]*)/) || [])[2];
      fetch('/api/auth/verrou', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: decodeURIComponent(token || ''), password: f.querySelector('input').value }) })
        .then(function (r) { return r.json(); }).then(function (r) {
          if (r.success) { try { sessionStorage.setItem('go_ouvert', '1'); localStorage.setItem('gameonline_token', r.token); } catch (x) {} document.cookie = 'go_token=' + encodeURIComponent(r.token) + '; max-age=31536000; path=/'; noter(); ecran.remove(); ecran = null; }
          else if (r.expire) retourLogin(); else msg.textContent = r.error;
        }).catch(function () { msg.textContent = 'Pas de connexion. Réessayez.'; });
    };
    document.documentElement.appendChild(ecran);
  }
  function verifier() {
    if (ecran) return false;
    if (connecte() && (!lire('sessionStorage', 'go_ouvert') || expire())) { verrouiller(); return false; }
    return true;
  }
  if (verifier()) noter();
  /* au retour après une longue pause, on vérifie avant de compter le toucher comme activité */
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(function (ev) { document.addEventListener(ev, function () { if (verifier()) noter(); }, true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) verifier(); });
  setInterval(verifier, 10000);
})();

/* GameOnline - habillage de l'application
   Objectif : que tout ce que le navigateur afficherait (messages avec le nom du site, bannière hors connexion,
   notification de lecture audio, menu clic long, page sans style au démarrage...) soit remplacé par du GameOnline. */
(function () {
  'use strict';
  if (window.__goShell) return; window.__goShell = true;
  var doc = document, root = doc.documentElement;

  /* ---------- 0. Le compte reste dans le téléphone ----------
     Le jeton du joueur est gardé à deux endroits : le stockage de la page ET un cookie longue durée (1 an).
     Si le navigateur vide l'un des deux, on le remet depuis l'autre : le joueur ne retape plus rien.
     Seul le bouton « Déconnexion » efface le compte du téléphone. */
  (function () {
    var K = 'gameonline_token', CK = 'go_token', AN = 365 * 24 * 3600;
    function lireCookie() {
      try { var m = document.cookie.match(new RegExp('(?:^|; )' + CK + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return ''; }
    }
    function ecrireCookie(v) {
      try { document.cookie = CK + '=' + encodeURIComponent(v) + '; max-age=' + AN + '; path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); } catch (e) {}
    }
    function effacerCookie() {
      try { document.cookie = CK + '=; max-age=0; path=/; SameSite=Lax'; } catch (e) {}
    }
    try {
      var ls = window.localStorage, setI = Storage.prototype.setItem, remI = Storage.prototype.removeItem;
      /* chaque fois que le jeton est enregistré / effacé, le cookie suit */
      Storage.prototype.setItem = function (k, v) { var r = setI.apply(this, arguments); try { if (this === ls && k === K && v) ecrireCookie(String(v)); } catch (e) {} return r; };
      Storage.prototype.removeItem = function (k) { var r = remI.apply(this, arguments); try { if (this === ls && k === K) effacerCookie(); } catch (e) {} return r; };
      var local = ls.getItem(K), cook = lireCookie();
      if (!local && cook) ls.setItem(K, cook);          /* stockage vidé -> on restaure */
      else if (local && cook !== local) ecrireCookie(local); /* cookie absent -> on le recrée */
    } catch (e) {}
    /* demande au navigateur de ne pas effacer les données du site */
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  })();

  /* ---------- 1. Pas de page "nue" au démarrage : on montre la page quand son style est prêt ---------- */
  root.style.background = '#000';
  var cache = doc.createElement('style');
  cache.id = 'goCache';
  cache.textContent = 'body{opacity:0!important}';
  (doc.head || root).appendChild(cache);
  function reveler() { var c = doc.getElementById('goCache'); if (c) c.remove(); }
  /* on ne montre la page que lorsque TOUS les fichiers de style sont chargés (sinon on voit l'ancien style quelques secondes) */
  function stylesPrets() {
    var l = doc.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < l.length; i++) { if (!l[i].sheet) return false; }
    return true;
  }
  function attendreStyles() {
    var debut = Date.now();
    (function boucle() {
      if (stylesPrets() || Date.now() - debut > 2000) requestAnimationFrame(reveler);
      else setTimeout(boucle, 30);
    })();
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', attendreStyles);
  else attendreStyles();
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

  /* ---------- 6. Musique de la salle : joue sans lecteur dans les notifications, et se tait quand l'écran s'éteint ----------
     Un <audio> normal fait apparaître le lecteur Chrome (pause / avance / titre) dans le rideau de notifications.
     La musique de la salle passe donc par Web Audio (aucun lecteur affiché). Les autres sons ne changent pas. */
  (function () {
    var Natif = window.Audio, AC = window.AudioContext || window.webkitAudioContext;
    if (!Natif || !AC) return;
    var ctx = null, musiques = [], natifs = [];
    /* bouton Son du tableau : il commande tous les sons, sur toutes les pages */
    function sonCoupe() { try { return localStorage.getItem('sonActif') === '0'; } catch (e) { return false; } }
    window.addEventListener('storage', function (e) {
      if (e.key !== 'sonActif') return;
      natifs.forEach(function (a) { a.muted = e.newValue === '0'; });
      musiques.forEach(function (m) { if (m._gain) m._gain.gain.value = m._niveau(); });
    });
    function contexte() {
      if (!ctx) { try { ctx = new AC({ sampleRate: 24000 }); } catch (e) { ctx = new AC(); } }
      return ctx;
    }
    function Musique(url) {
      this._url = url; this._loop = false; this._vol = 1; this._muted = false;
      this.paused = true; this.preload = 'auto'; this.error = null; this.onended = null;
      this._buf = null; this._src = null; this._gain = null; this._pos = 0; this._t0 = 0;
      this._veut = false; this._ev = {}; this._charge = null;
      musiques.push(this);
      this._charger();
    }
    var P = Musique.prototype;
    P._emettre = function (nom) {
      var l = (this._ev[nom] || []).slice(), self = this;
      this._ev[nom] = (this._ev[nom] || []).filter(function (x) { return !x.once; });
      l.forEach(function (x) { try { x.fn.call(self, { type: nom, target: self }); } catch (e) {} });
      var h = this['on' + nom]; if (typeof h === 'function') { try { h.call(this, { type: nom, target: this }); } catch (e) {} }
    };
    P.addEventListener = function (nom, fn, opt) {
      (this._ev[nom] = this._ev[nom] || []).push({ fn: fn, once: !!(opt && opt.once) });
      if (nom === 'loadedmetadata' && this._buf) { var self = this; setTimeout(function () { self._emettre('loadedmetadata'); }, 0); }
    };
    P.removeEventListener = function (nom, fn) { this._ev[nom] = (this._ev[nom] || []).filter(function (x) { return x.fn !== fn; }); };
    P._charger = function () {
      var self = this;
      if (this._charge) return this._charge;
      this._charge = fetch(this._url).then(function (r) { if (!r.ok) throw new Error('audio'); return r.arrayBuffer(); })
        .then(function (ab) {
          return new Promise(function (ok, ko) { var p = contexte().decodeAudioData(ab, ok, ko); if (p && p.then) p.then(ok, ko); });
        })
        .then(function (buf) { self._buf = buf; self._emettre('loadedmetadata'); self._emettre('canplaythrough'); if (self._veut) self._demarrer(); })
        .catch(function (e) { self.error = e; self._charge = null; });
      return this._charge;
    };
    P._niveau = function () { return this._muted || sonCoupe() ? 0 : this._vol; };
    P._position = function () {
      if (!this._buf) return this._pos;
      if (this._src) {
        var t = this._pos + (contexte().currentTime - this._t0);
        return this._loop ? t % this._buf.duration : Math.min(t, this._buf.duration);
      }
      return this._pos;
    };
    P._arreter = function () {
      if (this._src) {
        this._pos = this._position();
        var s = this._src; this._src = null; s.onended = null;
        try { s.stop(); } catch (e) {} try { s.disconnect(); } catch (e) {}
      }
    };
    P._demarrer = function () {
      var self = this;
      if (!this._buf || this._src || !this._veut || doc.hidden) return;
      var c = contexte();
      if (c.state === 'suspended') { try { c.resume(); } catch (e) {} }
      var src = c.createBufferSource(), g = c.createGain();
      src.buffer = this._buf; src.loop = this._loop; g.gain.value = this._niveau();
      src.connect(g); g.connect(c.destination);
      var depart = this._buf.duration ? (this._pos % this._buf.duration) : 0;
      this._t0 = c.currentTime; this._pos = depart; this._gain = g; this._src = src;
      src.onended = function () {
        if (self._src !== src) return;
        self._src = null; self._pos = 0; self._veut = false; self.paused = true; self._emettre('ended');
      };
      src.start(0, depart);
    };
    P.play = function () {
      var self = this;
      this._veut = true; this.paused = false;
      if (this._src) return Promise.resolve();
      return this._charger().then(function () { if (self._veut) self._demarrer(); });
    };
    P.pause = function () { this._veut = false; this.paused = true; this._arreter(); };
    P.load = function () { this._charger(); };
    Object.defineProperty(P, 'loop', { get: function () { return this._loop; }, set: function (v) { this._loop = !!v; if (this._src) this._src.loop = this._loop; } });
    Object.defineProperty(P, 'volume', { get: function () { return this._vol; }, set: function (v) { this._vol = Math.max(0, Math.min(1, Number(v) || 0)); if (this._gain) this._gain.gain.value = this._niveau(); } });
    Object.defineProperty(P, 'muted', { get: function () { return this._muted; }, set: function (v) { this._muted = !!v; if (this._gain) this._gain.gain.value = this._niveau(); } });
    Object.defineProperty(P, 'duration', { get: function () { return this._buf ? this._buf.duration : NaN; } });
    Object.defineProperty(P, 'readyState', { get: function () { return this._buf ? 4 : 0; } });
    Object.defineProperty(P, 'currentTime', {
      get: function () { return this._position(); },
      set: function (v) {
        v = Math.max(0, Number(v) || 0);
        var actif = !!this._src; if (actif) this._arreter();
        this._pos = v; if (actif) this._demarrer();
      }
    });

    /* Les pages appellent new Audio(...) : seule la musique de la salle est remplacée */
    window.Audio = function (url) {
      if (url && /01_salle/.test(String(url))) return new Musique(url);
      var a = new Natif(url); natifs.push(a);
      a.play = function () { if (sonCoupe()) a.muted = true; return Natif.prototype.play.call(a); };
      return a;
    };
    window.Audio.prototype = Natif.prototype;

    /* Écran éteint / application en arrière-plan : plus aucun son. Retour sur l'application : la musique reprend. */
    function veille() {
      musiques.forEach(function (m) { m._arreter(); });
      natifs.forEach(function (a) {
        try { if (!a.paused) { a.pause(); a.dispatchEvent(new Event('ended')); } } catch (e) {}
      });
      try { if (ctx && ctx.state === 'running') ctx.suspend(); } catch (e) {}
    }
    function reveil() {
      try { if (ctx && ctx.state === 'suspended') ctx.resume(); } catch (e) {}
      musiques.forEach(function (m) { if (m._veut) m._demarrer(); });
    }
    doc.addEventListener('visibilitychange', function () { if (doc.hidden) veille(); else reveil(); });
    window.addEventListener('pagehide', veille);
    window.addEventListener('pageshow', function () { if (!doc.hidden) reveil(); });
  })();
})();


/* GameOnline - solde et matchs gardés en mémoire pour que la page suivante s'affiche tout de suite avec les bons chiffres.
   Toute page qui apprend le nouveau solde (pari, gain, aviator...) le note ; le tableau le lit dès son ouverture. */
(function () {
  'use strict';
  if (window.__goSolde) return; window.__goSolde = true;
  var CLE = 'go_solde', CLE_FOOT = 'go_foot_cache';
  function jeton() { try { return localStorage.getItem('gameonline_token') || ''; } catch (e) { return ''; } }
  function noter(p) {
    p = Number(p); if (!isFinite(p) || p < 0) return;
    try { localStorage.setItem(CLE, JSON.stringify({ k: jeton(), p: p, t: Date.now() })); } catch (e) {}
  }
  window.goSolde = {
    noter: noter,
    lire: function () {
      try { var o = JSON.parse(localStorage.getItem(CLE) || 'null'); return o && o.k === jeton() && isFinite(o.p) ? o : null; } catch (e) { return null; }
    },
    matchs: function () {
      try { var o = JSON.parse(localStorage.getItem(CLE_FOOT) || 'null'); return o && Array.isArray(o.m) && Date.now() - o.t < 6 * 3600e3 ? o : null; } catch (e) { return null; }
    }
  };
  var natif = window.fetch;
  if (typeof natif !== 'function') return;
  window.fetch = function (input) {
    var p = natif.apply(this, arguments);
    try {
      var u = typeof input === 'string' ? input : (input && input.url) || '';
      if (u.indexOf('/api/') > -1) {
        p.then(function (r) {
          if (!r || !r.ok) return;
          var c; try { c = r.clone(); } catch (e) { return; }
          c.json().then(function (d) {
            if (!d || d.offline || d.success === false) return;
            if (u.indexOf('/api/player/balance') > -1) {
              var v = d.points != null ? d.points : d.balance != null ? d.balance : d.solde != null ? d.solde : (d.player ? (d.player.points != null ? d.player.points : d.player.balance) : null);
              if (v != null) noter(v);
            } else if (d.wallet && typeof d.wallet.points === 'number') {
              noter(d.wallet.points);
            } else if (u.indexOf('/api/player/') > -1 && typeof d.points === 'number') {
              noter(d.points);
            }
            if (u.indexOf('/api/foot/matches') > -1 && Array.isArray(d.matches)) {
              try { localStorage.setItem(CLE_FOOT, JSON.stringify({ t: Date.now(), m: d.matches, day: d.day })); } catch (e) {}
            }
          }).catch(function () {});
        }, function () {});
      }
    } catch (e) {}
    return p;
  };
  /* Préchauffage : depuis les autres pages, on prépare discrètement les matchs du tableau */
  var page = location.pathname.toLowerCase();
  if (page.indexOf('tableau') < 0 && page.indexOf('login') < 0 && page.indexOf('inscription') < 0 && jeton()) {
    setTimeout(function () { try { natif('/api/foot/matches').then(function (r) { return r.ok ? r.clone().json() : null; }).then(function (d) { if (d && Array.isArray(d.matches)) localStorage.setItem(CLE_FOOT, JSON.stringify({ t: Date.now(), m: d.matches, day: d.day })); }).catch(function () {}); } catch (e) {} }, 5000);
  }
})();

;(function(){var s=document.createElement('script');s.src='/duel-ami.js';document.head.appendChild(s);
  /* ---------- Affiche de lancement (pop-up avec croix, envoyée depuis le dashboard) ---------- */
  try {
    var __s = document.createElement('script'); __s.src = '/affiche.js'; __s.async = true;
    document.head.appendChild(__s);
  } catch (e) {}
})();

/* Affichage : la monnaie s'écrit CDF (1 point = 1 CDF). Seul le texte visible change. */
(function () {
  'use strict';
  function cdf(s) {
    return String(s)
      .replace(/nombre de points/gi, function (m) { return m[0] === 'N' ? 'Montant en CDF' : 'montant en CDF'; })
      .replace(/(^|[^\w\/.-])(pts|points)(?![\w\/=-]|\.\w)/gi, '$1CDF')
      .replace(/(\d\s*)point(?![\wé-])/gi, '$1CDF');
  }
  window.goCDF = cdf;
  var ATTR = ['placeholder', 'title', 'aria-label'], NON = /^(SCRIPT|STYLE|TEXTAREA)$/;
  function texte(n) { if (n.parentNode && NON.test(n.parentNode.nodeName)) return; var v = cdf(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
  function voir(n) {
    if (n.nodeType === 3) return texte(n);
    if (n.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(n.nodeName)) return;
    ATTR.forEach(function (a) { var x = n.getAttribute(a); if (x && cdf(x) !== x) n.setAttribute(a, cdf(x)); });
    for (var c = n.firstChild; c; c = c.nextSibling) voir(c);
  }
  ['alert', 'confirm', 'prompt'].forEach(function (k) {
    var f = window[k]; if (f) window[k] = function (m, d) { return f.call(window, cdf(m == null ? '' : m), d); };
  });
  new MutationObserver(function (l) {
    l.forEach(function (m) {
      if (m.type === 'childList') [].forEach.call(m.addedNodes, voir);
      else if (m.type === 'characterData') texte(m.target);
      else voir(m.target);
    });
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTR });
  voir(document.documentElement);
})();

/* Bandeau des pages de jeu : mes points et la manche en cours */
(function () {
  var page = decodeURIComponent(location.pathname.split('/').pop()).toLowerCase();
  var ia = /^(jeu|jeu2|jeu3|morpion|morpion2|echecs|echecs2|puissance4|puissance42|billard)\.html$/.test(page);
  var tournoi = /tournoi\.html$/.test(page) && page !== 'tournoi.html';
  if ((!ia && !tournoi) || window.top !== window) return;
  function lire(s, k) { try { return window[s].getItem(k); } catch (e) { return null; } }
  function demarrer() {
    var token = new URLSearchParams(location.search).get('token') || lire('localStorage', 'gameonline_token');
    var cle = 'go_manche_' + page, manche = Number(lire('sessionStorage', cle) || 0) + 1, points = '…';
    var b = document.createElement('div');
    b.style.cssText = 'position:sticky;top:0;z-index:9999;display:flex;justify-content:center;gap:14px;padding:8px;background:#04120a;border-bottom:2px solid #19e060;color:#ffd21a;font:800 14px system-ui,sans-serif';
    function ecrire() { b.textContent = '🪙 ' + points + ' pts' + (ia ? '   •   Manche ' + manche : ''); try { sessionStorage.setItem(cle, manche); } catch (e) {} }
    function solde() { fetch('/api/player/profile?token=' + encodeURIComponent(token)).then(function (r) { return r.json(); }).then(function (r) { if (r.success) { points = r.points; ecrire(); } }).catch(function () {}); }
    document.body.insertBefore(b, document.body.firstChild); ecrire();
    if (token) { solde(); setInterval(solde, 15000); }
    document.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('button');
      if (ia && t && /rejouer|nouvelle|recommencer/i.test(t.textContent)) { manche++; ecrire(); }
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer); else demarrer();
})();

/* Sons des jeux : un son à chaque coup (du joueur ou de l'adversaire), puis victoire ou défaite */
(function () {
  var page = location.pathname.split('/').pop().toLowerCase();
  if (!/^(jeu|jeu2|jeu3|morpion|morpion2|morpiontournoi|echecs|echecs2|echecstournoi|puissance4|puissance42|puissance4tournoi|dametournoi|billard|billard-paris|billard-duel|billardtournoi)\.html$/.test(page)) return;
  var coup = /puissance4/.test(page) ? '27_power4_drop' : '20_board_move_soft', avant = null, fins = null, dernier = 0;
  function son(n) { try { if (localStorage.getItem('sonActif') === '0') return; var a = new Audio('/audio/' + n + '.wav'); a.volume = .8; var p = a.play(); if (p) p.catch(function () {}); } catch (e) {} }
  function plateau() {
    return Array.prototype.map.call(document.querySelectorAll('[class*=cell],[class*=case],[class*=square],[class*=piece],[class*=pion]'), function (c) { return c.className + c.textContent + c.childElementCount; }).join('|');
  }
  function compter(r) { return ((document.body.innerText || '').match(r) || []).length; }
  setInterval(function () {
    if (!document.body) return;
    var etat = plateau(), f = [compter(/victoire|as gagné|avez gagné|gagné !/gi), compter(/défaite|as perdu|avez perdu|perdu !/gi)];
    if (avant !== null && etat !== avant && Date.now() - dernier > 300) { dernier = Date.now(); son(coup); }
    if (fins) { if (f[0] > fins[0]) son('24_board_victory_long'); else if (f[1] > fins[1]) son('25_board_defeat_long'); }
    avant = etat; fins = f;
  }, 350);
  /* billard : bruit de queue au tir */
  var d = null;
  document.addEventListener('pointerdown', function (e) { d = e.target.tagName === 'CANVAS' ? [e.clientX, e.clientY] : null; }, true);
  document.addEventListener('pointerup', function (e) { if (d && Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 12) son('21_board_capture_heavy'); d = null; }, true);
})();

/* Adaptation aux écrans : téléphone, ordinateur, télévision + touches de la télécommande */
(function () {
  if (window.__goEcran) return; window.__goEcran = true;
  var st = document.createElement('style');
  st.textContent =
    '*,*::before,*::after{box-sizing:border-box}' +
    'img,video,iframe,canvas,svg{max-width:100%}' +
    'input,select,textarea{max-width:100%}' +
    'body{overflow-wrap:break-word;overflow-x:clip}' +
    '@media(max-width:600px){input,select,textarea{font-size:16px!important}table{display:block;overflow-x:auto}}' +
    (window.top === window ? '@media(min-width:1600px){html{zoom:1.2}}@media(min-width:2400px){html{zoom:1.6}}' : '') +
    '.go-tele :focus{outline:3px solid #ffd21a!important;outline-offset:2px}';
  (document.head || document.documentElement).appendChild(st);

  /* flèches : passer d’un bouton à l’autre ; OK/Entrée : valider */
  document.addEventListener('keydown', function (e) {
    var dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    var a = document.activeElement;
    if (e.key === 'Enter' && a && a.getAttribute('data-go-focus')) { e.preventDefault(); a.click(); return; }
    if (!dir || e.defaultPrevented || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
    var liste = Array.prototype.filter.call(document.querySelectorAll('a[href],button,input,select,[onclick],.go-card'), function (x) {
      var r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !x.disabled;
    });
    var o = a && a !== document.body ? a.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    var cx = o.left + o.width / 2, cy = o.top + o.height / 2, best = null, score = Infinity;
    liste.forEach(function (x) {
      if (x === a) return;
      var r = x.getBoundingClientRect(), dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
      var avant = dx * dir[0] + dy * dir[1], cote = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
      if (avant > 5 && avant + 2 * cote < score) { score = avant + 2 * cote; best = x; }
    });
    if (!best) return;
    e.preventDefault(); document.documentElement.classList.add('go-tele');
    if (!/^(A|BUTTON|INPUT|SELECT)$/.test(best.tagName)) { best.tabIndex = 0; best.setAttribute('data-go-focus', '1'); }
    best.focus(); best.scrollIntoView({ block: 'nearest' });
  });
})();

/* Mode jeu : plein écran, paysage en duel, aucun bouton. 2 touchers = sortir, 3 = rejouer (contre l’IA) */
(function () {
  if (window.top !== window || window.__goJeu) return; window.__goJeu = true;
  var page = decodeURIComponent(location.pathname.split('/').pop()).toLowerCase();
  var ia = /^(jeu|jeu2|jeu3|morpion|morpion2|echecs|echecs2|puissance4|puissance42|billard)\.html$/.test(page);
  var autre = /^(aviator|course|chevaux|loterie)\.html$/.test(page);
  var paris = page === 'billard-paris.html';
  var match = page === 'billard-duel.html' || /.tournoi\.html$/.test(page);
  function duelEnCours() { var b = document.getElementById('duelBox'); return !!(b && b.style.display === 'block' && b.querySelector('.gp-turn')); }
  function enJeu() { return ia || autre || paris || match || duelEnCours(); }
  var st = document.createElement('style');
  st.textContent = 'body.go-jeu [data-go-cache],body.go-jeu [data-go-haut],body.go-jeu #duelBox [data-a="quit"]{display:none!important}' +
    '@media(orientation:landscape){body.go-jeu #duelBox .dx-top{display:none}body.go-jeu #duelBox .dx-av{width:26px;height:26px;font-size:11px}body.go-jeu #duelBox .dx-vs~* {margin-top:0}}';
  (document.head || document.documentElement).appendChild(st);
  function pleinEcran() {
    var d = document.documentElement, f = d.requestFullscreen || d.webkitRequestFullscreen;
    function paysage() { if ((match || duelEnCours()) && screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {}); }
    if (!document.fullscreenElement && f) { var p = f.call(d); if (p && p.then) p.then(paysage).catch(function () {}); } else paysage();
  }
  var bulle = null, minuteur;
  function message(t) {
    if (!bulle) { bulle = document.createElement('div'); bulle.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483000;pointer-events:none;background:rgba(0,0,0,.45);color:rgba(255,255,255,.65);padding:8px 14px;border-radius:20px;font:13px system-ui;text-align:center;transition:opacity .3s'; document.body.appendChild(bulle); }
    bulle.textContent = t; bulle.style.opacity = 1; clearTimeout(minuteur); minuteur = setTimeout(function () { bulle.style.opacity = 0; }, 2000);
  }
  var aide = ia ? 'Cliquez 2 fois pour sortir et 3 fois pour rejouer' : 'Cliquez 2 fois dans l’écran pour sortir';
  var inactif, nb = 0, dernier = 0, x0 = 0, y0 = 0, attente, confirmer = 0;
  function relancer() { clearTimeout(inactif); inactif = setTimeout(function () { if (enJeu()) message(aide); relancer(); }, 4000); }
  function bouton(r) { return Array.prototype.filter.call(document.querySelectorAll('button,a'), function (b) { return r.test(b.textContent); })[0]; }
  function sortir() {
    if (duelEnCours()) {
      /* quitter un duel = abandonner : on demande une confirmation */
      if (Date.now() > confirmer) { confirmer = Date.now() + 5000; message('Sortir = abandonner le duel. Cliquez encore 2 fois pour confirmer'); return; }
      var q = document.querySelector('#duelBox [data-a="quit"]'); if (q) { q.click(); q.click(); setTimeout(function () { location.href = '/tableau.html'; }, 700); return; }
    }
    location.href = paris || (autre && /paris\.html/i.test(document.referrer)) ? '/Paris.html' : '/tableau.html';
  }
  function rejouer() { var b = bouton(/rejouer|recommencer|nouvelle partie/i); if (b) b.click(); else location.reload(); }
  var bx = 0, by = 0;
  document.addEventListener('pointerdown', function (e) { bx = e.clientX; by = e.clientY; }, true);
  document.addEventListener('pointerup', function (e) {
    relancer();
    if (!enJeu() || (e.target.closest && e.target.closest('button,a,input,select,textarea,form'))) return;
    pleinEcran();
    if (Math.hypot(e.clientX - bx, e.clientY - by) > 12) { nb = 0; return; }
    var t = Date.now(), proche = t - dernier < 350 && Math.hypot(e.clientX - x0, e.clientY - y0) < 30;
    nb = proche ? nb + 1 : 1; dernier = t; x0 = e.clientX; y0 = e.clientY; clearTimeout(attente);
    if (nb >= 2) attente = setTimeout(function () { var n = nb; nb = 0; if (n >= 3 && ia) rejouer(); else sortir(); }, 380);
  }, true);
  setInterval(function () {
    if (!document.body) return;
    var jeu = enJeu(); document.body.classList.toggle('go-jeu', jeu);
    if (jeu) Array.prototype.forEach.call(document.querySelectorAll('button,a'), function (b) {
      if (/retour|rejouer|abandonner|quitter|recommencer|nouvelle partie/i.test(b.textContent + ' ' + (b.getAttribute('aria-label') || ''))) b.setAttribute('data-go-cache', '1');
    });
  }, 500);
  /* plateau seul à l’écran ; le haut revient après 7 secondes d’inactivité */
  function plateauDuJeu() {
    if (duelEnCours()) { var m = document.querySelector('#duelBox .dx-msg'); return m && m.previousElementSibling; }
    return document.querySelector('#tjBoard canvas, canvas#c') || document.getElementById('plateau') || document.querySelector('#tjBoard > :last-child');
  }
  var chrono = null, sansToucher = Date.now(), debut = Date.now();
  document.addEventListener('pointerdown', function () { sansToucher = Date.now(); if (chrono) chrono.style.opacity = 0; }, true);
  /* inactivité : pas de menu, seulement les minutes, discrètes comme le message de sortie */
  function minutes() {
    if (!document.body) return;
    if (!enJeu() || Date.now() - sansToucher < 7000) { if (chrono) chrono.style.opacity = 0; return; }
    if (!chrono) { chrono = document.createElement('div'); chrono.style.cssText = 'position:fixed;left:50%;top:calc(6px + env(safe-area-inset-top));transform:translateX(-50%);z-index:2147483000;pointer-events:none;background:rgba(0,0,0,.45);color:rgba(255,255,255,.65);padding:6px 14px;border-radius:20px;font:13px system-ui;transition:opacity .3s'; document.body.appendChild(chrono); }
    /* duel ou tournoi : le temps restant du tour ; sinon le temps de jeu */
    var src = duelEnCours() ? document.getElementById('duelT') : document.getElementById('tjChrono');
    var t = src && (src.textContent.match(/\d+:\d\d/) || [])[0];
    if (!t) { var s = Math.floor((Date.now() - debut) / 1000); t = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
    chrono.textContent = '⏱ ' + t; chrono.style.opacity = 1;
  }
  setInterval(minutes, 1000);
  function utile(x) {
    if (/^(SCRIPT|STYLE)$/.test(x.tagName) || x === chrono || /over|fin|modal|result/i.test(x.id) || getComputedStyle(x).position === 'fixed') return true;
    if (x.querySelector('input,select,form') || x.querySelector('button:not([data-go-cache]):not([data-a="quit"])')) return true;
    return /gagn|perdu|égalité|victoire|défaite/i.test(x.textContent) || (x.classList.contains('dx-msg') && x.textContent.trim() !== '');
  }
  function ajuster() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-go-haut]'), function (x) { x.removeAttribute('data-go-haut'); });
    if (!enJeu()) return;
    var el = plateauDuJeu(); if (!el) return;
    var menus = [];
    for (var n = el; n && n !== document.body && n.id !== 'duelBox'; n = n.parentElement) {
      for (var x = n.previousElementSibling; x; x = x.previousElementSibling) if (!utile(x)) { menus.unshift(x); }
      for (var y = n.nextElementSibling; y; y = y.nextElementSibling) if (!utile(y)) y.setAttribute('data-go-haut', 'bas');
    }
    menus.forEach(function (x) { x.setAttribute('data-go-haut', 'haut'); });
    /* le plateau prend toute la place libre : largeur de l'écran, hauteur moins ce qui reste affiché autour */
    var autour = 0;
    function hauteur(x) {
      var c = getComputedStyle(x);
      if (c.display === 'none' || c.position === 'fixed' || c.position === 'absolute' || /^(SCRIPT|STYLE)$/.test(x.tagName)) return 0;
      return x.offsetHeight + (parseFloat(c.marginTop) || 0) + (parseFloat(c.marginBottom) || 0);
    }
    for (var m = el; m && m !== document.body && m.id !== 'duelBox'; m = m.parentElement) {
      for (var a = m.previousElementSibling; a; a = a.previousElementSibling) autour += hauteur(a);
      for (var z = m.nextElementSibling; z; z = z.nextElementSibling) autour += hauteur(z);
    }
    var bs = getComputedStyle(document.body);
    if (!duelEnCours()) autour += (parseFloat(bs.paddingTop) || 0) + (parseFloat(bs.paddingBottom) || 0);
    var echelle = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    var vw = document.documentElement.clientWidth, vh = window.innerHeight / echelle;
    if (vw > window.innerWidth / echelle) vw = window.innerWidth / echelle;
    var W = vw * .96, H = Math.max(vh * .5, vh - autour - 24);
    el.style.marginLeft = el.style.marginRight = 'auto';
    el.style.flexShrink = '0';
    if (el.tagName === 'CANVAS') { el.style.maxWidth = 'none'; el.style.width = Math.min(W, (H - 24) * el.width / el.height + 24) + 'px'; el.style.height = 'auto'; }
    else {
      el.style.zoom = ''; el.style.left = '';
      /* plateaux de duel et de tournoi : taille de base fixe, puis agrandie ou réduite d’un bloc */
      if (el.classList.contains('gp')) { el.style.width = '470px'; el.style.maxWidth = 'none'; }
      var w = el.offsetWidth, h = el.offsetHeight;
      if (w && h) el.style.zoom = Math.max(.25, Math.min(3, W / w, H / h));
    }
    /* toujours centré : aucun bord ne sort de l'écran */
    el.style.position = 'relative'; el.style.left = '';
    var r = el.getBoundingClientRect(), z2 = (parseFloat(el.style.zoom) || 1) * echelle;
    el.style.left = (document.documentElement.getBoundingClientRect().width - r.width) / 2 - r.left + 'px';
    var reste = el.getBoundingClientRect().left - (document.documentElement.getBoundingClientRect().width - r.width) / 2;
    if (Math.abs(reste) > 2) el.style.left = (parseFloat(el.style.left) / z2) + 'px';
  }
  setInterval(ajuster, 500); window.addEventListener('resize', ajuster);
  setTimeout(function () { if (enJeu()) message('Touchez l’écran pour le plein écran'); }, 800);
  setInterval(function () { if ((match || duelEnCours()) && window.innerHeight > window.innerWidth) message('Tournez votre téléphone en paysage'); }, 8000);
  relancer();
})();
