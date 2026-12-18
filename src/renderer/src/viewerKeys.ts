import { base64, curve, signature, type Identity } from '../../shared/pairing'

let database: Promise<IDBDatabase> | undefined
function openStore() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('vide-devices', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('keys')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  }))
}

// Atomic get-or-add keeps simultaneous tabs on the same non-exportable key.
async function entry<T>(name: string, initial?: T): Promise<T | undefined> {
  const db = await openStore()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', initial ? 'readwrite' : 'readonly')
    const store = tx.objectStore('keys')
    const req = store.get(name)
    req.onsuccess = () => {
      if (initial && !req.result) store.add(initial, name)
    }
    tx.oncomplete = () => resolve(req.result ?? initial)
    tx.onabort = () => reject(tx.error)
  })
}

export async function viewerKeys(id: string): Promise<Identity> {
  const pair =
    (await entry<CryptoKeyPair>(id)) ??
    (await entry(id, await crypto.subtle.generateKey(curve, false, ['sign', 'verify'])))
  if (!pair) throw new Error('Missing device identity')
  return {
    key: base64(await crypto.subtle.exportKey('raw', pair.publicKey)),
    sign: (data) => crypto.subtle.sign(signature, pair.privateKey, data),
    pin: (peer) => entry<string>(id + '/' + peer),
    async remember(peer, key) {
      if ((await entry(id + '/' + peer, key)) !== key) throw new Error('Key changed')
    }
  }
}
