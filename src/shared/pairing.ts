import { PROTOCOL } from './protocol'

export type Packet = { t: string; [key: string]: unknown }
export function parsePacket(value: unknown): Packet {
  if (!value || typeof value !== 'object' || !('t' in value) || typeof value.t !== 'string')
    throw new Error('Invalid packet')
  return { ...value, t: value.t }
}
export type Body = Packet | Uint8Array
interface Endpoint {
  id: string
  session: string
}
export interface Identity {
  key: string
  sign(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>
  pin(id: string): Promise<string | undefined>
  remember(id: string, key: string): Promise<void>
}
export const curve = { name: 'ECDSA', namedCurve: 'P-256' }
export const signature = { name: 'ECDSA', hash: 'SHA-256' }
const encode = (items: unknown[]) => new TextEncoder().encode(JSON.stringify(['vide', PROTOCOL, ...items]))
export const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const unbase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
const hash = (data: Uint8Array<ArrayBuffer>) => crypto.subtle.digest('SHA-256', data)
function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('Invalid peer proof')
}

type LinkStatus = 'connecting' | 'verifying' | 'waiting' | 'direct' | 'reconnecting' | 'failed' | 'changed' | 'rejected'
export interface LinkState {
  status: LinkStatus
  code?: string
  reason?: 'no-answer'
}
export interface PairOptions {
  local: Endpoint
  remote: Endpoint
  identity: Identity
  send(body: Body): void
  authenticated(): void
  state(state: LinkState): void
  receive(body: Body): void
  fail(reason: 'changed' | 'rejected'): void
}

// These records travel inside the open DTLS channel, never through signaling.
// Commit before revealing fresh randomness so a middleman cannot grind a
// matching short comparison code after learning our contribution.
export class Pairing {
  private stage = 'init'
  private work = Promise.resolve()
  private active = true
  private approved = false
  private accepted = false
  private peerKey = ''
  private code = ''
  private pin?: string
  private reveal: unknown[] = []
  private transcript: unknown[] = []
  private commitment = ''
  private remoteFingerprint = ''
  private queued = 0

  constructor(private options: PairOptions) {}

  private enqueue(task: () => Promise<void>) {
    if (!this.active) return
    if (++this.queued > 2048) return this.reject()
    this.work = this.work
      .then(async () => {
        --this.queued
        if (this.active) await task()
      })
      .catch(() => this.reject())
  }

  open(localFingerprint: string, remoteFingerprint: string) {
    this.enqueue(async () => {
      check(this.stage === 'init' && localFingerprint !== remoteFingerprint)
      const { identity, local, remote } = this.options
      this.pin = await identity.pin(remote.id)
      this.remoteFingerprint = remoteFingerprint
      this.reveal = [local.id, local.session, localFingerprint, identity.key, !!this.pin, crypto.randomUUID()]
      const digest = base64(await hash(encode(['commit', ...this.reveal])))
      this.stage = 'commit'
      this.emit({ t: 'commit', digest })
    })
  }

  receive(body: Body) {
    if (!this.active) return
    if (this.stage === 'direct') return this.options.receive(body)
    this.enqueue(async () => {
      if (this.stage === 'direct') return this.options.receive(body)
      if (body instanceof Uint8Array || !body || body.t !== this.stage) return this.reject()
      const { local, remote, identity } = this.options
      switch (this.stage) {
        case 'commit':
          check(typeof body.digest === 'string' && body.digest.length === 44)
          this.commitment = body.digest
          this.stage = 'reveal'
          this.emit({ t: 'reveal', key: identity.key, pinned: !!this.pin, nonce: this.reveal[5] })
          break
        case 'reveal': {
          const { key, pinned, nonce } = body
          check(
            typeof key === 'string' &&
              key.length === 88 &&
              key !== identity.key &&
              typeof pinned === 'boolean' &&
              typeof nonce === 'string' &&
              nonce.length === 36
          )
          const peer = [remote.id, remote.session, this.remoteFingerprint, key, pinned, nonce]
          check(this.commitment === base64(await hash(encode(['commit', ...peer]))))
          if (this.pin && this.pin !== key) return this.reject('changed')
          this.peerKey = key
          this.transcript = local.id < remote.id ? [this.reveal, peer] : [peer, this.reveal]
          if (!pinned || !this.pin) {
            const digest = await hash(encode(['compare', ...this.transcript]))
            const digits = String(new DataView(digest).getUint32(0) % 100000000).padStart(8, '0')
            this.code = digits.slice(0, 4) + ' ' + digits.slice(4)
          }
          this.stage = 'proof'
          this.emit({ t: 'proof', value: base64(await identity.sign(encode(['proof', local.id, ...this.transcript]))) })
          break
        }
        case 'proof': {
          check(typeof body.value === 'string' && body.value.length === 88)
          const key = await crypto.subtle.importKey('raw', unbase64(this.peerKey), curve, false, ['verify'])
          check(
            await crypto.subtle.verify(
              signature,
              key,
              unbase64(body.value),
              encode(['proof', remote.id, ...this.transcript])
            )
          )
          if (!this.active) return
          this.stage = 'accept'
          if (this.code) this.options.state({ status: 'verifying', code: this.code })
          else await this.approve()
          break
        }
        case 'accept':
          check(!this.accepted)
          this.accepted = true
          await this.finish()
          break
        case 'ready':
          this.stage = 'direct'
          this.options.state({ status: 'direct' })
          break
        default:
          this.reject()
      }
    })
  }

  confirm(code: string) {
    this.enqueue(async () => {
      if (this.stage === 'accept' && this.code && code === this.code && !this.approved) await this.approve()
    })
  }

  private async approve() {
    this.approved = true
    this.emit({ t: 'accept' })
    if (!this.accepted && this.code) this.options.state({ status: 'waiting', code: this.code })
    await this.finish()
  }

  private async finish() {
    if (!this.active || !this.approved || !this.accepted) return
    if (!this.pin) await this.options.identity.remember(this.options.remote.id, this.peerKey)
    if (!this.active) return
    // Arm the receiver before the other end can send large application frames.
    this.stage = 'ready'
    this.options.authenticated()
    this.emit({ t: 'ready' })
  }

  send(body: Body) {
    if (this.stage === 'direct') this.emit(body)
  }
  private emit(body: Body) {
    if (this.active) this.options.send(body)
  }
  private reject(reason: 'changed' | 'rejected' = 'rejected') {
    if (!this.active) return
    this.close()
    this.options.fail(reason)
  }
  close() {
    this.active = false
  }
}
