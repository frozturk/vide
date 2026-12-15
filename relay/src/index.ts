import { DurableObject } from 'cloudflare:workers'
import { groups, allows } from './groups'

interface Env {
  INSTANCE: DurableObjectNamespace<Instance>
  ASSETS: Fetcher
  RELAY_TOKENS?: string
}

type Role = 'desktop' | 'viewer'
interface Device { id: string; name: string; role: Role; hash: string }
interface Pending { device: Device; code: string; expires: number; attempts: number }
interface Host { id: string; name: string; session: string; allowed: string[]; protocol: string }
const ID = /^[\w-]{32}$/
const HASH = /^[a-f0-9]{64}$/
const COOKIE = '__Host-vide_client'
const TTL = 300_000
const cleanName = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 64) : ''
const random = () => crypto.randomUUID().replaceAll('-', '')
const secret = () => random() + random()
const deny = (status = 401) => new Response('Access denied', { status })
const noContent = () => new Response(null, { status: 204 })
const json = (body: unknown) => Response.json(body)
const safe = ({ id, name, role }: Device) => ({ id, name, role })
const device = (env: Env, id: string) => env.INSTANCE.getByName('device:' + id)
const network = (env: Env, key: string) => env.INSTANCE.getByName('network:' + key)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

async function digest(value: string) {
  const data = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, '0')).join('')
}
function same(a: string, b: string) {
  return a.length === b.length && crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b))
}
async function policy(env: Env) {
  return Promise.all(groups(env.RELAY_TOKENS).map(async rule => ({ ...rule, key: await digest(rule.token) })))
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

  async alarm() { await this.ctx.storage.delete('pending') }

  async activate(code: string, key: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const p = await this.ctx.storage.get<Pending>('pending')
      if (!p || p.expires <= Date.now() || p.attempts >= 5) return false
      if (!same(code, p.code)) {
        await this.ctx.storage.put('pending', { ...p, attempts: p.attempts + 1 })
        return false
      }
      await network(this.env, key).add(p.device)
      await this.ctx.storage.put('network', key)
      await this.ctx.storage.delete('pending')
      return true
    })
  }

  async registerViewer(d: Device, key: string) {
    await network(this.env, key).add(d)
    await this.ctx.storage.put('network', key)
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
    await this.ctx.storage.put('member:' + d.id, d)
    await this.publish()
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
    return this.ctx.getWebSockets(tag).find(ws => ws.readyState === WebSocket.OPEN)
  }

  private disconnect(id: string, code: number) {
    this.socket('host:' + id)?.close(code, 'disconnected')
    for (const ws of this.ctx.getWebSockets('target:' + id)) ws.close(code, 'disconnected')
  }

  private async publish() {
    const devices = await this.members()
    const active = this.ctx.getWebSockets('desktop').filter(ws => ws.readyState === WebSocket.OPEN)
    const sessions = new Map<string, string>()
    for (const ws of active) {
      const h: Host = ws.deserializeAttachment()
      sessions.set(h.id, h.session)
    }
    const peers = devices.map(d => ({ ...d, session: sessions.get(d.id) ?? '' }))
    for (const ws of active) {
      const h: Host = ws.deserializeAttachment()
      ws.send(JSON.stringify({ t: 'peers', peers: peers.filter(d => d.id !== h.id) }))
    }
  }

  // This method is reachable only through the Worker's authenticated routing.
  async fetch(req: Request): Promise<Response> {
    const id = req.headers.get('x-vide-device')!
    const d = await this.ctx.storage.get<Device>('member:' + id)
    if (!d || !same(d.hash, req.headers.get('x-vide-hash')!)) return deny()
    const url = new URL(req.url)
    const upgrade = req.headers.get('upgrade')?.toLowerCase() === 'websocket'
    if (url.pathname === '/api/leave') { await this.revoke(id); return noContent() }
    if (d.role === 'desktop') {
      if (url.pathname === '/api/status') return noContent()
      if (url.pathname !== '/host' || !upgrade) return deny()
      this.disconnect(id, 1012)
      const session = crypto.randomUUID()
      const [client, server] = Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server, ['desktop', 'host:' + id, 'session:' + session])
      server.serializeAttachment({ id, name: d.name, session, allowed: [], protocol: url.searchParams.get('v') ?? '' } satisfies Host)
      await this.publish()
      return new Response(null, { status: 101, webSocket: client })
    }
    if (url.pathname === '/api/devices') {
      const hosts = (await this.members()).filter(x => x.role === 'desktop').map(x => {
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
    if (!h.allowed.includes(id)) return deny(403)
    if (path === 'ping' || !path) return new Response(null, { status: 204, headers: { 'x-vide-protocol': h.protocol } })
    if (path !== 'ws' || !upgrade) return deny()
    const stream = crypto.randomUUID()
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, ['device:' + id, 'target:' + target, 'viewer:' + stream])
    server.serializeAttachment({ viewer: id, target, stream, session: h.session })
    host.send(JSON.stringify({ t: 'open', id: stream, viewer: id }))
    return new Response(null, { status: 101, webSocket: client })
  }

  private viewer(host: Host, stream: string) {
    const ws = this.socket('viewer:' + stream)
    if (ws?.deserializeAttachment()?.session === host.session) return ws
  }

  private async check(id: string) {
    const key = await device(this.env, id).location()
    const rule = (await policy(this.env).catch(() => [])).find(r => same(r.key, key))
    if (!rule || !allows(rule, id)) {
      this.disconnect(id, 4001)
      await this.publish()
    }
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void | Promise<void> {
    const info = ws.deserializeAttachment()
    if (!info || ws.readyState !== WebSocket.OPEN) return
    if (info.viewer) {
      const host = this.socket('session:' + info.session)
      if (!host || !host.deserializeAttachment().allowed.includes(info.viewer)) return ws.close(4001, 'access revoked')
      // A viewer can send requests to this one host, never publish a roster,
      // grant access or participate as a desktop.
      if (typeof message === 'string') host.send(JSON.stringify({ t: 'msg', id: info.stream, data: message }))
      return
    }
    const h: Host = info
    if (this.socket('host:' + h.id) !== ws) return
    if (typeof message !== 'string') {
      const bytes = new Uint8Array(message)
      if (bytes[0] === 33) {
        const target = this.socket('session:' + decoder.decode(bytes.subarray(1, 37)))
        if (!target || target === ws || !h.allowed.includes(target.deserializeAttachment().id)) return
        bytes.set(encoder.encode(h.session), 1)
        return target.send(bytes)
      }
      return this.viewer(h, decoder.decode(bytes.subarray(0, 36)))?.send(bytes.subarray(36))
    }
    let msg
    try { msg = JSON.parse(message) } catch { return }
    if (!msg) return
    if (msg.t === 'check') return this.check(h.id)
    if (msg.t === 'access' && Array.isArray(msg.ids)) {
      h.allowed = msg.ids.filter((id: unknown) => typeof id === 'string' && ID.test(id))
      ws.serializeAttachment(h)
      for (const client of this.ctx.getWebSockets('target:' + h.id)) {
        if (!h.allowed.includes(client.deserializeAttachment().viewer)) client.close(4001, 'access revoked')
      }
      return
    }
    if (msg.t === 'peer') {
      if (typeof msg.to !== 'string' || msg.to.length !== 36 || msg.to === h.session) return
      const target = this.socket('session:' + msg.to)
      if (!target) return
      const dest: Host = target.deserializeAttachment()
      const type = msg.body?.t
      const permitted = type === 'invoke' || type === 'send' ? dest.allowed.includes(h.id)
        : type === 'revoked' || h.allowed.includes(dest.id)
      if (permitted) target.send(JSON.stringify({ t: 'peer', from: h.session, body: msg.body }))
      return
    }
    if (msg.t === 'msg') return this.viewer(h, msg.id)?.send(msg.data)
    if (msg.t === 'close') return this.viewer(h, msg.id)?.close(4001, 'closed')
  }

  async webSocketClose(ws: WebSocket) {
    const info = ws.deserializeAttachment()
    if (!info) return
    if (info.viewer) {
      this.socket('session:' + info.session)?.send(JSON.stringify({ t: 'close', id: info.stream }))
    } else {
      if (!this.socket('host:' + info.id)) this.disconnect(info.id, 1012)
      await this.publish()
    }
  }

  webSocketError(ws: WebSocket) { return this.webSocketClose(ws) }
}

function cookie(value: string) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${value ? 31536000 : 0}`
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname
  if (url.protocol !== 'https:') return deny(403)
  if (path === '/' || path === '/activate' || path === '/manage') return env.ASSETS.fetch(new URL('/index.html', url))
  const app = path.match(/^\/i\/([a-f0-9]{32})\/(.*)$/)
  if (app && app[2] && !['ws', 'ping'].includes(app[2])) {
    if (req.method !== 'GET') return deny(405)
    return env.ASSETS.fetch(new URL('/app/' + app[2], url))
  }

  const browser = req.headers.get('origin') === url.origin
  const post = req.method === 'POST'
  const rules = await policy(env).catch(() => [])
  if (!rules.length) return new Response('Relay tokens not configured', { status: 503 })
  if (post && path !== '/api/leave') {
    if (!req.headers.get('content-type')?.startsWith('application/json') ||
        (!browser && path !== '/api/start')) return deny(403)
    const raw = await req.text()
    if (raw.length > 4096) return deny(413)
    let data
    try { data = JSON.parse(raw) } catch { return deny(400) }
    const name = cleanName(data?.name)
    if (path === '/api/start') {
      if (!name || typeof data?.hash !== 'string' || !HASH.test(data.hash)) return deny(400)
      const id = random()
      const code = secret().slice(0, 8).toUpperCase()
      await device(env, id).begin({ device: { id, name, role: 'desktop', hash: data.hash },
        code: await digest(code), expires: Date.now() + TTL, attempts: 0 })
      return json({ id, code })
    }
    if (typeof data?.token !== 'string') return deny()
    const candidate = await digest(data.token)
    const rule = rules.find(r => same(r.key, candidate))
    if (!rule) return deny()
    const group = network(env, rule.key)
    if (path === '/api/manage') return json(await group.members())
    if (path === '/api/revoke' && ID.test(data.id)) {
      await group.revoke(data.id)
      return noContent()
    }
    if (path === '/api/activate' && ID.test(data.id) && typeof data.code === 'string') {
      if (!allows(rule, data.id)) return deny(403)
      return await device(env, data.id).activate(await digest(data.code.trim().toUpperCase()), rule.key) ? noContent() : deny()
    }
    if (path === '/api/join' && name) {
      const id = random()
      if (!allows(rule, id)) return deny(403)
      const credential = secret()
      const d: Device = { id, name, role: 'viewer', hash: await digest(credential) }
      await device(env, id).registerViewer(d, rule.key)
      return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(id + '.' + credential) } })
    }
    return deny(400)
  }
  if (path === '/api/leave' ? !post : req.method !== 'GET') return deny(405)
  const auth = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{32})\.([a-f0-9]{64})$/)
  const viewer = req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-vide_client=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/)
  if (!auth && (post || app?.[2] === 'ws') && !browser) return deny(403)
  const credentials = auth ?? viewer
  const locked = () => app && !app[2] ? Response.redirect(url.origin + '/', 302) : deny()
  if (!credentials) return locked()
  const [, id, key] = credentials
  const hash = await digest(key)
  const owner = device(env, id)
  const group = auth && (path === '/api/status' || path === '/api/leave')
    ? await owner.resolveEnrollment(hash, post) : await owner.location()
  if (group === null) return deny()
  if (!group) return auth && post ? noContent() : auth && path === '/api/status' ? new Response(null, { status: 202 }) : locked()
  if (!rules.some(rule => same(rule.key, group) && allows(rule, id))) return locked()
  if (!app && !['/host', '/api/leave', '/api/status', '/api/devices'].includes(path)) return deny(404)
  const headers = new Headers({ 'x-vide-device': id, 'x-vide-hash': hash })
  if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') headers.set('upgrade', 'websocket')
  const response = await network(env, group).fetch(new Request(url, { headers }))
  if (path === '/api/leave' && viewer && !auth) return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie('') } })
  if (app && !app[2]) {
    if (response.status !== 204) return locked()
    const protocol = await env.ASSETS.fetch(new URL('/app/protocol.txt', url)).then(r => r.text())
    if (protocol.trim() !== response.headers.get('x-vide-protocol')) return new Response('Update Vide and the relay to matching versions.', { status: 409 })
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
