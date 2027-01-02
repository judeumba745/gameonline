/* GameOnline - service worker v4
   - l'application s'ouvre toujours (même sans internet, même si le serveur dort) grâce aux pages gardées en cache
   - les données (matchs, points, paris...) sont gardées : on voit la dernière version connue hors connexion
   - dès que le réseau revient, tout est remis à jour par les pages */
const V = 'v29';
const CACHE_STATIC = 'gameonline-static--billard18' + V;
const CACHE_PAGES  = 'gameonline-pages--billard18' + V;
const CACHE_API    = 'gameonline-api--billard18' + V;
const GARDER = [CACHE_STATIC, CACHE_PAGES, CACHE_API];

const PAGES = [
  '/', '/index.html', '/login.html', '/inscription.html', '/tableau.html', '/Paris.html', '/Paris2.html',
  '/aviator.html', '/Chevaux.html', '/course.html', '/programme.html', '/tournoi.html', '/mode.html',
  '/loterie.html', '/aide.html', '/dashboard.html', '/match.html',
  '/jeu.html', '/jeu2.html', '/jeu3.html', '/morpion.html', '/morpion2.html',
  '/puissance4.html', '/puissance42.html', '/echecs.html', '/echecs2.html',
  '/dametournoi.html', '/morpiontournoi.html', '/puissance4tournoi.html', '/%C3%A9chectournoi.html',
  '/billard.html', '/offline.html'
];
const FICHIERS = [
  '/go-shell.js', '/retrait-suivi.js', '/magic.js', '/phone-rules.js', '/manifest.json', '/dashboard.webmanifest', '/retour.js', '/icon-192.png', '/icon-512.png', '/splash.jpg', '/pwa.js', '/duel-ami.js', '/parrain.js', '/plateau-go.js', '/tournoi-jeu.js',
  '/style.css', '/style2.css', '/theme-go.css', '/affiche.js', '/tournoi-jeu.js', '/plateau-go.js', '/db.js', '/jeu.js', '/morpion.js', '/puissance.js', '/echecs.js',
  '/socket.io/socket.io.js'
];

/* Les pages sont rangées sous une clé en minuscules et sans ?paramètres :
   le serveur accepte Paris.html = paris.html, le cache doit faire pareil. */
function clePage(url) {
  const u = new URL(url, self.location.origin);
  let p = u.pathname.toLowerCase();
  if (p === '/') p = '/index.html';
  return u.origin + p;
}
const REPLI = () => new Response(
  '<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>GameOnline</title></head><body style="margin:0;background:#04210d;color:#fff;font-family:sans-serif;display:flex;' +
  'align-items:center;justify-content:center;min-height:100vh;text-align:center"><div><h2>Mode hors connexion</h2>' +
  '<p>Connexion en attente...</p><button onclick="location.reload()" style="padding:12px 22px;border:0;border-radius:12px;' +
  'background:#19e060;font-weight:700">Réessayer</button></div></body></html>',
  { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const pages = await caches.open(CACHE_PAGES);
    const stat = await caches.open(CACHE_STATIC);
    /* un fichier manquant ne doit jamais empêcher l'installation */
    await Promise.all(PAGES.map(async f => {
      try { const r = await fetch(f, { cache: 'no-store' }); if (r.ok) await pages.put(clePage(f), r); } catch (err) {}
    }));
    await Promise.all(FICHIERS.map(f => stat.add(f).catch(() => null)));
  })());
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => GARDER.includes(k) ? null : caches.delete(k)));
    await self.clients.claim();
  })());
});

