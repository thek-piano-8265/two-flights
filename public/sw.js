// Runs when no page is open: shows the alert that says it is your turn, sends taps that were made
// without signal, and lets the board open in a stairwell where there is none.
const SHELL = 'shell-v2'

self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.add('/')).then(() => self.skipWaiting())) })
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim()))
})
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin) return
  if (e.request.mode === 'navigate') {
    // Network first. With no answer in four seconds, or none at all, the saved page.
    e.respondWith((async () => {
      const saved = () => caches.match('/')
      const net = fetch(e.request).then(async r => { if (r.ok) (await caches.open(SHELL)).put('/', r.clone()); return r })
      const slow = new Promise(f => setTimeout(f, 4000)).then(saved)
      return Promise.race([net, slow.then(r => r ?? net)]).catch(async () => (await saved()) ?? Response.error())
    })())
  } else if (u.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(e.request).then(hit => hit ?? fetch(e.request).then(async r => { if (r.ok) (await caches.open(SHELL)).put(e.request, r.clone()); return r })))
  }
})

// ---- the same small database as src/lib/store.ts
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('two-flights', 1)
  r.onupgradeneeded = () => { r.result.createObjectStore('taps', { keyPath: 'id', autoIncrement: true }); r.result.createObjectStore('about') }
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error)
})
const use = async (store, mode, f) => {
  const db = await open()
  try { return await new Promise((ok, no) => { const r = f(db.transaction(store, mode).objectStore(store)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) }) }
  finally { db.close() }
}
const call = async (fn, args) => {
  const a = await use('about', 'readonly', s => s.get('backend'))
  const r = await fetch(`${a.url}/rest/rpc/${fn}`, { method: 'POST', headers: { apikey: a.key, 'content-type': 'application/json' }, body: JSON.stringify(args) })
  if (r.status >= 500 || r.status === 429) throw new Error('later')
  if (a.bell) await fetch(a.bell, { method: 'POST', body: args.p_code }).catch(() => {})
  return r.ok
}

self.addEventListener('sync', e => {
  if (e.tag === 'taps') e.waitUntil((async () => {
    for (const t of await use('taps', 'readonly', s => s.getAll())) { await call(t.fn, t.args); await use('taps', 'readwrite', s => s.delete(t.id)) }
  })())
})

self.addEventListener('push', e => {
  const n = e.data.json(), called = n.kind === 'turn' || n.kind === 'again'
  e.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    pages.forEach(p => p.postMessage({ look: n.code }))
    // One alert per board: "someone else has your turn" replaces "your turn" instead of piling up.
    await self.registration.showNotification(n.title, {
      body: n.body, tag: 'tf-' + n.code, renotify: true, lang: n.lang, icon: '/icon-192.png', badge: '/badge-96.png',
      requireInteraction: called, vibrate: called ? [300, 120, 300, 120, 500] : [200],
      actions: n.cant ? [{ action: 'cant', title: n.cant }] : [], data: { code: n.code, leg: n.leg },
    })
  })())
})

self.addEventListener('notificationclick', e => {
  const { code } = e.notification.data
  e.notification.close()
  e.waitUntil((async () => {
    if (e.action === 'cant') {
      // Said from the lock screen, without opening anything. The relay is worked out again at once.
      const { me } = await use('about', 'readonly', s => s.get('backend')), args = { p_code: code, p_key: me, p_resting: true }
      await call('set_resting', args).catch(async () => { await use('taps', 'readwrite', s => s.add({ fn: 'set_resting', args })); await self.registration.sync?.register('taps') })
      return
    }
    const page = (await self.clients.matchAll({ type: 'window' })).find(p => new URL(p.url).pathname.toUpperCase().startsWith('/B/' + code))
    return page ? page.focus() : self.clients.openWindow('/b/' + code)
  })())
})
