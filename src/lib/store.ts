/**
 * Two small things this phone remembers in IndexedDB, because the service worker has to read them
 * when no page is open: how to reach the board, and taps that could not be sent yet.
 * public/sw.js opens the same database.
 */
export interface Tap { id?: number; fn: string; args: Record<string, unknown> }

const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('two-flights', 1)
  r.onupgradeneeded = () => { r.result.createObjectStore('taps', { keyPath: 'id', autoIncrement: true }); r.result.createObjectStore('about') }
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error)
})
async function use<T>(store: 'taps' | 'about', mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try { return await new Promise((ok, no) => { const r = f(db.transaction(store, mode).objectStore(store)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) }) }
  finally { db.close() }
}

let memory: Tap[] = [], next = 1                       // private windows without IndexedDB
export const saveTap = (t: Tap) => use('taps', 'readwrite', s => s.add(t)).then(() => {}, () => { memory.push({ ...t, id: next++ }) })
export const dropTap = (id: number) => use('taps', 'readwrite', s => s.delete(id)).then(() => {}, () => { memory = memory.filter(t => t.id !== id) })
export const savedTaps = () => use<Tap[]>('taps', 'readonly', s => s.getAll()).catch(() => memory)
export const tellWorker = (about: unknown) => use('about', 'readwrite', s => s.put(about, 'backend')).then(() => {}, () => {})
