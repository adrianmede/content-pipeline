const CACHE = 'content-pipeline-v4'
const FILES = [
  '/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-192-maskable.png',
  '/icon-512.png', '/icon-512-maskable.png', '/apple-touch-icon.png'
]

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    await cache.addAll(FILES.map(url => new Request(url, { cache: 'reload' })))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith('content-pipeline-') && key !== CACHE)
      .map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || !FILES.includes(url.pathname)) return
  // A closed tunnel must not present a stale, seemingly usable inbox.
  if (url.pathname === '/') return
  event.respondWith(caches.open(CACHE).then(cache => cache.match(request)).then(hit => hit || fetch(request)))
})
