import {
  PROTOCOL,
  readFromHost,
  readFromViewer,
  isDeviceId as isId,
  type ToViewer,
  type ToHost
} from '../../src/shared/protocol'
import { DurableObject } from 'cloudflare:workers'
import { requireAdmin, type AccessConfig } from './access'
import { Registry, digest, random, secret } from './registry'
export { Registry }

interface Env extends AccessConfig {
  INSTANCE: DurableObjectNamespace<Instance>
  ASSETS: Fetcher
  REGISTRY: DurableObjectNamespace<Registry>
}

type Role = 'desktop' | 'viewer'
interface Device {
  id: string
  name: string
  role: Role
  hash: string
}
interface Pending {
  device: Device
  code: string
  expires: number
  attempts: number
}
interface Host {
  id: string
  name: string
  session: string
  allowed: string[]
  accessReady: boolean
  protocol: string
}
const HASH = /^[a-f0-9]{64}$/
const COOKIE = '__Host-vide_client_v3'
const TTL = 300_000
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 64) : '')
const deny = (status = 401) => new Response('Access denied', { status })
const noContent = () => new Response(null, { status: 204 })
const json = (body: unknown) => Response.json(body)
const safe = ({ id, name, role }: Device) => ({ id, name, role })
const device = (env: Env, id: string) => env.INSTANCE.getByName('v2:device:' + id)
const network = (env: Env, id: string) => env.INSTANCE.getByName('v2:network:' + id)
const registry = (env: Env) => env.REGISTRY.getByName('registry')
const encoder = new TextEncoder()

function same(a: string, b: string) {
  return a.length === b.length && crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b))
}

