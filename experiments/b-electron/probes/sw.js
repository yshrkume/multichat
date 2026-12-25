self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
const report = (event, o) => fetch('/report', { method: 'POST', body: JSON.stringify({ event, from: 'sw', ...o }) })
self.addEventListener('message', (e) => e.waitUntil((async () => {
  let error = null
  try { await self.registration.showNotification(`sw #${e.data.id}`, { tag: String(e.data.id), body: 'service worker' }) } catch (x) { error = String(x) }
  await report('sw-show', { id: e.data.id, error })
})()))
self.addEventListener('notificationclick', (e) => e.waitUntil(report('sw-click', { tag: e.notification.tag })))
