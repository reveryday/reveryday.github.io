const DB_NAME = 'private-blog-auth';
const STORE_NAME = 'keys';
const KEY_ID = 'material';

let files;
let currentVersion = '';
let unlockPromise;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadMaterial() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(KEY_ID);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function saveMaterial(material) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(material, KEY_ID);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function clearMaterial() {
  files = undefined;
  currentVersion = '';
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(KEY_ID);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch {}
}

function versionOf(response) {
  return [
    response.headers.get('etag') || '',
    response.headers.get('last-modified') || '',
    response.headers.get('content-length') || '',
  ].join('|');
}

async function decryptPayload(material, payload) {
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: payload.slice(0, 16), iterations: 600000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: payload.slice(16, 28) },
    key,
    payload.slice(28),
  );
  return JSON.parse(new TextDecoder().decode(data));
}

async function unlockWithMaterial(material, payload, version) {
  const decoded = await decryptPayload(material, payload);
  files = decoded;
  currentVersion = version || '';
  await saveMaterial(material);
  return true;
}

async function ensureUnlocked(forceRefresh = false) {
  if (files && !forceRefresh) return true;
  if (unlockPromise) return unlockPromise;

  unlockPromise = (async () => {
    try {
      const material = await loadMaterial();
      if (!material) return false;
      const response = await fetch('/blog.bin', { cache: forceRefresh ? 'no-store' : 'no-cache' });
      if (!response.ok) return Boolean(files);
      const nextVersion = versionOf(response);
      if (files && nextVersion && nextVersion === currentVersion) return true;
      const payload = await response.arrayBuffer();
      try {
        files = await decryptPayload(material, payload);
        currentVersion = nextVersion;
        return true;
      } catch {
        await clearMaterial();
        return false;
      }
    } catch {
      return Boolean(files);
    } finally {
      unlockPromise = undefined;
    }
  })();

  return unlockPromise;
}

async function checkForBundleUpdate() {
  if (!files || !currentVersion) return;
  try {
    const response = await fetch('/blog.bin', { method: 'HEAD', cache: 'no-cache' });
    if (!response.ok) return;
    const nextVersion = versionOf(response);
    if (nextVersion && nextVersion !== currentVersion) {
      await ensureUnlocked(true);
    }
  } catch {}
}

self.addEventListener('message', event => {
  event.waitUntil((async () => {
    const port = event.ports[0];
    try {
      const data = event.data || {};
      if (data.type === 'try-auto-unlock') {
        const ok = await ensureUnlocked();
        const route = decodeURIComponent((data.pathname || '/') === '/' ? '/index.html' : data.pathname);
        port.postMessage(Boolean(ok && files && Object.hasOwn(files, route)));
        return;
      }
      if (data.type === 'lock') {
        await clearMaterial();
        port.postMessage(true);
        return;
      }
      const { material, payload, version } = data;
      await unlockWithMaterial(material, payload, version);
      port.postMessage(true);
    } catch {
      port.postMessage(false);
    }
  })());
});

const types = {
  html: 'text/html; charset=utf-8',
  css: 'text/css',
  js: 'text/javascript',
  xml: 'application/xml',
  txt: 'text/plain',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon',
};

async function handleFetch(request, url) {
  if (request.mode === 'navigate' && url.searchParams.has('lock')) {
    await clearMaterial();
    return Response.redirect(new URL('/', self.location.origin), 302);
  }

  if (!files) {
    await ensureUnlocked();
  } else if (request.mode === 'navigate') {
    await checkForBundleUpdate();
  }

  const route = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  if (!files || !Object.hasOwn(files, route)) {
    return fetch(request);
  }

  const bytes = Uint8Array.from(atob(files[route]), char => char.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      'Content-Type': types[route.split('.').pop()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  if (url.pathname === '/blog.bin' || url.pathname === '/private-worker.js') return;
  event.respondWith(handleFetch(event.request, url));
});
