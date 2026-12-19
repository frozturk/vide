import { randomUUID } from 'crypto'
import type { FromHost, ToHost, Member } from '../shared/protocol'
import { Direct } from '../shared/direct'
import type { Body, LinkState } from '../shared/pairing'
import { desktopKeys } from './deviceKeys'
import type { RelayIdentity } from './relay'
import { rtcView } from './rtc'
import { openRemoteClient, allowPush } from './web'

export type Peer = Pick<Member, 'id' | 'name' | 'session'> & Partial<Pick<Member, 'role' | 'granted' | 'invited'>>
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

export function peerConnections(
  identity: RelayIdentity,
  group: RelayGroup,
  send: (msg: FromHost) => void,
  reconnectRelay: () => void,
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
    let wasConnected = false
    const transport = randomUUID()
    const bridge = (rtc ??= rtcView((target, event) => {
      for (const link of links.values()) if (link.transport === target) return link.direct.event(event)
    }, reconnectRelay))
    const direct = new Direct({
      identity: keys,
      local: { id, session: localSession },
      remote: { id: peer.id, session: route },
      command: (cmd) => bridge.command(transport, cmd),
      signal: (signal) => send({ t: 'signal', to: route, signal }),
      offersUnanswered: () => {
        // A new relay session replaces every route. Protect other peers and
        // require a verified connection before another refresh can happen.
        if (viewer || !wasConnected || links.size !== 1 || links.get(route)?.direct !== direct) return
        wasConnected = false
        console.warn('[vide/relay] No answer to either desktop retry, refreshing the signaling session')
        reconnectRelay()
      },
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
        if (state.status === 'direct') wasConnected = true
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
  const handle = (msg: ToHost) => {
    if (msg.t === 'peers') {
      localSession = msg.session
      members = msg.peers.filter((peer) => peer.id !== id)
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
    } else if (msg.t === 'open') {
      const peer = members.find((m) => m.id === msg.viewer && m.role === 'viewer')
      if (!peer || !permitted.has(peer.id) || links.has(msg.id)) return send({ t: 'close', id: msg.id })
      attach(peer, msg.id)
    } else if (msg.t === 'close' && links.get(msg.id)?.peer.role === 'viewer') {
      detach(msg.id)
    } else if (msg.t === 'signal') {
      links.get(msg.from)?.direct.signal(msg.signal)
    }
  }

  return { handle, leave }
}