/* réseau avec délai maximum : si le serveur dort ou si la connexion est mauvaise, on passe au cache */
function reseau(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(r => { clearTimeout(t); resolve(r); }, err => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* ----- temps réel ----- */
  if (url.pathname.startsWith('/socket.io/')) {
    if (url.pathname === '/socket.io/socket.io.js') {
      e.respondWith(caches.match('/socket.io/socket.io.js').then(c => c || fetch(req).then(r => {
        if (r.ok) { const cp = r.clone(); caches.open(CACHE_STATIC).then(ca => ca.put('/socket.io/socket.io.js', cp)); }
        return r;
      })).catch(() => new Response('window.io=window.io||function(){return {on:function(){},emit:function(){},connected:false,disconnect:function(){}}};',
        { headers: { 'Content-Type': 'application/javascript' } })));
    }
    return; /* le reste du temps réel passe directement par le réseau */
  }

  /* ----- API : réseau d'abord, dernière réponse connue si hors connexion ----- */
  if (url.pathname.startsWith('/api/')) {
    e.respondWith((async () => {
      try {
        const r = await reseau(req, 8000);
        if (r.ok && !url.pathname.startsWith('/api/push/')) {
          const cp = r.clone(); caches.open(CACHE_API).then(c => c.put(req, cp));
        }
        return r;
      } catch (err) {
        const c = await caches.match(req, { cacheName: CACHE_API });
        if (c) return c;
        return new Response(JSON.stringify({ success: false, error: 'offline', offline: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    })());
    return;
  }

  /* ----- pages : le réseau d'abord (toujours la version à jour = plus de vieux style qui s'affiche avant le nouveau),
           la copie gardée seulement si le réseau est trop lent ou coupé ----- */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cle = clePage(req.url);
      const pages = await caches.open(CACHE_PAGES);
      try {
        const demande = fetch(new Request(req, { cache: 'no-cache' }));
        /* même arrivée en retard, la nouvelle page remplace l'ancienne copie */
        e.waitUntil(demande.then(x => x.ok ? pages.put(cle, x.clone()) : null).catch(() => null));
        const r = (await new Promise((ok, non) => { const t = setTimeout(() => non(new Error('timeout')), 3500); demande.then(x => { clearTimeout(t); ok(x.clone()); }, err => { clearTimeout(t); non(err); }); }));
        return r;
      } catch (err) {
        const copie = await pages.match(cle);
        if (copie) return copie;
        return (await pages.match(self.location.origin + '/index.html')) ||
               (await caches.match('/offline.html')) ||
               REPLI();
      }
    })());
    return;
  }

  /* ----- fichiers : css/js = réseau d'abord (version à jour), images/polices = cache d'abord ----- */
  if (url.pathname.startsWith('/audio/')) return; /* gros fichiers son : réseau direct */
  const code = /\.(css|js|json|webmanifest|html)$/i.test(url.pathname);
  if (code) {
    e.respondWith((async () => {
      try {
        const r = await reseau(new Request(req, { cache: 'no-cache' }), 3500);
        if (r.ok) { const cp = r.clone(); caches.open(CACHE_STATIC).then(ca => ca.put(req, cp)); }
        return r;
      } catch (err) {
        const c = await caches.match(req);
        return c || new Response('', { status: 504 });
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.match(req);
    const maj = fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(CACHE_STATIC).then(ca => ca.put(req, cp)); }
      return r;
    });
    if (c) { maj.catch(() => {}); return c; }
    try { return await maj; } catch (err) { return new Response('', { status: 504 }); }
  })());
});

/* ===== NOTIFICATIONS PUSH (comme WhatsApp : même application fermée) ===== */
self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) { data = { body: e.data ? e.data.text() : '' }; }
  const title = data.title || 'GameOnline';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    requireInteraction: !!data.requireInteraction,
    vibrate: [200, 100, 200, 100, 400],
    data: { url: data.url || '/tableau.html' }
  };
  e.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || '/tableau.html', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if (c.url.split('#')[0] === target && 'focus' in c) return c.focus();
      }
      for (const c of list) {
        if ('navigate' in c && 'focus' in c) return c.navigate(target).then(w => w && w.focus());
      }
      return self.clients.openWindow(target);
    })
  );
});
