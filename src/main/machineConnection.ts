import { hasKey, remoteEvents } from '../shared/channels'
import { overview } from '../shared/contracts'
import { RemoteRequests } from '../shared/remoteRequests'
import { decodePtyFrame } from '../shared/ptyFrame'
import { machineReady, type Machine, type MachineOverview } from '../shared/machines'
import type { Packet, Peer, PeerWrite } from './relay'
import { openRemoteClient } from './web'

// A logical client in each direction over the verified data channel.
// A new relay socket gets a new session and cannot inherit pending work.
export class MachineConnection {
  private requests = new RemoteRequests()
  private server?: ReturnType<typeof openRemoteClient>
  private closed = false
  readonly machine: Machine

  constructor(
    public peer: Peer,
    private write: PeerWrite,
    private changed: () => void,
    private event: (channel: string, payload: unknown) => void
  ) {
    this.machine = {
      id: peer.id,
      name: peer.name || peer.id,
      role: peer.role,
      status: peer.session ? 'locked' : 'offline',
      allowed: false
    }
  }

  // Only the local desktop can grant inbound access. Receiving a peer's
  // inventory or being allowed to control it never authorizes the reverse.
  allow(enabled: boolean): void {
    if (this.closed || enabled === this.machine.allowed) return
    this.machine.allowed = enabled
    if (!enabled) {
      this.server?.close()
      this.server = undefined
      if (this.peer.session) this.write({ t: 'revoked' })
    }
  }

  revoked(): void {
    this.machine.status = 'locked'
    delete this.machine.overview
    this.requests.cancel('Machine disconnected')
    this.changed()
  }

  receive(msg: Packet | Uint8Array): void {
    if (this.closed || !this.peer.session || this.peer.role === 'viewer') return
    if (msg instanceof Uint8Array) {
      if (this.machine.status !== 'online') return
      const frame = decodePtyFrame(msg)
      if (frame) this.event('pty:data', frame)
      return
    }
    if (msg.t === 'revoked') {
      this.revoked()
    } else if (msg.t === 'overview') {
      const parsed = overview.safeParse(msg.value)
      if (!parsed.success) return
      this.machine.overview = parsed.data
      this.machine.status = 'online'
      this.changed()
    } else if (msg.t === 'invoke' || msg.t === 'send') {
      if (!this.machine.allowed) {
        if (msg.t === 'invoke') this.write({ t: 'result', id: msg.id, ok: false, error: 'Access denied' })
        return
      }
      this.server ??= openRemoteClient(this.write)
      void this.server.receive(msg).catch(() => {})
    } else if (msg.t === 'event' && typeof msg.ch === 'string' && this.machine.status === 'online') {
      if (!hasKey(remoteEvents, msg.ch) || msg.ch === 'pty:data') return
      const parsed = remoteEvents[msg.ch].safeParse(msg.payload)
      if (parsed.success) this.event(msg.ch, parsed.data)
    } else if (msg.t === 'result') {
      this.requests.receive(msg)
    }
  }

  publish(value: MachineOverview): void {
    if (!this.closed && this.peer.session && this.machine.allowed) this.write({ t: 'overview', value })
  }

  invoke(ch: string, arg?: unknown): Promise<unknown> {
    if (this.closed || this.machine.status !== 'online') return Promise.reject(new Error('Machine offline'))
    return this.requests.invoke(ch, arg, this.write)
  }

  send(ch: string, arg: unknown): void {
    if (ch === 'pty:input' && !machineReady(this.machine)) return
    if (!this.closed && this.machine.status === 'online') this.write({ t: 'send', ch, arg })
  }

  disconnected(): void {
    this.server?.close()
    this.server = undefined
    this.machine.status = 'offline'
    delete this.machine.overview
    this.requests.cancel('Machine disconnected')
  }

  close(): void {
    this.closed = true
    this.server?.close()
    this.requests.cancel('Machine disconnected')
  }
}
