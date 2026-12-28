const CACHE_NAME = 'wb-pvz-app-v2.0.0'; // то же имя, что в loader.js

const PRECACHE = ['delivery.html', 'p.html', 'p2.html', 'p3.html', 'r2.html', 'r3.html', 'r4.html', 'returns.html',
    'styles.css', 'loader.js', 'attention.svg', 'logotype.png'];
const CDN = ['cdnjs.cloudflare.com', 'www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE_NAME).then((cache) =>
        Promise.all(PRECACHE.map((url) => cache.add(url).catch((e) => console.warn('SW: не закэширован', url, e))))));
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

// Сначала сеть (всегда свежие файлы), кэш — только если сети нет
self.addEventListener('fetch', (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || request.headers.has('range')) return;
    if (url.searchParams.has('wbping') || /\.mp3$/i.test(url.pathname)) return;
    const own = url.origin === self.location.origin;
    if (!own && !CDN.includes(url.hostname)) return;
    const navigate = request.mode === 'navigate';

    event.respondWith(
        fetch(request, own ? { cache: 'no-cache' } : undefined).then((response) => {
            if (response.ok || response.type === 'opaque') {
                const copy = response.clone();
                event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(request, copy)).catch(() => {}));
            }
            return response;
        }).catch(async () =>
            (await caches.match(request, { ignoreSearch: navigate })) ||
            (navigate && (await caches.match('delivery.html'))) ||
            Response.error())
    );
});
