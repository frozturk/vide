import { app, safeStorage, shell } from 'electron'
import { createHash, randomBytes } from 'crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import { join } from 'path'
import type { WebInfo } from '../shared/types'
import { connectRelay, type RelayIdentity } from './relay'
import { makeKeys } from './deviceKeys'
import { runtimeStateFile } from './runtime'

let info: WebInfo = { state: 'disconnected' }
let active: RelayIdentity | undefined
let disconnect: (() => void) | undefined
let pending: { controller: AbortController; identity?: RelayIdentity } | undefined
const file = () => join(app.getPath('userData'), runtimeStateFile('relay-v3'))
export const webInfo = (): WebInfo => info

export function relayOrigin(input: string): string {
  let url
  try {
    url = new URL(input)
  } catch {
    throw new Error('Enter your HTTPS relay URL.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use an HTTPS relay address without a path.')
  }
  return url.origin
}

async function requireEncryption() {
  if (
    !(await safeStorage.isAsyncEncryptionAvailable()) ||
    (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
  ) {
    throw new Error('Unlock or enable your OS key store before enrolling.')
  }
}

function persist(encrypted: Buffer | null) {
  const path = file()
  writeFileSync(path + '.tmp', JSON.stringify({ encrypted: encrypted?.toString('base64') }), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}

function start(identity: RelayIdentity) {
  active = identity
  disconnect = connectRelay(identity, (state) => {
    info =
      state === 'incompatible'
        ? {
            state: 'error',
            base: identity.base,
            id: identity.id,
            error: 'Vide and the Worker use different protocols. Update both and restart Vide.'
          }
        : { state, base: identity.base, id: identity.id }
  })
}

export async function restoreEnrollment() {
  if (!existsSync(file())) return
  try {
    const { encrypted } = JSON.parse(readFileSync(file(), 'utf8'))
    if (!encrypted) return
    info = { state: 'loading' }
    await requireEncryption()
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))
    const saved: RelayIdentity = JSON.parse(result)
    if (
      !saved.key ||
      !saved.privateKey ||
      relayOrigin(saved.base) !== saved.base ||
      !/^[a-f0-9]{32}$/.test(saved.id) ||
      !/^[a-f0-9]{64}$/.test(saved.secret)
    )
      throw new Error()
    if (shouldReEncrypt) persist(await safeStorage.encryptStringAsync(result))
    start(saved)
  } catch {
    info = { state: 'error', error: 'Could not unlock this device. Check your OS key store and restart Vide.' }
  }
}

export function stopRelay() {
  pending?.controller.abort()
  pending = undefined
  disconnect?.()
  disconnect = undefined
  active = undefined
  info = { state: 'disconnected' }
}

const header = (identity: RelayIdentity) => ({ authorization: 'Bearer ' + identity.id + '.' + identity.secret })

export async function leaveRelay() {
  const identity = active ?? pending?.identity
  if (identity && info.state !== 'revoked') {
    const res = await fetch(identity.base + '/api/leave', {
      method: 'POST',
      headers: header(identity),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    })
    if (![204, 401].includes(res.status)) throw new Error('Could not revoke the device. Try again when online.')
  }
  stopRelay()
  persist(null)
  return info
}

export async function enrollDesktop(input: string) {
  const base = relayOrigin(input)
  if (pending || active || info.state === 'loading') throw new Error('Already connected or enrolling.')
  const controller = new AbortController()
  pending = { controller }
  const { signal } = controller
  try {
    await requireEncryption()
    const secret = randomBytes(32).toString('hex')
    const hash = createHash('sha256').update(secret).digest('hex')
    const res = await fetch(base + '/api/start', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: hostname().replace(/\.local$/, ''), hash })
    })
    if (!res.ok) throw new Error('Check the relay address and enrollment configuration.')
    const { id, code } = (await res.json()) as { id: string; code: string }
    if (!/^[a-f0-9]{32}$/.test(id) || !/^[A-F0-9]{8}$/.test(code)) throw new Error('Invalid enrollment response.')
    const identity = { base, id, secret, ...(await makeKeys()) }
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(identity))
    signal.throwIfAborted()
    pending.identity = identity
    const expires = Date.now() + 300000
    info = { state: 'pending', base, id, code }
    await shell.openExternal(base + '/activate#' + id)
    const poll = async () => {
      if (signal.aborted) return
      if (Date.now() >= expires) {
        pending = undefined
        info = { state: 'error', error: 'Enrollment expired. Start again.' }
        return
      }
      const response = await fetch(base + '/api/status', {
        headers: header(identity),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
      }).catch(() => null)
      if (signal.aborted) return
      if (response?.status === 401) {
        pending = undefined
        info = { state: 'error', error: 'Enrollment is no longer valid. Start again.' }
        return
      }
      if (response?.status !== 204) {
        setTimeout(poll, 2000)
        return
      }
      pending = undefined
      try {
        persist(encrypted)
        start(identity)
      } catch {
        info = { state: 'error', error: 'Could not save this device. Remove it on the relay and retry.' }
      }
    }
    void poll()
    return info
  } catch (e) {
    if (pending?.controller === controller) {
      pending = undefined
      info = { state: 'disconnected' }
    }
    throw e
  }
}
