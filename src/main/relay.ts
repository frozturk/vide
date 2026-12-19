import { WebSocket } from 'ws'
import { PROTOCOL, readToHost, type FromHost } from '../shared/protocol'
import type { Packet } from '../shared/pairing'
import { peerConnections, type RelayGroup } from './peers'

export type { PairAction, Peer, PeerWrite, RelayGroup } from './peers'
export type { Packet }
export interface RelayIdentity {
  base: string
  id: string
  secret: string
  key: string
  privateKey: string
}

let desktops: RelayGroup | undefined
export function setRelayGroup(group: RelayGroup | undefined): void {
  desktops = group
}

export function connectRelay(
  identity: RelayIdentity,
  status: (state: 'online' | 'connecting' | 'revoked' | 'incompatible') => void
) {
  const { base, id, secret } = identity
  const group = desktops
  if (!group) throw new Error('Machine group is unavailable')
  let socket: WebSocket | undefined
  let alive = false
  let stopped = false
  let attempts = 0
  let retry: NodeJS.Timeout | undefined

  const send = (packet: FromHost) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
  }
  const { handle, leave } = peerConnections(
    identity,
    group,
    send,
    () => socket?.terminate(),
    () => {
      attempts = 0
      status('online')
    }
  )

  const heartbeat = setInterval(() => {
    if (socket?.readyState !== WebSocket.OPEN) return
    if (!alive) return socket.terminate()
    alive = false
    socket.send('ping')
  }, 25000)

  const connect = () => {
    status('connecting')
    const ws = new WebSocket(base.replace(/^https:/, 'wss:') + '/host?v=' + PROTOCOL, {
      headers: { authorization: 'Bearer ' + id + '.' + secret },
      handshakeTimeout: 15000
    })
    socket = ws
    let revoked = false
    let incompatible = false
    ws.on('unexpected-response', (_, res) => {
      incompatible = res.statusCode === 409
      revoked = res.statusCode === 401 || res.statusCode === 403
      res.destroy()
      ws.terminate()
    })
    ws.on('open', () => {
      alive = true
    })
    ws.on('message', (data: Buffer, isBinary) => {
      if (stopped || socket !== ws) return
      if (isBinary) return
      const raw = data.toString()
      if (raw === 'pong') {
        alive = true
        return
      }
      let msg
      try {
        msg = readToHost(JSON.parse(raw))
      } catch {
        return
      }
      if (msg) handle(msg)
    })
    ws.on('error', () => {})
    ws.on('close', (code) => {
      if (stopped || socket !== ws) return
      leave()
      if (revoked || code === 4001 || incompatible || code === 4002) {
        clearInterval(heartbeat)
        if (revoked || code === 4001) group.scope('')
        status(incompatible || code === 4002 ? 'incompatible' : 'revoked')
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
