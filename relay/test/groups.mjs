import { PROTOCOL, readToHost, readToViewer } from '../../src/shared/protocol.ts'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { randomBytes, createHash } from 'node:crypto'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

// Simulate Access entirely inside the local Worker test. The Worker uses
// the production verifier and fetches the test team's public key via Miniflare.
const issuer = 'https://vide-test.cloudflareaccess.com'
const access = { ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: 'vide-admin' }
const assertionHeader = 'Cf-Access-Jwt-Assertion'
const signing = await generateKeyPair('RS256')
const jwks = { keys: [{ ...(await exportJWK(signing.publicKey)), alg: 'RS256', kid: 'local' }] }
function identity(overrides = {}, key = signing.privateKey) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    iss: issuer,
    aud: [access.ACCESS_AUD],
    type: 'app',
    sub: 'administrator',
    email: 'admin@example.org',
    iat: now,
    nbf: now,
    exp: now + 600,
    ...overrides
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'local' })
    .sign(key)
}
const assertion = await identity()
const origin = 'https://relay.example'
const script = (
  await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', external: ['cloudflare:*'], write: false })
).outputFiles[0].text
async function until(fn) {
  for (let i = 0; i < 150; i++) {
    if (await fn()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for ' + fn)
}
function setup(t, config = access, assets = async (req) => new Response(new URL(req.url).pathname)) {
  const options = (bindings) =>
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: '2026-10-01',
      durableObjects: {
        INSTANCE: { className: 'Instance', useSQLite: true },
        REGISTRY: { className: 'Registry', useSQLite: true }
      },
      bindings,
      outboundService: async (req) => {
        assert.equal(req.url, issuer + '/cdn-cgi/access/certs')
        return Response.json(jwks)
      },
      serviceBindings: { ASSETS: assets }
    })
  const mf = new Miniflare(options(config))
  const redeploy = (bindings) => mf.setOptions(options(bindings))
  t.after(() => mf.dispose())
  const request = (path, headers = {}, init = {}) => mf.dispatchFetch(origin + path, { headers, ...init })
  const post = (action, data, headers = {}) =>
    request(
      '/api/' + action,
      { origin, 'content-type': 'application/json', ...headers },
      { method: 'POST', body: JSON.stringify(data) }
    )
  const admin = (action, data = {}, jwt = assertion) => post('admin', { action, ...data }, { [assertionHeader]: jwt })
  async function create(name) {
    const { id } = await (await admin('create', { name })).json()
    const { key } = await (await admin('issue', { networkId: id, name: 'Enrollment' })).json()
    return { id, key }
  }
  async function start(name) {
    const key = randomBytes(32).toString('hex')
    const hash = createHash('sha256').update(key).digest('hex')
    const res = await post('start', { name, hash })
    assert.equal(res.status, 200)
    const { id, code } = await res.json()
    return { id, code, authorization: 'Bearer ' + id + '.' + key }
  }
  async function host(name, token) {
    const { id, code, authorization } = await start(name)
    assert.equal((await post('activate', { id, code, token })).status, 204)
    const res = await request('/host?v=' + PROTOCOL, { authorization, upgrade: 'websocket' })
    assert.equal(res.status, 101)
    const ws = res.webSocket
    const client = { id, authorization, messages: [], peers: null, ws, send: (msg) => ws.send(JSON.stringify(msg)) }
    ws.addEventListener('message', (e) => {
      const m = typeof e.data === 'string' ? JSON.parse(e.data) : Buffer.from(e.data)
      assert.deepEqual(readToHost(m), m)
      if (m.t === 'peers') client.peers = m.peers
      else client.messages.push(m)
    })
    ws.accept()
    await until(() => client.peers)
    return client
  }
  async function phone(token) {
    const res = await post('join', { token, name: 'Phone' })
    assert.equal(res.status, 204)
    const set = res.headers.get('set-cookie')
    assert.match(set, /HttpOnly; Secure; SameSite=Strict/)
    const cookie = set.split(';')[0]
    const devices = async () => (await request('/api/devices', { cookie })).json()
    const { device } = await devices()
    return { cookie, devices, id: device.id }
  }
  return { request, post, start, host, phone, admin, create, redeploy }
}

