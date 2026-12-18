import { createRoot } from 'react-dom/client'
import { Direct } from '../../shared/direct'
import { RtcLink } from '../../shared/rtc'
import { PROTOCOL, readSignal } from '../../shared/protocol'
import type { Body, LinkState } from '../../shared/pairing'
import { viewerKeys } from './viewerKeys'
import { PairDevice } from './components/PairDevice'

export function viewerConnection(open: () => void, close: () => void, receive: (body: Body) => void) {
  const url = new URL('ws?v=' + PROTOCOL, location.href)
  url.protocol = 'wss:'
  const host = location.pathname.split('/')[2]
  const overlay = document.createElement('div')
  document.body.append(overlay)
  const root = createRoot(overlay)
  let socket: WebSocket | undefined
  let direct: Direct | undefined
  let online = false
  let attempts = 0
  let timer: ReturnType<typeof setTimeout>
  let state: LinkState = { status: 'connecting' }

  function show(next: LinkState) {
    state = next
    if (state.status === 'direct') {
      root.render(null)
      attempts = 0
      if (!online) { online = true; open() }
      return
    }
    if (online && state.status !== 'reconnecting') { online = false; close() }
    root.render(<div className="fixed inset-0 z-[999] flex items-center justify-center bg-zinc-950 p-5 text-zinc-100">
      <section className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
        <h1 className="px-3 py-2 font-semibold">Vide · Remote access</h1>
        <PairDevice link={state} confirm={() => direct?.confirm(next.code!)} reject={() => direct?.reject()} retry={connect} />
        <a href="/" className="block p-3 text-sm text-sky-400">Back to computers</a>
      </section>
    </div>)
  }

  function connect() {
    clearTimeout(timer)
    direct?.close()
    direct = undefined
    if (online) { online = false; close() }
    socket?.close()
    show({ status: attempts ? 'reconnecting' : 'connecting' })
    const ws = socket = new WebSocket(url)
    let queue = Promise.resolve()
    let alive = true
    const heartbeat = setInterval(() => {
      if (!alive || ws.readyState !== WebSocket.OPEN) return ws.close()
      alive = false
      ws.send('ping')
    }, 25000)
    ws.onmessage = event => {
      if (event.data === 'pong') { alive = true; return }
      queue = queue.then(async () => {
        if (ws !== socket || ws.readyState !== WebSocket.OPEN) return
        const msg = JSON.parse(event.data)
        if (msg.t === 'welcome' && !direct) {
          if (!/^[a-f0-9]{32}$/.test(msg.id) || !/^[a-f0-9-]{36}$/.test(msg.session) ||
              !/^[a-f0-9-]{36}$/.test(msg.stream)) throw new Error('Invalid viewer')
          const identity = await viewerKeys(msg.id)
          if (ws !== socket || ws.readyState !== WebSocket.OPEN) return
          const rtc = new RtcLink(false, event => session.event(event))
          const session = direct = new Direct({
            identity, local: { id: msg.id, session: msg.stream }, remote: { id: host, session: msg.session },
            command: command => rtc.run(command), receive, state: show,
            signal: signal => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'signal', signal }))
            }
          })
          session.start(false)
        } else if (msg.t === 'signal') {
          const signal = readSignal(msg.signal)
          if (signal) direct?.signal(signal)
        }
      }).catch(() => { if (ws === socket) { show({ status: 'rejected' }); ws.close() } })
    }
    ws.onclose = event => {
      clearInterval(heartbeat)
      if (ws !== socket) return
      socket = undefined
      direct?.close()
      direct = undefined
      if (event.code === 4001) { location.replace('/'); return }
      if (state.status === 'changed' || state.status === 'rejected') return
      show({ status: 'failed' })
      attempts++
      void fetch('ping', { cache: 'no-store' }).then(r => {
        if (!socket && [401, 403].includes(r.status)) location.replace('/')
      }).catch(() => {})
      timer = setTimeout(connect, Math.min(15000, 500 * 2 ** attempts))
    }
  }
  const resume = () => {
    if (!document.hidden && (state.status === 'failed' || state.status === 'reconnecting' || !socket && state.status === 'connecting')) connect()
  }
  window.addEventListener('online', resume)
  document.addEventListener('visibilitychange', resume)
  connect()
  return (body: Body) => {
    if (!online || !direct) return false
    direct.write(body)
    return true
  }
}
