import { randomUUID } from 'crypto'
import { WebSocket } from 'ws'
import { PROTOCOL, readSignal } from '../shared/protocol'
import { Direct } from '../shared/direct'
import type { Body, LinkState, Packet } from '../shared/pairing'
import { desktopKeys } from './deviceKeys'
import { rtcView } from './rtc'
import { openRemoteClient, allowPush } from './web'

export type { Packet }
export interface RelayIdentity { base: string; id: string; secret: string; key: string; privateKey: string }
export interface Peer {
  id: string; name: string; session: string; role?: 'desktop' | 'viewer'
  granted?: boolean; invited?: boolean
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

let desktops: RelayGroup | undefined
export function setRelayGroup(group: RelayGroup | undefined): void { desktops = group }
const uuid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)

export function connectRelay(identity: RelayIdentity, status: (state: 'online' | 'connecting' | 'revoked') => void) {
  const { base, id, secret } = identity
  const keys = desktopKeys(id, identity)
  const group = desktops!
  const links = new Map<string, Link>()
  let permitted = new Set<string>()
  let members: Peer[] = []
  let localSession = ''
  let rtc: ReturnType<typeof rtcView> | undefined
  let socket: WebSocket | undefined
  let alive = false
  let stopped = false
  let attempts = 0
  let retry: NodeJS.Timeout | undefined

  const send = (packet: Packet) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
  }
  const write = (route: string, body: Body) => links.get(route)?.direct.write(body)
  const detach = (route: string) => {
    const link = links.get(route)
    if (!link) return
    links.delete(route)
    link.direct.close()
    link.client?.close()
    group.link(link.peer.id, route)
  }
  const attach = (peer: Peer, route: string) => {
    const viewer = peer.role === 'viewer'
    const transport = randomUUID()
    const bridge = rtc ??= rtcView((target, event) => {
      for (const link of links.values()) if (link.transport === target) return link.direct.event(event)
    }, () => socket?.terminate())
    const direct = new Direct({
      identity: keys,
      local: { id, session: localSession },
      remote: { id: peer.id, session: route },
      command: cmd => bridge.command(transport, cmd),
      signal: signal => send({ t: 'signal', to: route, signal }),
      receive: body => {
        if (!viewer) return group.receive(route, body)
        if (!(body instanceof Uint8Array) && permitted.has(peer.id)) {
          void links.get(route)?.client?.receive(body).catch(() => {})
        }
      },
      state: state => {
        const link = links.get(route)
        if (!link || link.direct !== direct) return
        link.state = state
        if (viewer) {
          if (state.status === 'direct' && permitted.has(peer.id)) {
            link.client ??= openRemoteClient(body => direct.write(body), peer.id)
          } else if (state.status !== 'reconnecting') {
            link.client?.close()
            link.client = undefined
          }
        }
        group.link(peer.id, route, state)
      }
    })
    links.set(route, { transport, direct, peer, state: { status: 'connecting' } })
    direct.start(viewer || id < peer.id)
  }
  group.scope(base + '/' + id, (route, action, code) => {
    const link = links.get(route)
    if (!link) return
    if (action === 'confirm' && code) link.direct.confirm(code)
    if (action === 'reject') link.direct.reject()
    if (action === 'retry') {
      if (link.state.status === 'rejected') {
        detach(route)
        attach(link.peer, route)
      } else link.direct.retry()
    }
  })
  const permit = (ids: string[]) => {
    permitted = new Set(members.filter(m => ids.includes(m.id)).map(m => m.id))
    for (const [route, link] of links) {
      if (!permitted.has(link.peer.id) && (link.peer.role === 'viewer' || !link.peer.invited)) detach(route)
    }
    allowPush(members.filter(m => m.role === 'viewer' && permitted.has(m.id)).map(m => m.id))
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
      members = msg.peers.filter((peer: Peer) => peer && typeof peer.name === 'string' &&
        /^[a-f0-9]{32}$/.test(peer.id) && peer.id !== id && (peer.role === 'desktop' || peer.role === 'viewer') &&
        (peer.session === '' || uuid(peer.session)))
      group.roster(members, write, permit)
      for (const [route, link] of links) {
        const current = members.find(m => m.id === link.peer.id)
        if (!current || (current.role === 'desktop' &&
          (current.session !== route || (!current.invited && !permitted.has(current.id))))) detach(route)
        else link.peer = current
      }
      for (const peer of members) {
        if (peer.role === 'desktop' && peer.session && !links.has(peer.session) &&
          (peer.invited || (peer.granted && permitted.has(peer.id)))) attach(peer, peer.session)
      }
      status('online')
    } else if (msg.t === 'open' && uuid(msg.id)) {
      const peer = members.find(m => m.id === msg.viewer && m.role === 'viewer')
      if (!peer || !permitted.has(peer.id) || links.has(msg.id)) return send({ t: 'close', id: msg.id })
      attach(peer, msg.id)
    } else if (msg.t === 'close' && links.get(msg.id)?.peer.role === 'viewer') {
      detach(msg.id)
    } else if (msg.t === 'signal') {
      const signal = readSignal(msg.signal)
      if (signal) links.get(msg.from)?.direct.signal(signal)
    }
  }

  const heartbeat = setInterval(() => {
    if (socket?.readyState !== WebSocket.OPEN) return
    if (!alive) return socket.terminate()
    alive = false
    socket.send('ping')
  }, 25000)

  const connect = () => {
    status('connecting')
    const ws = new WebSocket(base.replace(/^https:/, 'wss:') + '/host?v=' + PROTOCOL, {
      headers: { authorization: 'Bearer ' + id + '.' + secret }, handshakeTimeout: 15000
    })
    socket = ws
    let revoked = false
    ws.on('unexpected-response', (_, res) => {
      revoked = res.statusCode === 401 || res.statusCode === 403
      res.destroy()
      ws.terminate()
    })
    ws.on('open', () => { alive = true; attempts = 0 })
    ws.on('message', (data: Buffer, isBinary) => {
      if (stopped || socket !== ws) return
      if (isBinary) return
      const raw = data.toString()
      if (raw === 'pong') { alive = true; return }
      let msg
      try { msg = JSON.parse(raw) } catch { return }
      if (msg) handle(msg)
    })
    ws.on('error', () => {})
    ws.on('close', (code) => {
      if (stopped || socket !== ws) return
      leave()
      if (revoked || code === 4001) {
        clearInterval(heartbeat)
        status('revoked')
        return
      }
      status('connecting')
      retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++))
    })
  }
  connect()
  return () => {
    stopped = true
    clearInterval(heartbeat)
    clearTimeout(retry)
    socket?.terminate()
    leave()
    group.scope('')
  }
}
