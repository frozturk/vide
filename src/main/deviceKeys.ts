import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { base64, curve, signature, type Identity } from '../shared/pairing'
import { runtimeStateFile } from './runtime'

export async function makeKeys() {
  const keys = await crypto.subtle.generateKey(curve, true, ['sign', 'verify'])
  return {
    key: base64(await crypto.subtle.exportKey('raw', keys.publicKey)),
    privateKey: base64(await crypto.subtle.exportKey('pkcs8', keys.privateKey))
  }
}

export function desktopKeys(id: string, keys: { key: string; privateKey: string }): Identity {
  const path = join(app.getPath('userData'), runtimeStateFile('pins-' + id))
  const pins: Record<string, string> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const privateKey = crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(keys.privateKey), (c) => c.charCodeAt(0)),
    curve,
    false,
    ['sign']
  )
  return {
    key: keys.key,
    sign: async (data) => crypto.subtle.sign(signature, await privateKey, data),
    pin: async (peer) => pins[peer],
    async remember(peer, key) {
      if (pins[peer] && pins[peer] !== key) throw new Error('Key changed')
      writeFileSync(path + '.tmp', JSON.stringify({ ...pins, [peer]: key }), { mode: 0o600 })
      renameSync(path + '.tmp', path)
      pins[peer] = key
    }
  }
}
