import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { randomBytes, createHash } from 'node:crypto'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const adminToken = 'test'.repeat(12)
const origin = 'https://relay.example'
const script = (await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', external: ['cloudflare:*'], write: false })).outputFiles[0].text
async function until(fn) {
  for (let i = 0; i < 150; i++) {
    if (await fn()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for ' + fn)
}
function setup(t, token = adminToken) {
  const options = token => convertV4MiniflareOptions({
    modules: true, script, compatibilityDate: '2026-10-01',
    durableObjects: { INSTANCE: { className: 'Instance', useSQLite: true }, REGISTRY: { className: 'Registry', useSQLite: true } },
    bindings: token === null ? {} : { ADMIN_TOKEN: token }
  })
  const mf = new Miniflare(options(token))
  const redeploy = token => mf.setOptions(options(token))
  t.after(() => mf.dispose())
  const request = (path, headers = {}, init = {}) => mf.dispatchFetch(origin + path, { headers, ...init })
  const post = (action, data, headers = {}) => request('/api/' + action, { origin, 'content-type': 'application/json', ...headers }, { method: 'POST', body: JSON.stringify(data) })
  const admin = (action, data = {}, key = adminToken) => post('admin', { action, ...data }, { authorization: 'Bearer ' + key })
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
    const res = await request('/host?v=1', { authorization, upgrade: 'websocket' })
    assert.equal(res.status, 101)
    const ws = res.webSocket
    const client = { id, authorization, messages: [], peers: null, ws, send: msg => ws.send(JSON.stringify(msg)) }
    ws.addEventListener('message', e => {
      const m = typeof e.data === 'string' ? JSON.parse(e.data) : Buffer.from(e.data)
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

test('activation is code-bound and single-use, and an enrollment key is never a host credential', async t => {
  const { request, post, start, create } = setup(t)
  const { key: a } = await create('A')
  const { key: b } = await create('B')
  const { id, code, authorization } = await start('Desk')
  assert.equal((await request('/api/status', { authorization })).status, 202)
  assert.equal((await post('activate', { id, code: 'wrong', token: a })).status, 401)
  assert.equal((await post('activate', { id, code, token: a })).status, 204)
  assert.equal((await post('activate', { id, code, token: b })).status, 401)
  assert.equal((await request('/api/status', { authorization })).status, 204)
  assert.equal((await request('/host?v=1', { authorization: 'Bearer ' + a, upgrade: 'websocket' })).status, 401)
  assert.equal((await post('leave', {}, { authorization })).status, 204)
  assert.equal((await request('/api/status', { authorization })).status, 401)
})

test('cancellation and five incorrect codes invalidate pending enrollment', async t => {
  const { request, post, start, create } = setup(t)
  const { key: a } = await create('A')
  const first = await start('Desk')
  const second = await start('Desk')
  const authorization = first.authorization
  assert.equal((await post('leave', {}, { authorization: second.authorization.replace(second.id, first.id) })).status, 401)
  assert.equal((await request('/api/status', { authorization })).status, 202)
  assert.equal((await post('leave', {}, { authorization })).status, 204)
  assert.equal((await post('activate', { id: first.id, code: first.code, token: a })).status, 401)
  for (let i = 0; i < 5; i++) {
    assert.equal((await post('activate', { id: second.id, code: 'wrong', token: a })).status, 401)
  }
  assert.equal((await post('activate', { id: second.id, code: second.code, token: a })).status, 401)
  assert.equal((await request('/api/status', { authorization: second.authorization })).status, 401)
})

test('isolates networks and only routes approved desktop requests and replies', async t => {
  const { host, admin, create } = setup(t)
  const { id: networkId, key: a } = await create('A')
  const { key: b } = await create('B')
  const studio = await host('studio', a), mini = await host('mini', a), other = await host('other', b)
  await until(() => studio.peers.length === 1)
  assert.deepEqual(studio.peers.map(p => p.name), ['mini'])
  assert.deepEqual(other.peers, [])
  const to = studio.peers[0].session
  const from = mini.peers[0].session
  studio.send({ t: 'peer', to, body: { t: 'overview' } })
  studio.send({ t: 'access', ids: [mini.id] })
  studio.send({ t: 'peer', to, body: { t: 'overview' } })
  studio.ws.send(Buffer.from('!' + to + 'terminal'))
  await until(() => mini.messages.length >= 2)
  assert.deepEqual(mini.messages[0], { t: 'peer', from, body: { t: 'overview' } })
  assert.equal(mini.messages[1].toString(), '!' + from + 'terminal')
  mini.send({ t: 'peer', to: from, body: { t: 'overview' } })
  mini.send({ t: 'peer', to: from, body: { t: 'invoke', ch: 'state:load' } })
  await until(() => studio.messages.length)
  assert.deepEqual(studio.messages.map(m => m.body.t), ['invoke'])
  assert.equal((await admin('revokeDevice', { networkId, deviceId: mini.id })).status, 204)
  await until(() => !studio.peers.length)
  assert.deepEqual(other.messages, [])
})

test('phone is a viewer only, denied until allowed and disconnected on revocation', async t => {
  const { host, phone, request, admin, create } = setup(t)
  const { id: networkId, key: a } = await create('A')
  const desk = await host('desk', a)
  const viewer = await phone(a)
  await until(() => desk.peers.length === 1)
  assert.equal(desk.peers[0].role, 'viewer')
  assert.equal(desk.peers[0].session, '')
  const headers = { origin, cookie: viewer.cookie, upgrade: 'websocket' }
  const path = '/i/' + desk.id + '/ws'
  assert.equal((await request('/host', headers)).status, 401)
  assert.equal((await request(path, headers)).status, 403)
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await viewer.devices()).hosts[0].allowed)
  assert.equal((await request(path, { ...headers, origin: 'https://other.example' })).status, 403)
  const res = await request(path, headers)
  assert.equal(res.status, 101)
  const ws = res.webSocket
  const output = []
  ws.addEventListener('message', e => output.push(Buffer.from(e.data).toString()))
  ws.accept()
  ws.send('hello')
  await until(() => desk.messages.length === 2)
  assert.equal(desk.messages[0].viewer, viewer.id)
  assert.equal(desk.messages[1].data, 'hello')
  desk.ws.send(Buffer.from(desk.messages[0].id + 'terminal'))
  await until(() => output.length)
  assert.deepEqual(output, ['terminal'])
  desk.send({ t: 'access', ids: [] })
  await until(() => ws.readyState > 1)
  assert.equal((await request(path, headers)).status, 403)
  assert.equal((await admin('revokeDevice', { networkId, deviceId: viewer.id })).status, 204)
  assert.equal((await request('/api/devices', { cookie: viewer.cookie })).status, 401)
})

test('requires a configured admin secret, distinct from enrollment and device credentials', async t => {
  for (const token of [null, 'short', ' '.repeat(64)]) {
    const { admin } = setup(t, token)
    assert.equal((await admin('list')).status, 503)
  }
  const { admin, post, create, host } = setup(t)
  assert.deepEqual(await (await admin('list')).json(), [])
  const { key } = await create('Team')
  const desk = await host('desk', key)
  assert.equal((await post('admin', { action: 'list' })).status, 401)
  assert.equal((await admin('list', {}, key)).status, 401)
  assert.equal((await post('admin', { action: 'list' }, { authorization: desk.authorization })).status, 401)
  assert.equal((await post('admin', { action: 'list' }, { origin: 'https://other.example', authorization: 'Bearer ' + adminToken })).status, 403)
  assert.equal((await post('revoke', { token: key, id: desk.id })).status, 404)
  assert.equal((await post('join', { token: adminToken, name: 'Phone' })).status, 401)
})

test('rotate and revoke keys without disconnecting enrolled devices or revealing stored secrets', async t => {
  const { admin, create, post, host, phone, request } = setup(t)
  const { id: networkId, key } = await create('Work')
  const desk = await host('desk', key)
  const details = async () => (await admin('details', { networkId })).json()
  const { key: second } = await (await admin('issue', { networkId, name: 'Tablet' })).json()
  const data = await details()
  assert.equal(data.keys.length, 2)
  assert.deepEqual(Object.keys(data.devices[0]).sort(), ['id', 'name', 'role'])
  for (const secret of [key, second, adminToken]) {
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

test('registry, keys and device memberships survive Worker reload and admin token rotation', async t => {
  const { admin, create, phone, redeploy } = setup(t)
  const { id: networkId, key } = await create('Studio')
  const viewer = await phone(key)
  const next = randomBytes(32).toString('hex')
  await redeploy(next)
  assert.equal((await admin('list')).status, 401)
  const result = await (await admin('details', { networkId }, next)).json()
  assert.equal(result.name, 'Studio')
  assert.equal(result.devices[0].id, viewer.id)
  assert.equal((await viewer.devices()).device.id, viewer.id)
  await phone(key)
})

test('deleting a network revokes all credentials and closes live connections in that network only', async t => {
  const { admin, create, post, host, phone, request } = setup(t)
  const { id: networkId, key } = await create('Work')
  const desk = await host('desk', key)
  const viewer = await phone(key)
  const other = await create('Home')
  const unaffected = await host('home', other.key)
  desk.send({ t: 'access', ids: [viewer.id] })
  await until(async () => (await viewer.devices()).hosts[0].allowed)
  const ws = (await request('/i/' + desk.id + '/ws', { cookie: viewer.cookie, origin, upgrade: 'websocket' })).webSocket
  const closed = []
  ws.addEventListener('close', e => closed.push(['viewer', e.code]))
  desk.ws.addEventListener('close', e => closed.push(['desktop', e.code]))
  ws.accept()
  ws.send('connected')
  await until(() => desk.messages.some(m => m.data === 'connected'))
  assert.equal((await admin('delete', { networkId, confirm: 'wrong' })).status, 400)
  assert.equal((await admin('delete', { networkId, confirm: 'Work' })).status, 204)
  await until(() => closed.length === 2)
  assert.deepEqual(closed.sort(), [['desktop', 4001], ['viewer', 4001]])
  assert.deepEqual(await (await admin('list')).json(), [{ name: 'Home', id: other.id }])
  assert.equal((await post('join', { name: 'Old', token: key })).status, 401)
  assert.equal((await request('/api/status', { authorization: desk.authorization })).status, 401)
  assert.equal((await request('/api/devices', { cookie: viewer.cookie })).status, 401)
  assert.equal((await request('/api/status', { authorization: unaffected.authorization })).status, 204)
})
