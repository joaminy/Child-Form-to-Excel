/* 아동 정서검사 엑셀 입력 — 인터넷 없이도 작동하게 앱 파일을 기기에 보관하는 서비스 워커
 * 앱 파일만 보관합니다. 검사지·엑셀·응답은 다루지 않습니다. */
const BUILD = "2026.11.29 09:47 c9b9a789";
const CACHE = 'cfe-' + BUILD;
const FILES = ["./", "index.html", "manifest.webmanifest", "app.js", "omr.js", "xlsx.js", "pwa.js", "vendor/jszip.min.js", "vendor/pdfjs/pdf.min.js", "vendor/pdfjs/pdf.worker.min.js", "icons/apple-touch-icon.png", "icons/favicon-32.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png"];

self.addEventListener('install', e => {
  // 새 버전 파일을 브라우저 캐시를 거치지 않고 받아 한꺼번에 보관
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('cfe-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(caches.match(req, { ignoreSearch: true, cacheName: CACHE })
      .then(r => r || caches.match('index.html', { cacheName: CACHE }))
      .then(r => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true, cacheName: CACHE }).then(r => r || fetch(req)));
});