// A device object tracks a short-lived activation and then only the routing
// key. Its network object owns credentials, membership and live connections.
export class Instance extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async begin(pending: Pending) {
    await this.ctx.storage.put('pending', pending)
    await this.ctx.storage.setAlarm(pending.expires)
  }

  async alarm() {
    await this.ctx.storage.delete('pending')
  }

  async activate(code: string, networkId: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const p = await this.ctx.storage.get<Pending>('pending')
      if (!p || p.expires <= Date.now() || p.attempts >= 5) return false
      if (!same(code, p.code)) {
        await this.ctx.storage.put('pending', { ...p, attempts: p.attempts + 1 })
        return false
      }
      if (!(await network(this.env, networkId).add(p.device))) return false
      await this.ctx.storage.put('network', networkId)
      await this.ctx.storage.delete('pending')
      return true
    })
  }

  async registerViewer(d: Device, networkId: string) {
    if (!(await network(this.env, networkId).add(d))) return false
    await this.ctx.storage.put('network', networkId)
    return true
  }

  async location() {
    return (await this.ctx.storage.get<string>('network')) ?? ''
  }

  // Serialize cancellation with activation. If activation won the race,
  // route the request to the network for normal credential revocation.
  async resolveEnrollment(hash: string, cancel: boolean) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const key = await this.location()
      if (key) return key
      const pending = await this.ctx.storage.get<Pending>('pending')
      if (!pending || !same(pending.device.hash, hash)) return null
      if (cancel) await this.ctx.storage.delete('pending')
      else if (pending.attempts >= 5 || pending.expires <= Date.now()) return null
      return ''
    })
  }

  async add(d: Device) {
    if (await this.ctx.storage.get('retired')) return false
    await this.ctx.storage.put('member:' + d.id, d)
    await this.publish()
    return true
  }

  async retire() {
    await this.ctx.blockConcurrencyWhile(async () => {
      for (const ws of this.ctx.getWebSockets()) ws.close(4001, 'network removed')
      await this.ctx.storage.deleteAll()
      // Reject any enrollment already in flight when the network was removed.
      await this.ctx.storage.put('retired', true)
    })
  }

  async members() {
    return Array.from((await this.ctx.storage.list<Device>({ prefix: 'member:' })).values()).map(safe)
  }

  async revoke(id: string) {
    await this.ctx.storage.delete('member:' + id)
    this.disconnect(id, 4001)
    for (const ws of this.ctx.getWebSockets('device:' + id)) ws.close(4001, 'device removed')
    await this.publish()
  }

  private socket(tag: string) {
    return this.ctx.getWebSockets(tag).find((ws) => ws.readyState === WebSocket.OPEN)
  }

  private disconnect(id: string, code: number) {
    this.socket('host:' + id)?.close(code, 'disconnected')
    for (const ws of this.ctx.getWebSockets('target:' + id)) ws.close(code, 'disconnected')
  }

  private async publish() {
    const devices = await this.members()
    const active = this.ctx.getWebSockets('desktop').filter((ws) => ws.readyState === WebSocket.OPEN)
    const sessions = new Map<string, Host>()
    for (const ws of active) {
      const h: Host = ws.deserializeAttachment()
      sessions.set(h.id, h)
    }
    for (const ws of active) {
      const h: Host = ws.deserializeAttachment()
      if (h.protocol !== String(PROTOCOL)) {
        ws.close(4002, 'update Vide')
        continue
      }
      const peers = devices
        .filter((d) => d.id !== h.id)
        .map((d) => ({
          ...d,
          session: sessions.get(d.id)?.session ?? '',
          invited: sessions.get(d.id)?.allowed.includes(h.id) ?? false,
          granted: h.allowed.includes(d.id)
        }))
      ws.send(JSON.stringify({ t: 'peers', session: h.session, peers } satisfies ToHost))
    }
  }

  // This method is reachable only through the Worker's authenticated routing.
  async fetch(req: Request): Promise<Response> {
    const id = req.headers.get('x-vide-device')!
    const d = await this.ctx.storage.get<Device>('member:' + id)
    if (!d || !same(d.hash, req.headers.get('x-vide-hash')!)) return deny()
    const url = new URL(req.url)
    const upgrade = req.headers.get('upgrade')?.toLowerCase() === 'websocket'
    if (url.pathname === '/api/leave') {
      await this.revoke(id)
      return noContent()
    }
    if (d.role === 'desktop') {
      if (url.pathname === '/api/status') return noContent()
      if (url.pathname !== '/host' || !upgrade) return deny()
      if (url.searchParams.get('v') !== String(PROTOCOL)) return deny(409)
      this.disconnect(id, 1012)
      const session = crypto.randomUUID()
      const [client, server] = Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server, ['desktop', 'host:' + id, 'session:' + session])
      server.serializeAttachment({
        id,
        name: d.name,
        session,
        allowed: [],
        accessReady: false,
        protocol: url.searchParams.get('v') ?? ''
      } satisfies Host)
      await this.publish()
      return new Response(null, { status: 101, webSocket: client })
    }
    if (url.pathname === '/api/devices') {
      const hosts = (await this.members())
        .filter((x) => x.role === 'desktop')
        .map((x) => {
          const h: Host | undefined = this.socket('host:' + x.id)?.deserializeAttachment()
          return { ...x, online: !!h, allowed: h?.allowed.includes(id) ?? false }
        })
      return json({ device: safe(d), hosts })
    }
    if (!url.pathname.startsWith('/i/')) return deny()
    const [, , target, path] = url.pathname.split('/')
    const host = this.socket('host:' + target)
    if (!host) return deny(503)
    const h: Host = host.deserializeAttachment()
    // A replacement session has no grants until the host publishes its list.
    // A 403 here would tell open viewers to leave and discard their drafts.
    if (!h.accessReady) return deny(503)
    if (!h.allowed.includes(id)) return deny(403)
    if (path === 'ping' || !path) return new Response(null, { status: 204, headers: { 'x-vide-protocol': h.protocol } })
    if (path !== 'ws' || !upgrade) return deny()
    if (url.searchParams.get('v') !== String(PROTOCOL) || h.protocol !== String(PROTOCOL)) return deny(409)
    const stream = crypto.randomUUID()
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, ['device:' + id, 'target:' + target, 'viewer:' + stream])
    server.serializeAttachment({ viewer: id, target, stream, session: h.session })
    server.send(JSON.stringify({ t: 'welcome', id, stream, session: h.session } satisfies ToViewer))
    host.send(JSON.stringify({ t: 'open', id: stream, viewer: id } satisfies ToHost))
    return new Response(null, { status: 101, webSocket: client })
  }

  private viewer(host: Host, stream: string) {
    const ws = this.socket('viewer:' + stream)
    if (ws?.deserializeAttachment()?.session === host.session) return ws
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void | Promise<void> {
    const info = ws.deserializeAttachment()
    if (!info || ws.readyState !== WebSocket.OPEN) return
    if (typeof message !== 'string' || message.length > 65536) return
    let raw: unknown
    try {
      raw = JSON.parse(message)
    } catch {
      return
    }
    if (info.viewer) {
      const signal = readFromViewer(raw)?.signal
      const host = this.socket('session:' + info.session)
      if (!host || !host.deserializeAttachment().allowed.includes(info.viewer)) return ws.close(4001, 'access revoked')
      if (signal && signal.kind !== 'offer')
        host.send(JSON.stringify({ t: 'signal', from: info.stream, signal } satisfies ToHost))
      return
    }
    const h: Host = info
    if (this.socket('host:' + h.id) !== ws || h.protocol !== String(PROTOCOL)) return
    const msg = readFromHost(raw)
    if (!msg) return
    if (msg.t === 'access') {
      const allowed = msg.ids
      if (h.accessReady && JSON.stringify(allowed) === JSON.stringify(h.allowed)) return
      h.accessReady = true
      h.allowed = allowed
      ws.serializeAttachment(h)
      for (const client of this.ctx.getWebSockets('target:' + h.id)) {
        if (!h.allowed.includes(client.deserializeAttachment().viewer)) client.close(4001, 'access revoked')
      }
      return this.publish()
    }
    if (msg.t === 'close') return this.viewer(h, msg.id)?.close(4001, 'closed')
    const { signal } = msg
    const target = this.socket('session:' + msg.to)
    if (target) {
      const dest: Host = target.deserializeAttachment()
      if (target === ws || !(h.allowed.includes(dest.id) || dest.allowed.includes(h.id))) return
      if ((signal.kind === 'offer' && h.id > dest.id) || (signal.kind === 'answer' && h.id < dest.id)) return
      target.send(JSON.stringify({ t: 'signal', from: h.session, signal } satisfies ToHost))
    } else {
      const viewer = this.viewer(h, msg.to)
      if (viewer && h.allowed.includes(viewer.deserializeAttachment().viewer) && signal.kind !== 'answer') {
        viewer.send(JSON.stringify({ t: 'signal', from: h.session, signal } satisfies ToViewer))
      }
    }
  }

  async webSocketClose(ws: WebSocket) {
    const info = ws.deserializeAttachment()
    if (!info) return
    if (info.viewer) {
      this.socket('session:' + info.session)?.send(JSON.stringify({ t: 'close', id: info.stream } satisfies ToHost))
    } else {
      if (!this.socket('host:' + info.id)) this.disconnect(info.id, 1012)
      await this.publish()
    }
  }

  webSocketError(ws: WebSocket) {
    return this.webSocketClose(ws)
  }
}

