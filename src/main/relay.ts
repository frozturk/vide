import { WebSocket } from 'ws'
import { PROTOCOL } from '../shared/protocol'
import { openRemoteClient, allowPush } from './web'

export interface RelayIdentity { base: string; id: string; secret: string }
export interface Peer { id: string; name: string; session: string; role?: 'desktop' | 'viewer' }
export type Packet = { t: string; [key: string]: any }
export type PeerWrite = (body: Packet | Uint8Array) => void
export interface RelayGroup {
  scope(key: string): void
  roster(peers: Peer[], write: (session: string, body: Packet | Uint8Array) => void, permit?: (ids: string[]) => void): void
  receive(session: string, body: Packet | Uint8Array): void
}

let desktops: RelayGroup | undefined
export function setRelayGroup(group: RelayGroup | undefined): void { desktops = group }

export function connectRelay(identity: RelayIdentity, status: (state: 'online' | 'connecting' | 'revoked') => void) {
  const { base, id, secret } = identity
  const group = desktops!
  group.scope(base + '/' + id)
  const viewers = new Map<string, { id: string; client: ReturnType<typeof openRemoteClient> }>()
  let permitted = new Set<string>()
  let members: Peer[] = []
  let socket: WebSocket | undefined
  let alive = false
  let stopped = false
  let attempts = 0
  let retry: NodeJS.Timeout | undefined

  const send = (packet: Packet) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
  }
  const binary = (prefix: string, body: Uint8Array) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(Buffer.concat([Buffer.from(prefix), body]))
  }
  const write = (to: string, body: Packet | Uint8Array) => {
    if (body instanceof Uint8Array) binary('!' + to, body)
    else send({ t: 'peer', to, body })
  }
  const detach = (stream: string) => {
    viewers.get(stream)?.client.close()
    viewers.delete(stream)
  }
  const permit = (ids: string[]) => {
    permitted = new Set(members.filter(m => ids.includes(m.id)).map(m => m.id))
    for (const [stream, viewer] of viewers) if (!permitted.has(viewer.id)) detach(stream)
    allowPush(members.filter(m => m.role === 'viewer' && permitted.has(m.id)).map(m => m.id))
    send({ t: 'access', ids: [...permitted] })
  }
  const leave = () => {
    for (const stream of viewers.keys()) detach(stream)
    members = []
    permitted.clear()
    allowPush([])
    group.roster([], write)
  }
  const handle = (msg: Packet) => {
    if (msg.t === 'peers' && Array.isArray(msg.peers)) {
      members = msg.peers.filter((peer: Peer) => peer && typeof peer.name === 'string' &&
        /^[a-f0-9]{32}$/.test(peer.id) && peer.id !== id && (peer.role === 'desktop' || peer.role === 'viewer') &&
        (peer.session === '' || /^[a-f0-9-]{36}$/.test(peer.session)))
      group.roster(members, write, permit)
      status('online')
    } else if (msg.t === 'peer' && msg.from && typeof msg.body?.t === 'string') {
      group.receive(msg.from, msg.body)
    } else if (msg.t === 'open' && /^[a-f0-9-]{36}$/.test(msg.id)) {
      const stream = msg.id
      if (!permitted.has(msg.viewer) || !members.some(m => m.id === msg.viewer && m.role === 'viewer')) {
        return send({ t: 'close', id: stream })
      }
      const client = openRemoteClient(body => {
        if (body instanceof Uint8Array) binary(stream, body)
        else send({ t: 'msg', id: stream, data: JSON.stringify(body) })
      }, msg.viewer)
      viewers.set(stream, { id: msg.viewer, client })
    } else if (msg.t === 'msg') {
      const viewer = viewers.get(msg.id)
      if (!viewer || !permitted.has(viewer.id)) return
      let body
      try { body = JSON.parse(msg.data) } catch { return }
      if (body) void viewer.client.receive(body).catch(() => {})
    } else if (msg.t === 'close') detach(msg.id)
  }

  const heartbeat = setInterval(() => {
    if (socket?.readyState !== WebSocket.OPEN) return
    if (!alive) return socket.terminate()
    alive = false
    socket.send('ping')
    send({ t: 'check' })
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
      if (isBinary) {
        if (data[0] === 33 && data.length > 37) group.receive(data.subarray(1, 37).toString(), data.subarray(37))
        return
      }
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
