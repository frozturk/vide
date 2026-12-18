import { createWebApi } from '../src/renderer/src/webApi'

// The fixture binds only to loopback. Keep the production viewer on wss.
if (location.hostname !== '127.0.0.1') throw new Error('Expected local signaling fixture')
window.WebSocket = class extends WebSocket {
  constructor(url: string | URL) {
    const local = new URL(url)
    if (local.host !== location.host) throw new Error('Unexpected signaling host')
    local.protocol = 'ws:'
    super(local)
  }
}

const { api, connection } = createWebApi()
const events: string[] = []
connection.onOpen((reconnected) => events.push(reconnected ? 'reconnected' : 'connected'))
connection.onClose(() => events.push('closed'))
Object.assign(window, { events, api })
