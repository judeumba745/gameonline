/* GameOnline : installation de l'application (PWA) + notifications push du joueur */
(function () {
  'use strict';
  var deferred = null;
  var standalone = function () {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  };

  /* manifest + couleur de la barre */
  if (!document.querySelector('link[rel="manifest"]')) {
    var l = document.createElement('link'); l.rel = 'manifest'; l.href = '/manifest.json'; document.head.appendChild(l);
  }
  if (!document.querySelector('meta[name="theme-color"]')) {
    var m = document.createElement('meta'); m.name = 'theme-color'; m.content = '#000000'; document.head.appendChild(m);
  }

  /* service worker */
  var swPret = null;
  if ('serviceWorker' in navigator) {
    swPret = navigator.serviceWorker.register('/sw.js').then(function () { return navigator.serviceWorker.ready; }).catch(function () { return null; });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    document.dispatchEvent(new Event('go-install-dispo'));
  });
  window.addEventListener('appinstalled', function () {
    deferred = null; document.dispatchEvent(new Event('go-installe'));
  });

  function ios() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }

  /* ----- Notifications push ----- */
  function b64ToUint8(b64) {
    var pad = '='.repeat((4 - b64.length % 4) % 4);
    var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushPossible() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }

  async function sAbonner(urlServeur, corpsExtra, headersExtra) {
    var reg = await swPret;
    if (!reg) throw new Error('Service worker indisponible');
    var perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notifications refusées dans les réglages du téléphone');
    var k = await (await fetch('/api/push/key')).json();
    if (!k.success) throw new Error(k.error || 'Clé indisponible');
    var sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(k.key) });
    var r = await fetch(urlServeur, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headersExtra || {}),
      body: JSON.stringify(Object.assign({ subscription: sub.toJSON() }, corpsExtra || {}))
    });
    var d = await r.json();
    if (!d.success) throw new Error(d.error || 'Abonnement refusé');
    return true;
  }


  /* ----- Mode hors connexion : bannière + remise à jour dès que le réseau revient ----- */
  (function () {
    var bandeau = null;
    function montrer(on) {
      if (!document.body) return;
      if (on && !bandeau) {
        bandeau = document.createElement('div');
        bandeau.id = 'goHorsLigne';
        bandeau.textContent = '📴 Hors connexion — mise à jour automatique dès le retour du réseau';
        bandeau.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483000;background:#ffb800;color:#111;font:700 12px/1.3 sans-serif;text-align:center;padding:5px 8px;padding-top:calc(5px + env(safe-area-inset-top))';
        document.body.appendChild(bandeau);
      } else if (!on && bandeau) { bandeau.remove(); bandeau = null; }
    }
    function etat() { montrer(!navigator.onLine); }
    window.addEventListener('offline', etat);
    window.addEventListener('online', function () {
      etat();
      document.dispatchEvent(new Event('go-reconnecte'));
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', etat); else etat();
  })();

  window.GOPwa = {
    estInstalle: standalone,
    installDisponible: function () { return !!deferred; },
    estIOS: ios,
    /* lance l'installation ; renvoie 'ok' | 'refuse' | 'manuel' (pas de prompt natif : afficher les instructions) */
    installer: async function () {
      if (standalone()) return 'ok';
      if (deferred) {
        deferred.prompt();
        var c = await deferred.userChoice; deferred = null;
        return c && c.outcome === 'accepted' ? 'ok' : 'refuse';
      }
      return 'manuel';
    },
    pushPossible: pushPossible,
    pushActif: async function () {
      if (!pushPossible() || Notification.permission !== 'granted') return false;
      var reg = await swPret; if (!reg) return false;
      return !!(await reg.pushManager.getSubscription());
    },
    pushPermission: function () { return pushPossible() ? Notification.permission : 'unsupported'; },
    activerPush: function (token) { return sAbonner('/api/push/subscribe', { token: token }); },
    /* réabonne en silence si la permission est déjà accordée (garde le serveur à jour) */
    resync: async function (token) {
      try { if (pushPossible() && Notification.permission === 'granted' && token) await sAbonner('/api/push/subscribe', { token: token }); } catch (e) {}
    }
  };
})();
