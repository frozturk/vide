import { BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { WebSocketServer, type WebSocket } from 'ws'
import { peerConnections, type RelayGroup } from '../src/main/peers'
import { makeKeys } from '../src/main/deviceKeys'
import { configureRemote } from '../src/main/web'
import { PROTOCOL } from '../src/shared/protocol'
import { parsePacket } from '../src/shared/pairing'

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(50)
  }
  throw new Error('Timed out waiting for ' + what)
}

// Real browser UI, IndexedDB, RTC, pairing, host peer manager and RPC.
// Only signaling and the application commands are local test fixtures.
export async function viewerLifecycle() {
  const host = 'c'.repeat(32)
  const viewer = 'd'.repeat(32)
  const session = crypto.randomUUID()
  const script = readFileSync(join(__dirname, 'viewer-smoke.js'))
  const server = createServer((req, res) => {
    if (req.url === '/viewer.js') {
      res.setHeader('content-type', 'application/javascript')
      return res.end(script)
    }
    if (req.url?.endsWith('/ping')) return res.writeHead(204).end()
    res.setHeader('content-type', 'text/html')
    res.end('<!doctype html><body><script src="/viewer.js"></script></body>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const sockets = new WebSocketServer({ server })
  const browser = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, partition: 'viewer-smoke' }
  })
  const evaluate = (source: string) => browser.webContents.executeJavaScript(source)
  let socket: WebSocket | undefined
  let route = ''
  let code = ''
  let confirmations = 0
  let direct = false
  let pair: Parameters<RelayGroup['scope']>[1]
  let permit: Parameters<RelayGroup['roster']>[2]
  let deferred: ((result: unknown) => void) | undefined
  const state = { version: 2, projects: [], workspaces: [], agents: [] }
  configureRemote({
    blocked: new Set(),
    send() {},
    async invoke(channel) {
      if (channel === 'state:load') return state
      if (channel === 'git:summary') return { dirty: 'malformed' }
      if (channel === 'chat:pending')
        return new Promise((resolve) => {
          deferred = resolve
        })
      throw new Error('Unexpected channel')
    }
  })
  const peers = peerConnections(
    { base: 'https://local.test', id: host, secret: '', ...(await makeKeys()) },
    {
      scope(_, action) {
        pair = action
      },
      roster(_, __, allow) {
        permit = allow
        allow?.([viewer])
      },
      receive() {
        throw new Error('Unexpected desktop traffic')
      },
      link(_, stream, link) {
        if (stream !== route) return
        direct = link?.status === 'direct'
        if (link?.status === 'verifying') {
          confirmations++
          code = link.code ?? ''
        }
      }
    },
    (msg) => {
      if (msg.t === 'signal' && msg.to === route) socket?.send(JSON.stringify({ t: 'signal', signal: msg.signal }))
    },
    () => {
      throw new Error('Host RTC process stopped')
    },
    () => {}
  )
  peers.handle({ t: 'peers', session, peers: [{ id: viewer, role: 'viewer', name: 'Browser', session: '' }] })
  sockets.on('connection', (ws, req) => {
    assert.equal(req.url, '/i/' + host + '/ws?v=' + PROTOCOL)
    socket = ws
    const stream = (route = crypto.randomUUID())
    ws.on('message', (data) => {
      if (data.toString() === 'ping') return ws.send('pong')
      const msg = parsePacket(JSON.parse(data.toString()))
      assert.equal(msg.t, 'signal')
      peers.handle({ t: 'signal', from: stream, signal: msg.signal })
    })
    ws.on('close', () => peers.handle({ t: 'close', id: stream }))
    ws.send(JSON.stringify({ t: 'welcome', id: viewer, stream, session }))
    peers.handle({ t: 'open', viewer, id: stream })
  })
  try {
    await browser.loadURL('http://127.0.0.1:' + addr.port + '/i/' + host + '/')
    await until(
      async () => !!code && (await evaluate('document.body.innerText')).includes(code),
      'matching verification codes'
    )
    assert(pair)
    pair(route, 'confirm', code)
    await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Codes match').click()")
    await until(async () => direct && (await evaluate("events.includes('connected')")), 'browser connection')
    assert.deepEqual(await evaluate('api.stateLoad()'), state)
    assert.equal(await evaluate("api.gitSummary('/').then(()=> 'unexpected success',err=>err.name)"), 'ZodError')
    const pending = evaluate("api.chatPending().then(()=> 'unexpected success',err=>err.message)")
    await until(() => !!deferred, 'in-flight RPC')
    const previous = route
    socket?.terminate()
    assert.equal(await pending, 'Connection lost')
    await until(
      async () => route !== previous && direct && (await evaluate("events.includes('reconnected')")),
      'automatic pinned reconnect'
    )
    assert.equal(confirmations, 1)
    deferred?.({ all: 1 })
    assert.deepEqual(await evaluate('api.stateLoad()'), state)
    assert.deepEqual(await evaluate('events'), ['connected', 'closed', 'reconnected'])
    assert(permit)
    permit([])
    assert.equal(direct, false)
    await until(() => evaluate("events.at(-1)==='closed'"), 'viewer disconnect after revocation')
    console.log('Verified browser pairing, interrupted RPC, pinned reconnect and access revocation')
  } finally {
    browser.destroy()
    peers.leave()
    for (const ws of sockets.clients) ws.terminate()
    sockets.close()
    server.close()
  }
}
