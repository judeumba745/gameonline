const CACHE_STATIC = 'gameonline-static-v3';
const CACHE_PAGES = 'gameonline-pages-v3';

const FILES_TO_CACHE = [
  '/offline.html',
  '/icon-192.png',
  '/icon-512.png'
];

// Installation (un fichier manquant ne doit jamais empêcher l'installation du service worker)
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_STATIC).then(cache =>
      Promise.all(FILES_TO_CACHE.map(f => cache.add(f).catch(() => null)))
    )
  );
  self.skipWaiting();
});

// Activation
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.map(key => {
        if (key !== CACHE_STATIC && key !== CACHE_PAGES) return caches.delete(key);
      }))
    )
  );
  self.clients.claim();
});

// Requêtes
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // API et temps réel : toujours le réseau
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) {
    e.respondWith(
      fetch(e.request).catch(() =>
        new Response(JSON.stringify({ error: 'offline' }), { headers: { 'Content-Type': 'application/json' } })
      )
    );
    return;
  }

  // Pages : réseau d'abord
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_PAGES).then(cache => cache.put(e.request, copy));
          return response;
        })
        .catch(async () =>
          (await caches.match(e.request)) || (await caches.match('/offline.html')) || (await caches.match('/index.html'))
        )
    );
    return;
  }

  // Autres fichiers : réseau d'abord (pour ne jamais rester sur une vieille version), cache en secours
  e.respondWith(
    fetch(e.request)
      .then(response => {
        if (response.ok && url.origin === location.origin && !url.pathname.startsWith('/audio/')) {
          const copy = response.clone();
          caches.open(CACHE_STATIC).then(cache => cache.put(e.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(e.request))
  );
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