test('activation is code-bound and single-use, and an enrollment key is never a host credential', async (t) => {
  const { request, post, start, create } = setup(t)
  const { key: a } = await create('A')
  const { key: b } = await create('B')
  const { id, code, authorization } = await start('Desk')
  assert.equal((await request('/api/status', { authorization })).status, 202)
  assert.equal((await post('activate', { id, code: 'wrong', token: a })).status, 401)
  assert.equal((await post('activate', { id, code, token: a })).status, 204)
  assert.equal((await post('activate', { id, code, token: b })).status, 401)
  assert.equal((await request('/api/status', { authorization })).status, 204)
  assert.equal((await request('/host?v=' + (PROTOCOL - 1), { authorization, upgrade: 'websocket' })).status, 409)
  assert.equal(
    (await request('/host?v=' + PROTOCOL, { authorization: 'Bearer ' + a, upgrade: 'websocket' })).status,
    401
  )
  assert.equal((await post('leave', {}, { authorization })).status, 204)
  assert.equal((await request('/api/status', { authorization })).status, 401)
})

test('cancellation and five incorrect codes invalidate pending enrollment', async (t) => {
  const { request, post, start, create } = setup(t)
  const { key: a } = await create('A')
  const first = await start('Desk')
  const second = await start('Desk')
  const authorization = first.authorization
  assert.equal(
    (await post('leave', {}, { authorization: second.authorization.replace(second.id, first.id) })).status,
    401
  )
  assert.equal((await request('/api/status', { authorization })).status, 202)
  assert.equal((await post('leave', {}, { authorization })).status, 204)
  assert.equal((await post('activate', { id: first.id, code: first.code, token: a })).status, 401)
  for (let i = 0; i < 5; i++) {
    assert.equal((await post('activate', { id: second.id, code: 'wrong', token: a })).status, 401)
  }
  assert.equal((await post('activate', { id: second.id, code: second.code, token: a })).status, 401)
  assert.equal((await request('/api/status', { authorization: second.authorization })).status, 401)
})

const ice = {
  kind: 'ice',
  attempt: 'a'.repeat(36),
  candidate: 'candidate:123 1 udp 100 192.0.2.1 5555 typ host',
  mid: '0'
}

test('isolates networks and routes only signaling after a directional grant', async (t) => {
  const { host, admin, create } = setup(t)
  const { id: networkId, key: a } = await create('A')
  const { key: b } = await create('B')
  const studio = await host('studio', a),
    mini = await host('mini', a),
    other = await host('other', b)
  await until(() => studio.peers.length === 1)
  assert.deepEqual(
    studio.peers.map((p) => p.name),
    ['mini']
  )
  assert.deepEqual(other.peers, [])
  const to = studio.peers[0].session
  const from = mini.peers[0].session
  studio.send({ t: 'signal', to, signal: ice })
  studio.send({ t: 'access', ids: [mini.id] })
  await until(() => mini.peers[0].invited && studio.peers[0].granted)
  assert.equal(mini.peers[0].granted, false)
  studio.send({ t: 'peer', to, body: { t: 'overview' } })
  studio.ws.send(Buffer.from('!' + to + 'terminal'))
  studio.send({ t: 'signal', to, signal: { ...ice, mid: 'invalid' } })
  studio.send({ t: 'signal', to, signal: { ...ice, extra: 'private' } })
  mini.send({ t: 'peer', to: from, body: { t: 'invoke', ch: 'state:load' } })
  mini.send({ t: 'signal', to: from, signal: ice })
  await until(() => mini.messages.length && studio.messages.length)
  assert.deepEqual(mini.messages, [{ t: 'signal', from, signal: ice }])
  assert.deepEqual(studio.messages, [{ t: 'signal', from: to, signal: ice }])
  const [offerer, answerer] = studio.id < mini.id ? [studio, mini] : [mini, studio]
  answerer.send({ t: 'signal', to: answerer.peers[0].session, signal: { kind: 'request-offer', extra: 'private' } })
  await until(() => offerer.messages.length === 2)
  assert.deepEqual(offerer.messages[1], {
    t: 'signal',
    from: offerer.peers[0].session,
    signal: { kind: 'request-offer' }
  })
  assert.equal((await admin('revokeDevice', { networkId, deviceId: mini.id })).status, 204)
  await until(() => !studio.peers.length)
  assert.deepEqual(other.messages, [])
})

