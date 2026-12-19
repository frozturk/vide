import { Direct } from '../../shared/direct'
import { RtcLink } from '../../shared/rtc'
import { PROTOCOL, readToViewer, type FromViewer } from '../../shared/protocol'
import { type Body, type LinkState } from '../../shared/pairing'
import { viewerKeys } from './viewerKeys'

type ViewerState = LinkState | { status: 'incompatible' }

export type ViewerOverlay = (
  state: ViewerState,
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
  let state: ViewerState = { status: 'connecting' }

  function show(next: ViewerState) {
    state = next
    const session = direct
    render(state, {
      confirm: () => {
        if ('code' in next && next.code) session?.confirm(next.code)
      },
      reject: () => session?.reject(),
      retry: () => {
        if (state !== next || state.status === 'incompatible') return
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
          const msg = readToViewer(JSON.parse(event.data))
          if (!msg) throw new Error('Invalid signaling message')
          if (msg.t === 'welcome' && !direct) {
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
                if (ws.readyState === WebSocket.OPEN)
                  ws.send(JSON.stringify({ t: 'signal', signal } satisfies FromViewer))
              }
            }))
            session.start(false)
          } else if (msg.t === 'signal') {
            direct?.signal(msg.signal)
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
      if (event.code === 4002) return show({ status: 'incompatible' })
      if (state.status === 'changed' || state.status === 'rejected') return
      const failure = { status: 'failed' } as const
      show(failure)
      attempts++
      void fetch('ping', { cache: 'no-store' })
        .then((r) => {
          if (state !== failure) return
          if (r.status === 401 || r.status === 403) {
            clearTimeout(timer)
            return location.replace('/')
          }
          const protocol = r.headers.get('x-vide-protocol')
          if (r.ok && protocol && protocol !== String(PROTOCOL)) {
            clearTimeout(timer)
            show({ status: 'incompatible' })
          }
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
