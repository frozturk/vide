import { RemoteRequests } from '../shared/remoteRequests'
import { decodePtyFrame } from '../shared/ptyFrame'
import type { Machine, MachineOverview } from '../shared/machines'
import type { Packet, Peer, PeerWrite } from './relay'
import { openRemoteClient } from './web'

// Only these fields may cross from one machine's inventory to another view.
function readOverview(value: MachineOverview): MachineOverview {
  const field = (text: string) => {
    if (typeof text !== 'string') throw new Error('Invalid machine summary')
    return text
  }
  return {
    projects: value.projects.map(({ id, name }) => ({ id: field(id), name: field(name) })),
    workspaces: value.workspaces.map(({ id, projectId, name, chatOwner }) => ({
      id: field(id), projectId: field(projectId), name: field(name), chatOwner: chatOwner && field(chatOwner)
    })),
    agents: value.agents.map(({ id, workspaceId, title, status }) => ({
      id: field(id), workspaceId: field(workspaceId), title: field(title),
      status: status && ['busy', 'idle', 'waiting', 'exited'].includes(status) ? status : undefined
    })),
    pending: Object.fromEntries(Object.entries(value.pending ?? {}).filter(([, count]) => Number.isSafeInteger(count)))
  }
}

// A logical client in each direction over the verified data channel.
// A new relay socket gets a new session and cannot inherit pending work.
export class MachineConnection {
  private requests = new RemoteRequests()
  private server?: ReturnType<typeof openRemoteClient>
  private closed = false
  readonly machine: Machine

  constructor(readonly peer: Peer, private write: PeerWrite, private changed: () => void,
    private event: (channel: string, payload: unknown) => void) {
    this.machine = { id: peer.id, name: peer.name || peer.id, role: peer.role, status: peer.session ? 'locked' : 'offline', allowed: false }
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

  receive(msg: Packet | Uint8Array): void {
    if (this.closed || !this.peer.session || this.peer.role === 'viewer') return
    if (msg instanceof Uint8Array) {
      if (this.machine.status === 'online' && msg.length > msg[0] + 1) this.event('pty:data', decodePtyFrame(msg))
      return
    }
    if (msg.t === 'revoked') {
      this.machine.status = 'locked'
      delete this.machine.overview
      this.requests.cancel('Machine disconnected')
      this.changed()
    } else if (msg.t === 'overview') {
      try { this.machine.overview = readOverview(msg.value) } catch { return }
      this.machine.status = 'online'
      this.changed()
    } else if (msg.t === 'invoke' || msg.t === 'send') {
      if (!this.machine.allowed) {
        if (msg.t === 'invoke') this.write({ t: 'result', id: msg.id, ok: false, error: 'Access denied' })
        return
      }
      this.server ??= openRemoteClient(this.write)
      void this.server.receive(msg).catch(() => {})
    } else if (msg.t === 'event' && this.machine.status === 'online') {
      if (['pty:exit', 'pty:title', 'pty:state', 'pty:reply', 'chat:changed', 'state:changed', 'config:changed', 'script:prompt'].includes(msg.ch)) {
        this.event(msg.ch, msg.payload)
      }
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
