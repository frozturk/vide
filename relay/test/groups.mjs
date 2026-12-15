import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { randomBytes, createHash } from 'node:crypto'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const a = 'a'.repeat(32), b = 'b'.repeat(32)
const origin = 'https://relay.example'
const script = (await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', external: ['cloudflare:*'], write: false })).outputFiles[0].text
async function until(fn) {
  for (let i = 0; i < 150; i++) {
    if (await fn()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for ' + fn)
}
function setup(t, tokens = JSON.stringify([a, b])) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script, compatibilityDate: '2026-10-01',
    durableObjects: { INSTANCE: { className: 'Instance', useSQLite: true } },
    bindings: tokens === null ? {} : { RELAY_TOKENS: tokens }
  }))
  t.after(() => mf.dispose())
  const request = (path, headers = {}, init = {}) => mf.dispatchFetch(origin + path, { headers, ...init })
  const post = (action, data, headers = {}) => request('/api/' + action, { origin, 'content-type': 'application/json', ...headers }, { method: 'POST', body: JSON.stringify(data) })
  async function start(name) {
    const key = randomBytes(32).toString('hex')
    const hash = createHash('sha256').update(key).digest('hex')
    const res = await post('start', { name, hash })
    assert.equal(res.status, 200)
    const { id, code } = await res.json()
    return { id, code, authorization: 'Bearer ' + id + '.' + key }
  }
  async function host(name, token = a) {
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
  async function phone(token = a) {
    const res = await post('join', { token, name: 'Phone' })
    assert.equal(res.status, 204)
    const set = res.headers.get('set-cookie')
    assert.match(set, /HttpOnly; Secure; SameSite=Strict/)
    const cookie = set.split(';')[0]
    const devices = async () => (await request('/api/devices', { cookie })).json()
    const { device } = await devices()
    return { cookie, devices, id: device.id }
  }
  return { request, post, start, host, phone }
}

test('activation is code-bound and single-use, and the shared token is never a host credential', async t => {
  const { request, post, start } = setup(t)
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
  const { request, post, start } = setup(t)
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
  const { host, post } = setup(t)
  const studio = await host('studio'), mini = await host('mini'), other = await host('other', b)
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
  assert.equal((await post('revoke', { token: a, id: mini.id })).status, 204)
  await until(() => !studio.peers.length)
  assert.deepEqual(other.messages, [])
})

test('phone is a viewer only, denied until allowed and disconnected on revocation', async t => {
  const { host, phone, request, post } = setup(t)
  const desk = await host('desk')
  const viewer = await phone()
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
  assert.equal((await post('revoke', { token: a, id: viewer.id })).status, 204)
  assert.equal((await request('/api/devices', { cookie: viewer.cookie })).status, 401)
})

for (const tokens of [null, 'invalid', '[]']) {
  test('no registration with ' + tokens + ' token configuration', async t => {
    const { post } = setup(t, tokens)
    assert.equal((await post('join', { token: a, name: 'Phone' })).status, 503)
  })
}