test('a replaced host stays temporarily unavailable until it restores viewer access', async (t) => {
  const { host, phone, request, create } = setup(t)
  const { key } = await create('A')
  const desk = await host('desktop', key)
  const viewer = await phone(key)
  const ping = async () => (await request('/i/' + desk.id + '/ping', { cookie: viewer.cookie })).status
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await ping()) === 204)
  const replacement = await request('/host?v=' + PROTOCOL, { authorization: desk.authorization, upgrade: 'websocket' })
  assert.equal(replacement.status, 101)
  replacement.webSocket.accept()
  assert.equal(await ping(), 503)
  replacement.webSocket.send(JSON.stringify({ t: 'access', ids: [viewer.id] }))
  await until(async () => (await ping()) === 204)
  replacement.webSocket.send(JSON.stringify({ t: 'access', ids: [] }))
  await until(async () => (await ping()) === 403)
})

test('serves the built viewer for a matching host and rejects an incompatible bundle', async (t) => {
  let mismatch = false
  const { host, phone, request, create } = setup(t, access, async (req) => {
    const path = new URL(req.url).pathname
    if (mismatch && path === '/app/protocol.txt') return new Response(String(PROTOCOL + 1))
    return new Response(await readFile('public' + path))
  })
  const { key } = await create('A')
  const desk = await host('desktop', key)
  const viewer = await phone(key)
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await viewer.devices()).hosts[0].allowed)
  const path = '/i/' + desk.id + '/'
  const open = () => request(path, { cookie: viewer.cookie }, { redirect: 'manual' })
  const res = await open()
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.match(html, /id="root"/)
  const entry = html.match(/<script[^>]+src="\.\/(assets\/[^"]+\.js)"/)?.[1]
  assert.ok(entry)
  const scriptResponse = await request(path + entry, { cookie: viewer.cookie })
  assert.equal(scriptResponse.status, 200)
  assert.equal(await scriptResponse.text(), await readFile('public/app/' + entry, 'utf8'))
  mismatch = true
  assert.equal((await open()).status, 409)
})

test('phone is a viewer only, denied until allowed and disconnected on revocation', async (t) => {
  const { host, phone, request, admin, create } = setup(t)
  const { id: networkId, key: a } = await create('A')
  const desk = await host('desk', a)
  const viewer = await phone(a)
  await until(() => desk.peers.length === 1)
  assert.equal(desk.peers[0].role, 'viewer')
  assert.equal(desk.peers[0].session, '')
  const headers = { origin, cookie: viewer.cookie, upgrade: 'websocket' }
  const path = '/i/' + desk.id + '/ws?v=' + PROTOCOL
  assert.equal((await request('/host', headers)).status, 401)
  assert.equal((await request(path, headers)).status, 503)
  desk.send({ t: 'access', ids: [] })
  await until(async () => (await request(path, headers)).status === 403)
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await viewer.devices()).hosts[0].allowed)
  assert.equal((await request(path, { ...headers, origin: 'https://other.example' })).status, 403)
  const res = await request(path, headers)
  assert.equal(res.status, 101)
  const ws = res.webSocket
  const output = []
  ws.addEventListener('message', (e) => output.push(Buffer.from(e.data).toString()))
  ws.accept()
  ws.send(JSON.stringify({ t: 'invoke', ch: 'state:load' }))
  ws.send(JSON.stringify({ t: 'signal', signal: ice }))
  await until(() => desk.messages.length === 2)
  const stream = desk.messages[0].id
  assert.equal(desk.messages[0].viewer, viewer.id)
  assert.deepEqual(desk.messages[1], { t: 'signal', from: stream, signal: ice })
  desk.ws.send(Buffer.from(stream + 'terminal'))
  desk.send({ t: 'msg', id: stream, data: 'terminal' })
  desk.send({ t: 'signal', to: stream, signal: ice })
  await until(() => output.length >= 2)
  const [welcome, signal] = output.map((value) => JSON.parse(value))
  assert.equal(welcome.stream, stream)
  assert.equal(welcome.id, viewer.id)
  assert.deepEqual(readToViewer(welcome), welcome)
  assert.deepEqual(readToViewer(signal), signal)
  assert.deepEqual(signal, { t: 'signal', from: welcome.session, signal: ice })
  assert.equal(output.length, 2)
  assert.equal((await request('/i/' + desk.id + '/ws', headers)).status, 409)
  desk.send({ t: 'access', ids: [] })
  await until(() => ws.readyState > 1)
  assert.equal((await request(path, headers)).status, 403)
  assert.equal((await admin('revokeDevice', { networkId, deviceId: viewer.id })).status, 204)
  assert.equal((await request('/api/devices', { cookie: viewer.cookie })).status, 401)
})

