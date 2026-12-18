import { z } from 'zod'
import { randomUUID } from 'crypto'
import { readSignal } from '../shared/protocol'
import { Direct } from '../shared/direct'
import type { Body, LinkState, Packet } from '../shared/pairing'
import { desktopKeys } from './deviceKeys'
import type { RelayIdentity } from './relay'
import { rtcView } from './rtc'
import { openRemoteClient, allowPush } from './web'

export interface Peer {
  id: string
  name: string
  session: string
  role?: 'desktop' | 'viewer'
  granted?: boolean
  invited?: boolean
}
export type PeerWrite = (body: Body) => void
export type PairAction = 'confirm' | 'reject' | 'retry'
export interface RelayGroup {
  scope(key: string, action?: (link: string, action: PairAction, code?: string) => void): void
  roster(peers: Peer[], write: (session: string, body: Body) => void, permit?: (ids: string[]) => void): void
  receive(session: string, body: Body): void
  link(id: string, route: string, state?: LinkState): void
}
interface Link {
  transport: string
  peer: Peer
  direct: Direct
  state: LinkState
  client?: ReturnType<typeof openRemoteClient>
}

const member = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  name: z.string(),
  role: z.enum(['desktop', 'viewer']),
  session: z.string().regex(/^(?:[a-f0-9-]{36})?$/),
  invited: z.boolean().optional(),
  granted: z.boolean().optional()
})
const uuid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)

export function peerConnections(
  identity: RelayIdentity,
  group: RelayGroup,
  send: (msg: Packet) => void,
  failed: () => void,
  online: () => void
) {
  const { base, id } = identity
  const keys = desktopKeys(id, identity)
  const links = new Map<string, Link>()
  let permitted = new Set<string>()
  let members: Peer[] = []
  let localSession = ''
  let rtc: ReturnType<typeof rtcView> | undefined

  const write = (route: string, body: Body) => links.get(route)?.direct.write(body)
  const detach = (route: string) => {
    const link = links.get(route)
    if (!link) return
    links.delete(route)
    link.direct.close()
    link.client?.close()
    group.link(link.peer.id, route)
  }
  const attach = (peer: Peer, route: string, retry = false) => {
    const viewer = peer.role === 'viewer'
    const transport = randomUUID()
    const bridge = (rtc ??= rtcView((target, event) => {
      for (const link of links.values()) if (link.transport === target) return link.direct.event(event)
    }, failed))
    const direct = new Direct({
      identity: keys,
      local: { id, session: localSession },
      remote: { id: peer.id, session: route },
      command: (cmd) => bridge.command(transport, cmd),
      signal: (signal) => send({ t: 'signal', to: route, signal }),
      receive: (body) => {
        if (!viewer) return group.receive(route, body)
        if (!(body instanceof Uint8Array) && permitted.has(peer.id)) {
          void links
            .get(route)
            ?.client?.receive(body)
            .catch(() => {})
        }
      },
      state: (state) => {
        const link = links.get(route)
        if (!link || link.direct !== direct) return
        link.state = state
        if (viewer) {
          if (state.status === 'direct' && permitted.has(peer.id)) {
            link.client ??= openRemoteClient((body) => direct.write(body), peer.id)
          } else if (state.status !== 'reconnecting') {
            link.client?.close()
            link.client = undefined
          }
        }
        group.link(peer.id, route, state)
      }
    })
    links.set(route, { transport, direct, peer, state: { status: 'connecting' } })
    direct.start(viewer || id < peer.id, retry)
  }
  group.scope(base + '/' + id, (route, action, code) => {
    const link = links.get(route)
    if (!link) return
    if (action === 'confirm' && code) link.direct.confirm(code)
    if (action === 'reject') link.direct.reject()
    if (action === 'retry') {
      if (link.state.status === 'rejected') {
        detach(route)
        attach(link.peer, route, true)
      } else link.direct.retry()
    }
  })
  const permit = (ids: string[]) => {
    permitted = new Set(members.filter((m) => ids.includes(m.id)).map((m) => m.id))
    for (const [route, link] of links) {
      if (!permitted.has(link.peer.id) && (link.peer.role === 'viewer' || !link.peer.invited)) detach(route)
    }
    allowPush(members.filter((m) => m.role === 'viewer' && permitted.has(m.id)).map((m) => m.id))
    send({ t: 'access', ids: [...permitted] })
  }
  const leave = () => {
    for (const route of links.keys()) detach(route)
    rtc?.close()
    rtc = undefined
    members = []
    permitted.clear()
    allowPush([])
    group.roster([], write)
  }
  const handle = (msg: Packet) => {
    if (msg.t === 'peers' && Array.isArray(msg.peers) && uuid(msg.session)) {
      localSession = msg.session
      const parsed = member.array().safeParse(msg.peers)
      if (!parsed.success) return
      members = parsed.data.filter((peer) => peer.id !== id)
      group.roster(members, write, permit)
      for (const [route, link] of links) {
        const current = members.find((m) => m.id === link.peer.id)
        if (
          !current ||
          (current.role === 'desktop' &&
            (current.session !== route || (!current.invited && !permitted.has(current.id))))
        )
          detach(route)
        else link.peer = current
      }
      for (const peer of members) {
        if (
          peer.role === 'desktop' &&
          peer.session &&
          !links.has(peer.session) &&
          (peer.invited || (peer.granted && permitted.has(peer.id)))
        )
          attach(peer, peer.session)
      }
      online()
    } else if (msg.t === 'open' && uuid(msg.id)) {
      const peer = members.find((m) => m.id === msg.viewer && m.role === 'viewer')
      if (!peer || !permitted.has(peer.id) || links.has(msg.id)) return send({ t: 'close', id: msg.id })
      attach(peer, msg.id)
    } else if (msg.t === 'close' && uuid(msg.id) && links.get(msg.id)?.peer.role === 'viewer') {
      detach(msg.id)
    } else if (msg.t === 'signal' && uuid(msg.from)) {
      const signal = readSignal(msg.signal)
      if (signal) links.get(msg.from)?.direct.signal(signal)
    }
  }

  return { handle, leave }
}
