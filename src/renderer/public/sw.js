self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#71717a;font:15px -apple-system,system-ui,sans-serif">vide is offline. Check that your Mac is awake.</body>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
    )
  )
})

self.addEventListener('push', (event) => {
  const { scope, alert } = event.data?.json() || {}
  const body =
    alert === 'input'
      ? 'A task needs your input.'
      : alert === 'finished'
        ? 'A worker run ended.'
        : 'A task needs review.'
  event.waitUntil(
    self.registration.showNotification('Vide Chat', {
      body,
      data: { scope },
      icon: 'icon-192.png',
      tag: 'vide-' + scope + '-' + alert
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const scope = event.notification.data?.scope
  if (typeof scope !== 'string' || !/^[\w-]+$/.test(scope)) return
  event.waitUntil(
    (async () => {
      const base = self.registration.scope
      const windows = await self.clients.matchAll({ type: 'window' })
      const existing = windows.find((client) => client.url.startsWith(base))
      if (existing) {
        existing.postMessage({ type: 'open-chat', scope })
        await existing.focus()
      } else await self.clients.openWindow(base + '#chat=' + scope)
    })()
  )
})
