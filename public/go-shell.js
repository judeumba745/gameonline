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
    P._niveau = function () { return this._muted ? 0 : this._vol; };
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
      var a = new Natif(url); natifs.push(a); return a;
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
    var __s = doc.createElement('script'); __s.src = '/affiche.js'; __s.async = true;
    (doc.head || root).appendChild(__s);
  } catch (e) {}
})();
