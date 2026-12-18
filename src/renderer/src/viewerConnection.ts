import { Direct } from '../../shared/direct'
import { RtcLink } from '../../shared/rtc'
import { PROTOCOL, readSignal } from '../../shared/protocol'
import { parsePacket, type Body, type LinkState } from '../../shared/pairing'
import { viewerKeys } from './viewerKeys'

export type ViewerOverlay = (
  state: LinkState,
  controls: {
    confirm(): void
    reject(): void
    retry(): void
  }
) => void

export function viewerConnection(
  render: ViewerOverlay,
  open: () => void,
  close: () => void,
  receive: (body: Body) => void
) {
  const url = new URL('ws?v=' + PROTOCOL, location.href)
  url.protocol = 'wss:'
  const host = location.pathname.split('/')[2]
  let socket: WebSocket | undefined
  let direct: Direct | undefined
  let online = false
  let attempts = 0
  let timer: ReturnType<typeof setTimeout>
  let state: LinkState = { status: 'connecting' }

  function show(next: LinkState) {
    state = next
    const session = direct
    render(state, {
      confirm: () => {
        if (next.code) session?.confirm(next.code)
      },
      reject: () => session?.reject(),
      retry: () => {
        if (state !== next) return
        if (session && state.status === 'failed' && socket?.readyState === WebSocket.OPEN) session.retry()
        else connect()
      }
    })
    if (state.status === 'direct') {
      attempts = 0
      if (!online) {
        online = true
        open()
      }
      return
    }
    if (online && state.status !== 'reconnecting') {
      online = false
      close()
    }
  }

  function connect() {
    clearTimeout(timer)
    direct?.close()
    direct = undefined
    if (online) {
      online = false
      close()
    }
    socket?.close()
    show({ status: attempts ? 'reconnecting' : 'connecting' })
    const ws = (socket = new WebSocket(url))
    let queue = Promise.resolve()
    let alive = true
    const heartbeat = setInterval(() => {
      if (!alive || ws.readyState !== WebSocket.OPEN) return ws.close()
      alive = false
      ws.send('ping')
    }, 25000)
    ws.onmessage = (event) => {
      if (event.data === 'pong') {
        alive = true
        return
      }
      queue = queue
        .then(async () => {
          if (ws !== socket || ws.readyState !== WebSocket.OPEN) return
          if (typeof event.data !== 'string') throw new Error('Invalid signaling message')
          const msg = parsePacket(JSON.parse(event.data))
          if (msg.t === 'welcome' && !direct) {
            if (
              typeof msg.id !== 'string' ||
              typeof msg.session !== 'string' ||
              typeof msg.stream !== 'string' ||
              !/^[a-f0-9]{32}$/.test(msg.id) ||
              !/^[a-f0-9-]{36}$/.test(msg.session) ||
              !/^[a-f0-9-]{36}$/.test(msg.stream)
            )
              throw new Error('Invalid viewer')
            const identity = await viewerKeys(msg.id)
            if (ws !== socket || ws.readyState !== WebSocket.OPEN) return
            const rtc = new RtcLink(false, (event) => session.event(event))
            const session = (direct = new Direct({
              identity,
              local: { id: msg.id, session: msg.stream },
              remote: { id: host, session: msg.session },
              command: (command) => rtc.run(command),
              receive,
              state: show,
              signal: (signal) => {
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'signal', signal }))
              }
            }))
            session.start(false)
          } else if (msg.t === 'signal') {
            const signal = readSignal(msg.signal)
            if (signal) direct?.signal(signal)
          }
        })
        .catch(() => {
          if (ws === socket) {
            show({ status: 'rejected' })
            ws.close()
          }
        })
    }
    ws.onclose = (event) => {
      clearInterval(heartbeat)
      if (ws !== socket) return
      socket = undefined
      direct?.close()
      direct = undefined
      if (event.code === 4001) {
        location.replace('/')
        return
      }
      if (state.status === 'changed' || state.status === 'rejected') return
      show({ status: 'failed' })
      attempts++
      void fetch('ping', { cache: 'no-store' })
        .then((r) => {
          if (!socket && [401, 403].includes(r.status)) location.replace('/')
        })
        .catch(() => {})
      timer = setTimeout(connect, Math.min(15000, 500 * 2 ** attempts))
    }
  }
  const resume = () => {
    if (document.hidden) return
    if (state.status !== 'failed') return
    if (direct && socket?.readyState === WebSocket.OPEN) direct.retry()
    else connect()
  }
  window.addEventListener('online', resume)
  document.addEventListener('visibilitychange', resume)
  connect()
  return (body: Body) => {
    if (!online || !direct) return false
    // Keep view changes and background reads alive across a transient ICE restart.
    if (state.status !== 'direct' && !(body instanceof Uint8Array) && body.ch === 'pty:input') return false
    direct.write(body)
    return true
  }
}
