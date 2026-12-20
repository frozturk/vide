import { app, BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { WebSocketServer, type WebSocket } from 'ws'
import { peerConnections, type RelayGroup } from '../src/main/peers'
import { makeKeys } from '../src/main/deviceKeys'
import { configureRemote } from '../src/main/web'
import { fileShares, viewPty } from '../src/main/pty'
import { parseInput } from '../src/shared/channels'
import { FILE_CHUNK_BYTES } from '../src/shared/fileShares'
import { post } from '../src/main/clients'
import { PROTOCOL, readFromViewer } from '../src/shared/protocol'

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
  const renderer = join(__dirname, '../renderer')
  const assets = join(renderer, 'assets')
  const names = new Set(readdirSync(assets))
  const script = readFileSync(join(__dirname, 'viewer-smoke.js'))
  const page = readFileSync(join(renderer, 'index.html'), 'utf8').replace(
    '<head>',
    '<head><script src="/viewer.js"></script>'
  )
  const prefix = '/i/' + host + '/'
  const server = createServer((req, res) => {
    const path = req.url ?? ''
    if (path === '/viewer.js') {
      res.setHeader('content-type', 'application/javascript')
      return res.end(script)
    }
    if (path === prefix) {
      res.setHeader('content-type', 'text/html')
      return res.end(page)
    }
    if (path.startsWith(prefix + 'assets/')) {
      const name = path.slice((prefix + 'assets/').length)
      if (names.has(name)) {
        res.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'application/javascript')
        return res.end(readFileSync(join(assets, name)))
      }
    }
    if (path === prefix + 'ping') return res.writeHead(204).end()
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const sockets = new WebSocketServer({ server })
  const browser = new BrowserWindow({
    show: false,
    width: 1100,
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
  const project = { id: 'project', name: 'Project', rootPath: '/fixture', createdAt: 1 }
  const state = {
    version: 2,
    workerTabs: [],
    projects: [project],
    workspaces: ['main', 'first', 'second'].map((id) => ({
      id,
      projectId: project.id,
      name: id,
      path: '/fixture/' + id,
      createdAt: 1,
      kind: id === 'main' ? 'main' : 'worktree',
      ...(id === 'main' ? {} : { branch: id, setupFailed: true })
    })),
    agents: ['Current shell', 'Database migration'].map((title, i) => ({
      id: 'shell-' + i,
      title,
      kindId: 'shell',
      workspaceId: 'main',
      cwd: '/fixture/main',
      createdAt: i + 1
    }))
  }
  let firstSnapshot: ((value: unknown) => void) | undefined
  let snapshotCount = 0
  let interruptPending = false
  const deletions: unknown[] = []
  const inputs: unknown[] = []
  const attachments: string[] = []
  let holdAttach = false
  let finishAttach: (() => void) | undefined
  let viewerId = ''
  let reads = 0
  configureRemote({
    blocked: new Set(),
    send(channel, arg, client) {
      viewerId = client
      if (channel === 'pty:view' && arg && typeof arg === 'object' && 'agentId' in arg)
        viewPty(client, typeof arg.agentId === 'string' ? arg.agentId : null)
      if (channel === 'pty:sync' && state.agents.length > 2)
        post(client, 'pty:exit', { agentId: 'offline', exitCode: 0 })
      if (channel === 'pty:input') inputs.push(arg)
      if (channel === 'pty:sync') post(client, 'pty:state', { agentId: 'shell-1', state: 'waiting', activity: null })
    },
    async invoke(channel, arg, client) {
      if (channel === 'shares:read') {
        reads++
        const { id, offset } = parseInput(channel, arg)
        return fileShares.read(client, id, offset)
      }
      if (channel === 'state:load') {
        if (++snapshotCount === 1)
          return new Promise((resolve) => {
            firstSnapshot = resolve
          })
        return state
      }
      if (channel === 'config:get') return { agentKinds: [] }
      if (channel === 'terminal:attach') {
        assert(arg && typeof arg === 'object' && 'id' in arg)
        const agent = state.agents.find((a) => a.id === arg.id)
        assert(agent)
        attachments.push(agent.id)
        if (holdAttach) {
          holdAttach = false
          await new Promise<void>((resolve) => {
            finishAttach = resolve
          })
          finishAttach = undefined
        }
        return { ...agent, projectRoot: project.rootPath }
      }
      if (channel === 'recent:load' || channel === 'ports:list') return []
      if (channel === 'git:repoRoot') return project.rootPath
      if (channel === 'git:worktreeBranches') return []
      if (channel === 'git:summary') return { dirty: 'malformed' }
      if (channel === 'git:worktreeStatus') return { dirty: !!deletions.length, hasOwnCommits: !deletions.length }
      if (channel === 'workspace:delete') {
        assert(arg && typeof arg === 'object' && 'workspaceId' in arg)
        deletions.push(arg)
        state.agents = state.agents.filter((a) => a.workspaceId !== arg.workspaceId)
        state.workspaces = state.workspaces.filter((w) => w.id !== arg.workspaceId)
        return { branchKept: true }
      }
      if (channel === 'chat:pending') {
        if (!interruptPending) return {}
        interruptPending = false
        return new Promise((resolve) => {
          deferred = resolve
        })
      }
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
      if (msg.t === 'signal' && msg.to === route)
        socket?.send(JSON.stringify({ t: 'signal', from: session, signal: msg.signal }))
    },
    () => {
      throw new Error('Host RTC process stopped')
    },
    () => {}
  )
  peers.handle({
    t: 'peers',
    session,
    peers: [{ id: viewer, role: 'viewer', name: 'Browser', session: '', granted: true, invited: false }]
  })
  sockets.on('connection', (ws, req) => {
    assert.equal(req.url, '/i/' + host + '/ws?v=' + PROTOCOL)
    socket = ws
    const stream = (route = crypto.randomUUID())
    ws.on('message', (data) => {
      if (data.toString() === 'ping') return ws.send('pong')
      const msg = readFromViewer(JSON.parse(data.toString()))
      assert(msg)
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
    await until(() => !!firstSnapshot, 'initial snapshot in flight')
    const initialRoute = route
    socket?.terminate()
    await until(
      async () =>
        direct &&
        route !== initialRoute &&
        (await evaluate(`document.querySelectorAll('[title="Delete workspace"]').length===2`)),
      'renderer mount after interrupted startup'
    )
    assert.equal(snapshotCount, 2)
    firstSnapshot?.(state)
    await evaluate('checkRecovery()')
    assert.deepEqual(await evaluate('vide.stateLoad()'), state)
    assert.deepEqual(inputs, [{ agentId: 'fixture', data: 'visible' }])
    assert.equal(await evaluate("vide.gitSummary('/').then(()=> 'unexpected success',err=>err.name)"), 'ZodError')
    interruptPending = true
    const pending = evaluate("vide.chatPending().then(()=> 'unexpected success',err=>err.message)")
    await until(() => !!deferred, 'in-flight RPC')
    const previous = route
    const beforeReconnect = snapshotCount
    socket?.terminate()
    assert.equal(await pending, 'Connection lost')
    state.agents.push({
      id: 'offline',
      title: 'Offline task',
      workspaceId: 'first',
      kindId: 'shell',
      cwd: '/fixture/first',
      createdAt: 3
    })
    await until(() => route !== previous && direct && snapshotCount > beforeReconnect, 'automatic pinned reconnect')
    assert.equal(confirmations, 1)
    deferred?.({ all: 1 })
    assert.deepEqual(await evaluate('vide.stateLoad()'), state)
    const beforeSwitch = attachments.length
    await evaluate('checkViewerTerminals()')
    assert(attachments.length > beforeSwitch)
    assert(attachments.every((id) => id === 'shell-0'))
    await evaluate('checkDeletionDialogs()')
    assert.deepEqual(deletions, [
      { workspaceId: 'first', branchAction: 'keep' },
      { workspaceId: 'second', branchAction: 'auto' }
    ])
    browser.setContentSize(420, 820)
    post(viewerId, 'pty:state', { agentId: 'shell-0', state: 'disconnected', activity: null })
    await evaluate('checkDisconnectedComposer(true)')
    post(viewerId, 'pty:state', { agentId: 'shell-0', state: 'idle', activity: null })
    const composerReady = () =>
      evaluate(
        "document.querySelector('.dock textarea')?.value==='try again' && !!document.querySelector('.dock [aria-label=Send]:enabled')"
      )
    await until(composerReady, 'composer draft after terminal recovery')
    browser.setContentSize(1100, 820)
    await until(() => evaluate("!document.querySelector('.dock textarea')"), 'wide terminal')
    browser.setContentSize(420, 820)
    await until(composerReady, 'composer draft after remount')

    const report = join(app.getPath('userData'), 'report.txt')
    writeFileSync(report, 'old')
    await fileShares.add('shell-0', report)
    await until(() => evaluate("document.body.innerText.includes('Shared files')"), 'mobile file offer')
    await evaluate(
      "Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Shared files')).click()"
    )
    await until(() => evaluate("document.body.innerText.includes('report.txt')"), 'file metadata')
    assert.equal(reads, 0)
    writeFileSync(report, 'x'.repeat(FILE_CHUNK_BYTES - 1) + '🍀')
    await evaluate(
      "Array.from(document.querySelectorAll('.sheet-panel button')).find(b => b.textContent === 'View').click()"
    )
    await until(
      () => evaluate("document.querySelector('.sheet-panel pre')?.textContent.endsWith('🍀')"),
      'shared file preview'
    )
    assert.equal(reads, 2)
    assert.equal(await evaluate("document.querySelector('.sheet-panel a').download"), 'report.txt')
    fileShares.clear('shell-0')
    await until(() => evaluate("!document.querySelector('.sheet-panel pre')"), 'withdrawn offer')
    await evaluate("document.querySelector('.sheet-panel button').click()")
    console.log('Verified opt-in mobile file preview and withdrawal over WebRTC')

    // Let RTC reconnect and metadata arrive before the PTY is writable.
    const beforeAttach = inputs.length
    holdAttach = true
    socket?.terminate()
    await until(() => direct && !!finishAttach, 'pending terminal attachment after reconnect')
    post(viewerId, 'pty:state', { agentId: 'shell-0', state: 'idle', activity: null })
    await evaluate('checkDisconnectedComposer(false)')
    finishAttach?.()
    await until(composerReady, 'composer enabled after attachment')
    assert.equal(inputs.length, beforeAttach)
    await evaluate("document.querySelector('.dock [aria-label=Send]').click()")
    await until(() => inputs.length >= beforeAttach + 2, 'mobile submission')
    assert.deepEqual(inputs.slice(beforeAttach), [
      { agentId: 'shell-0', data: 'try again' },
      { agentId: 'shell-0', data: '\r' }
    ])
    assert.equal(await evaluate("document.querySelector('.dock textarea').value"), '')
    browser.setContentSize(1100, 820)
    await until(() => evaluate("!document.querySelector('.dock textarea')"), 'wide terminal with keyboard')
    const beforeKeys = inputs.length
    holdAttach = true
    await evaluate(`document.querySelector('button[title="Database migration"]').click()`)
    await until(() => !!finishAttach, 'pending wide terminal attachment')
    await evaluate('checkEarlyInput()')
    assert.equal(inputs.length, beforeKeys)
    finishAttach?.()
    await until(() => inputs.length >= beforeKeys + 2, 'wide terminal input after attach')
    assert.deepEqual(inputs.slice(beforeKeys), [
      { agentId: 'shell-1', data: 'echo hello' },
      { agentId: 'shell-1', data: '\x1b\r' }
    ])
    assert(permit)
    permit([])
    assert.equal(direct, false)
    await until(
      () => evaluate("document.body.innerText.includes('Reconnecting')"),
      'viewer disconnect after revocation'
    )
    console.log(
      'Verified browser pairing, interrupted startup and RPC, pinned reconnect, terminal focus, saved titles, deletion dialogs, mobile draft recovery, early terminal input and revocation'
    )
  } finally {
    browser.destroy()
    peers.leave()
    for (const ws of sockets.clients) ws.terminate()
    sockets.close()
    server.close()
  }
}