function cookie(value: string) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${value ? 31536000 : 0}`
}

async function administer(env: Env, data: Record<string, unknown>) {
  const store = registry(env)
  const { action, networkId, keyId, deviceId } = data
  const name = cleanName(data.name)
  if (action === 'list') return json(await store.list())
  if (action === 'create' && name) return json({ id: await store.create(name) })
  if (!isId(networkId)) return deny(400)
  const details = await store.details(networkId)
  if (!details) return deny(404)
  const group = network(env, networkId)
  if (action === 'details') return json({ ...details, devices: await group.members() })
  if (action === 'rename' && name) return (await store.rename(networkId, name)) ? noContent() : deny(404)
  if (action === 'issue' && name) {
    const key = await store.issue(networkId, name)
    return key ? json({ key }) : deny(404)
  }
  if (action === 'revokeKey' && isId(keyId)) {
    return (await store.revokeKey(networkId, keyId)) ? noContent() : deny(404)
  }
  if (action === 'revokeDevice' && isId(deviceId)) {
    await group.revoke(deviceId)
    return noContent()
  }
  if (action === 'delete' && data.confirm === details.name) {
    await group.retire()
    await store.remove(networkId)
    return noContent()
  }
  return deny(400)
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname
  if (url.protocol !== 'https:') return deny(403)
  if (path === '/' || path === '/activate') return env.ASSETS.fetch(new URL('/index.html', url))
  if (path === '/manage' || path === '/admin.html' || path === '/admin/') {
    return Response.redirect(url.origin + '/admin', 302)
  }
  if (path === '/admin' || path === '/api/admin') {
    if (req.method !== (path === '/admin' ? 'GET' : 'POST')) return deny(405)
    if (path === '/api/admin' && req.headers.get('origin') !== url.origin) return deny(403)
    const denied = await requireAdmin(req, env)
    if (denied) return denied
    if (path === '/admin') return env.ASSETS.fetch(new URL('/admin.html', url))
  }
  const app = path.match(/^\/i\/([a-f0-9]{32})\/(.*)$/)
  if (app && app[2] && !['ws', 'ping'].includes(app[2])) {
    if (req.method !== 'GET') return deny(405)
    return env.ASSETS.fetch(new URL('/app/' + app[2], url))
  }

  const browser = req.headers.get('origin') === url.origin
  const post = req.method === 'POST'
  if (post && path !== '/api/leave') {
    if (!req.headers.get('content-type')?.startsWith('application/json') || (!browser && path !== '/api/start'))
      return deny(403)
    const raw = await req.text()
    if (raw.length > 4096) return deny(413)
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      return deny(400)
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return deny(400)
    if (path === '/api/admin') return administer(env, data)
    const name = cleanName(data.name)
    if (path === '/api/start') {
      if (!name || typeof data?.hash !== 'string' || !HASH.test(data.hash)) return deny(400)
      const id = random()
      const code = secret().slice(0, 8).toUpperCase()
      await device(env, id).begin({
        device: { id, name, role: 'desktop', hash: data.hash },
        code: await digest(code),
        expires: Date.now() + TTL,
        attempts: 0
      })
      return json({ id, code })
    }
    if (path !== '/api/activate' && path !== '/api/join') return deny(404)
    if (typeof data.token !== 'string' || !HASH.test(data.token)) return deny()
    const networkId = await registry(env).resolve(await digest(data.token))
    if (!networkId) return deny()
    if (path === '/api/activate' && isId(data.id) && typeof data.code === 'string') {
      return (await device(env, data.id).activate(await digest(data.code.trim().toUpperCase()), networkId))
        ? noContent()
        : deny()
    }
    if (path === '/api/join' && name) {
      const id = random()
      const credential = secret()
      const d: Device = { id, name, role: 'viewer', hash: await digest(credential) }
      if (!(await device(env, id).registerViewer(d, networkId))) return deny()
      return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(id + '.' + credential) } })
    }
    return deny(400)
  }
  if (path === '/api/leave' ? !post : req.method !== 'GET') return deny(405)
  const auth = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{32})\.([a-f0-9]{64})$/)
  const viewer = req.headers
    .get('cookie')
    ?.match(/(?:^|;\s*)__Host-vide_client_v3=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/)
  if (!auth && (post || app?.[2] === 'ws') && !browser) return deny(403)
  const credentials = auth ?? viewer
  const locked = () => (app && !app[2] ? Response.redirect(url.origin + '/', 302) : deny())
  if (!credentials) return locked()
  const [, id, key] = credentials
  const hash = await digest(key)
  const owner = device(env, id)
  const group =
    auth && (path === '/api/status' || path === '/api/leave')
      ? await owner.resolveEnrollment(hash, post)
      : await owner.location()
  if (group === null) return deny()
  if (!group)
    return auth && post ? noContent() : auth && path === '/api/status' ? new Response(null, { status: 202 }) : locked()
  if (!app && !['/host', '/api/leave', '/api/status', '/api/devices'].includes(path)) return deny(404)
  const headers = new Headers({ 'x-vide-device': id, 'x-vide-hash': hash })
  if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') headers.set('upgrade', 'websocket')
  const response = await network(env, group).fetch(new Request(url, { headers }))
  if (path === '/api/leave' && viewer && !auth)
    return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie('') } })
  if (app && !app[2]) {
    if (response.status !== 204) return locked()
    const protocol = await env.ASSETS.fetch(new URL('/app/protocol.txt', url)).then((r) => r.text())
    if (protocol.trim() !== response.headers.get('x-vide-protocol'))
      return new Response('Update Vide and the relay to matching versions.', { status: 409 })
    return env.ASSETS.fetch(new URL('/app/index.html', url))
  }
  return response
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const res = await route(req, env)
    if (res.status === 101) return res
    const secured = new Response(res.body, res)
    secured.headers.set('Cache-Control', 'no-store')
    secured.headers.set('X-Content-Type-Options', 'nosniff')
    secured.headers.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'")
    secured.headers.set('Referrer-Policy', 'no-referrer')
    secured.headers.set('X-Robots-Tag', 'noindex, nofollow')
    return secured
  }
}
