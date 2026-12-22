import { powerMonitor } from 'electron'
import { networkInterfaces } from 'os'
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

const addresses = () =>
  Object.values(networkInterfaces())
    .flatMap((items) => items ?? [])
    .filter((item) => !item.internal)
    .map((item) => item.address)
    .sort()
    .join()

export function connectRelay(
  identity: RelayIdentity,
  status: (state: 'online' | 'connecting' | 'revoked' | 'incompatible') => void
) {
  const { base, id, secret } = identity
  const group = desktops
  if (!group) throw new Error('Machine group is unavailable')
  let socket: WebSocket | undefined
  let stopped = false
  let attempts = 0
  let retry: NodeJS.Timeout | undefined
  let deadline: NodeJS.Timeout | undefined
  let network = addresses()

  const send = (packet: FromHost) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
  }
  const { handle, leave } = peerConnections(
    identity,
    group,
    send,
    () => socket?.terminate(),
    () => status('online')
  )

  const settle = () => {
    clearTimeout(deadline)
    deadline = undefined
  }
  const check = (timeout: number) => {
    if (deadline || socket?.readyState !== WebSocket.OPEN) return
    deadline = setTimeout(() => socket?.terminate(), timeout)
    socket.send('ping')
  }
  const probe = () => {
    attempts = 0
    if (retry) {
      clearTimeout(retry)
      connect()
    } else if (socket?.readyState === WebSocket.CONNECTING) socket.terminate()
    else check(3000)
  }
  const heartbeat = setInterval(() => check(5000), 10000)
  const watch = setInterval(() => {
    const current = addresses()
    if (current === network) return
    network = current
    probe()
  }, 2000)
  powerMonitor.on('resume', probe)
  const stop = () => {
    clearInterval(heartbeat)
    clearInterval(watch)
    clearTimeout(retry)
    settle()
    powerMonitor.off('resume', probe)
  }

  const connect = () => {
    retry = undefined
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
    ws.on('message', (data: Buffer, isBinary) => {
      if (stopped || socket !== ws) return
      if (isBinary) return
      const raw = data.toString()
      if (raw === 'pong') {
        settle()
        attempts = 0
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
      settle()
      leave()
      if (revoked || code === 4001 || incompatible || code === 4002) {
        stop()
        if (revoked || code === 4001) group.scope('')
        status(incompatible || code === 4002 ? 'incompatible' : 'revoked')
        return
      }
      status('connecting')
      retry = setTimeout(connect, attempts ? Math.min(10000, 500 * 2 ** attempts) : 0)
      attempts++
    })
  }
  connect()
  return () => {
    stopped = true
    stop()
    socket?.terminate()
    leave()
    group.scope('')
  }
}
