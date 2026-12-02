let files;
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  event.waitUntil((async () => {
    try {
      const { key, payload } = event.data;
      const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: payload.slice(16, 28) }, key, payload.slice(28));
      files = JSON.parse(new TextDecoder().decode(data));
      event.ports[0].postMessage(true);
    } catch {
      event.ports[0].postMessage(false);
    }
  })());
});

const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', xml: 'application/xml', txt: 'text/plain' };
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (!files || url.origin !== self.location.origin || event.request.method !== 'GET') return;
  const route = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  if (!Object.hasOwn(files, route)) return;
  const bytes = Uint8Array.from(atob(files[route]), char => char.charCodeAt(0));
  event.respondWith(new Response(bytes, { headers: {
    'Content-Type': types[route.split('.').pop()] || 'application/octet-stream',
    'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer'
  } }));
});