test('admin page and API require a configured Access application', async (t) => {
  for (const config of [{}, { ACCESS_AUD: 'vide-admin' }, { ...access, ACCESS_TEAM_DOMAIN: 'example.org' }]) {
    const { admin, request } = setup(t, config)
    assert.equal((await admin('list')).status, 503)
    assert.equal((await request('/admin', { [assertionHeader]: assertion })).status, 503)
  }
  const { request, admin, post, create, host } = setup(t)
  assert.equal((await request('/admin')).status, 403)
  const page = await request('/admin', { [assertionHeader]: assertion })
  assert.equal(page.status, 200)
  assert.equal(await page.text(), '/admin.html')
  assert.equal(page.headers.get('cache-control'), 'no-store')
  for (const path of ['/manage', '/admin.html', '/admin/']) {
    const res = await request(path, {}, { redirect: 'manual' })
    assert.equal(res.headers.get('location'), origin + '/admin')
  }
  assert.deepEqual(await (await admin('list')).json(), [])
  const { key } = await create('Team')
  const desk = await host('desk', key)
  for (const headers of [
    {},
    { authorization: 'Bearer ' + key },
    { authorization: desk.authorization },
    { 'Cf-Access-Authenticated-User-Email': 'admin@example.org' },
    { origin: 'https://other.example', [assertionHeader]: assertion }
  ]) {
    assert.equal((await post('admin', { action: 'list' }, headers)).status, 403)
  }
  assert.equal((await post('revoke', { token: key, id: desk.id })).status, 404)
  assert.equal((await post('join', { token: assertion, name: 'Phone' })).status, 401)
})

test('only signed, current Access user identities for the configured team and app are accepted', async (t) => {
  const { admin, request } = setup(t)
  const other = await generateKeyPair('RS256')
  for (const invalid of [
    'invalid',
    await identity({}, other.privateKey),
    await identity({ iss: 'https://other.cloudflareaccess.com' }),
    await identity({ aud: ['other-app'] }),
    await identity({ exp: 1 }),
    await identity({ exp: undefined }),
    await identity({ nbf: Math.floor(Date.now() / 1000) + 3600 }),
    await identity({ type: 'org' }),
    await identity({ email: undefined }),
    await identity({ sub: '' })
  ]) {
    assert.equal((await admin('create', { name: 'Team' }, invalid)).status, 403)
    assert.equal((await request('/admin', { [assertionHeader]: invalid })).status, 403)
  }
  assert.deepEqual(await (await admin('list')).json(), [])
})

