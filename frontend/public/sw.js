// 앱 설치(PWA)용 서비스 워커. 화면 파일만 다루고 /api는 절대 손대지 않는다(업무 데이터는 항상 서버에서 새로 받는다).
// - 화면 이동(HTML): 먼저 서버에서 받고, 연결이 끊겼을 때만 보관해 둔 첫 화면을 보여 준다(배포하면 바로 새 화면).
// - /assets/*: 이름에 내용 해시가 붙어 바뀌지 않으므로 한 번 받으면 보관본을 쓴다.
// - 아이콘·manifest 등 나머지 같은 출처 파일: 서버 우선, 실패하면 보관본.
const CACHE = 'ttech-shell-v1'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add('/')).catch(() => {}).then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put('/', copy)) }
      return response
    }).catch(() => caches.match('/').then(cached => cached ?? Response.error())))
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then(cached => cached ?? fetch(request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(request, copy)) }
      return response
    })))
    return
  }

  event.respondWith(fetch(request).then(response => {
    if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(request, copy)) }
    return response
  }).catch(() => caches.match(request).then(cached => cached ?? Response.error())))
})