test('rotate and revoke keys without disconnecting enrolled devices or revealing stored secrets', async (t) => {
  const { admin, create, post, host, phone, request } = setup(t)
  const { id: networkId, key } = await create('Work')
  const desk = await host('desk', key)
  const details = async () => (await admin('details', { networkId })).json()
  const { key: second } = await (await admin('issue', { networkId, name: 'Tablet' })).json()
  const data = await details()
  assert.equal(data.keys.length, 2)
  assert.deepEqual(Object.keys(data.devices[0]).sort(), ['id', 'name', 'role'])
  for (const secret of [key, second, assertion]) {
    assert.ok(!JSON.stringify(data).includes(secret))
    assert.ok(!JSON.stringify(data).includes(createHash('sha256').update(secret).digest('hex')))
  }
  const other = await create('Home')
  assert.equal((await admin('revokeKey', { networkId: other.id, keyId: data.keys[0].id })).status, 404)
  assert.equal((await admin('rename', { networkId, name: 'Studio' })).status, 204)
  assert.equal((await details()).name, 'Studio')
  assert.equal((await admin('revokeKey', { networkId, keyId: data.keys[0].id })).status, 204)
  assert.equal((await post('join', { name: 'Old', token: key })).status, 401)
  const viewer = await phone(second)
  await until(() => desk.peers.length === 1)
  assert.equal((await admin('revokeKey', { networkId, keyId: data.keys[1].id })).status, 204)
  assert.equal((await post('join', { name: 'Old', token: second })).status, 401)
  assert.equal((await details()).keys.length, 0)
  assert.equal((await viewer.devices()).hosts[0].id, desk.id)
  assert.equal((await request('/api/status', { authorization: desk.authorization })).status, 204)
})

test('registry, keys and device memberships survive Worker reload and Access application change', async (t) => {
  const { admin, create, phone, redeploy } = setup(t)
  const { id: networkId, key } = await create('Studio')
  const viewer = await phone(key)
  await redeploy({})
  assert.equal((await admin('list')).status, 503)
  assert.equal((await viewer.devices()).device.id, viewer.id)
  const second = await phone(key)
  await redeploy({ ...access, ACCESS_AUD: 'updated-app' })
  const next = await identity({ aud: ['updated-app'] })
  assert.equal((await admin('list')).status, 403)
  const result = await (await admin('details', { networkId }, next)).json()
  assert.equal(result.name, 'Studio')
  assert.deepEqual(result.devices.map((d) => d.id).sort(), [viewer.id, second.id].sort())
  assert.equal((await viewer.devices()).device.id, viewer.id)
  await phone(key)
})

test('deleting a network revokes all credentials and closes live connections in that network only', async (t) => {
  const { admin, create, post, host, phone, request } = setup(t)
  const { id: networkId, key } = await create('Work')
  const desk = await host('desk', key)
  const viewer = await phone(key)
  const other = await create('Home')
  const unaffected = await host('home', other.key)
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await viewer.devices()).hosts[0].allowed)
  const ws = (
    await request('/i/' + desk.id + '/ws?v=' + PROTOCOL, { cookie: viewer.cookie, origin, upgrade: 'websocket' })
  ).webSocket
  const closed = []
  ws.addEventListener('close', (e) => closed.push(['viewer', e.code]))
  desk.ws.addEventListener('close', (e) => closed.push(['desktop', e.code]))
  ws.accept()
  ws.send(JSON.stringify({ t: 'signal', signal: ice }))
  await until(() => desk.messages.some((m) => m.t === 'signal'))
  assert.equal((await admin('delete', { networkId, confirm: 'wrong' })).status, 400)
  assert.equal((await admin('delete', { networkId, confirm: 'Work' })).status, 204)
  await until(() => closed.length === 2)
  assert.deepEqual(closed.sort(), [
    ['desktop', 4001],
    ['viewer', 4001]
  ])
  assert.deepEqual(await (await admin('list')).json(), [{ name: 'Home', id: other.id }])
  assert.equal((await post('join', { name: 'Old', token: key })).status, 401)
  assert.equal((await request('/api/status', { authorization: desk.authorization })).status, 401)
  assert.equal((await request('/api/devices', { cookie: viewer.cookie })).status, 401)
  assert.equal((await request('/api/status', { authorization: unaffected.authorization })).status, 204)
})
