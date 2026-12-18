import { z } from 'zod'
import { spawn } from 'child_process'
import { readFileSync } from 'fs'
import { connect, type Socket } from 'net'
import { StringDecoder } from 'string_decoder'

const sessions = z.array(
  z.object({
    name: z.string(),
    pid: z.int(),
    title: z.string(),
    state: z.string(),
    reply: z.string(),
    replyAt: z.int()
  })
)
export type LitemuxSession = z.infer<typeof sessions>[number]
const serverInfo = z.object({ port: z.int().min(1).max(65535), token: z.string() })
const response = z.object({ ok: z.boolean(), error: z.string().optional(), sessions: z.unknown().optional() })
type Reply = z.infer<typeof response>

export function encodeFrame(kind: 'I' | 'R', payload: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head.write(kind, 0, 'latin1')
  head.writeUInt32BE(payload.length, 1)
  return Buffer.concat([head, payload])
}

export function decodeFrames(buffer: Buffer): { frames: { kind: string; payload: Buffer }[]; rest: Buffer } {
  const frames: { kind: string; payload: Buffer }[] = []
  let rest = buffer
  while (rest.length >= 5) {
    const length = rest.readUInt32BE(1)
    if (rest.length < 5 + length) break
    frames.push({ kind: String.fromCharCode(rest[0]), payload: rest.subarray(5, 5 + length) })
    rest = rest.subarray(5 + length)
  }
  return { frames, rest }
}

// Matches Req in litemux/src/main.rs. Only attach keeps the socket open.
type Request =
  | { op: 'list' }
  | { op: 'kill'; name: string }
  | { op: 'state'; name: string; value: string; reply?: string }
  | { op: 'spawn'; name: string; cwd: string; argv: string[]; env: NodeJS.ProcessEnv; cols: number; rows: number }

function open(
  info: string,
  req: Request | { op: 'attach'; name: string }
): Promise<{ conn: Socket; reply: Reply; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let server: { port: number; token: string }
    try {
      server = serverInfo.parse(JSON.parse(readFileSync(info, 'utf8')))
    } catch (error) {
      reject(error)
      return
    }
    const conn = connect({ host: '127.0.0.1', port: server.port })
    conn.setNoDelay(true)
    let buffer = Buffer.alloc(0)
    const timer = setTimeout(() => fail(new Error('litemux request timed out')), 5000)
    const fail = (error: Error): void => {
      clearTimeout(timer)
      conn.destroy()
      reject(error)
    }
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf(10)
      if (end < 0) return
      clearTimeout(timer)
      conn.off('data', onData)
      conn.off('error', fail)
      conn.off('close', onClose)
      let reply: Reply
      try {
        reply = response.parse(JSON.parse(buffer.subarray(0, end).toString()))
      } catch {
        return fail(new Error('Invalid litemux response'))
      }
      if (!reply.ok) {
        conn.destroy()
        const error: NodeJS.ErrnoException = new Error(reply.error ?? 'litemux request failed')
        if (req.op === 'attach' && reply.error === 'no such session') error.code = 'SESSION_MISSING'
        reject(error)
        return
      }
      resolve({ conn, reply, rest: buffer.subarray(end + 1) })
    }
    const onClose = (): void => fail(Object.assign(new Error('litemux closed the connection'), { code: 'ECONNRESET' }))
    conn.on('data', onData)
    conn.on('error', fail)
    conn.on('close', onClose)
    conn.write(JSON.stringify({ ...req, token: server.token }) + '\n')
  })
}

export async function request(info: string, req: Request): Promise<Reply> {
  const { conn, reply } = await open(info, req)
  conn.destroy()
  return reply
}

export async function listSessions(info: string): Promise<LitemuxSession[]> {
  return sessions.parse((await request(info, { op: 'list' })).sessions)
}

export async function ensureServer(bin: string, info: string): Promise<void> {
  if (
    await listSessions(info).then(
      () => true,
      () => false
    )
  )
    return
  const child = spawn(bin, ['-S', info, 'server'], { detached: true, stdio: 'ignore', windowsHide: true })
  let failure: Error | undefined
  child.on('error', (error) => {
    failure = error
  })
  child.unref()
  for (let i = 0; i < 500; i++) {
    await new Promise((r) => setTimeout(r, 20))
    if (failure) throw new Error(`Could not start litemux (${bin}): ${failure.message}`)
    if (
      await listSessions(info).then(
        () => true,
        () => false
      )
    )
      return
  }
  throw new Error(`litemux server did not start (${bin})`)
}

export interface Attached {
  write(data: string): void
  resize(cols: number, rows: number): void
  detach(): void
  onData(listener: (data: string) => void): void
  onDisconnect(listener: () => void): void
  onExit(listener: (e: { exitCode: number }) => void): void
}

export async function attach(info: string, name: string): Promise<Attached> {
  const { conn, rest } = await open(info, { op: 'attach', name })
  const decoder = new StringDecoder('utf8')
  const dataListeners: ((data: string) => void)[] = []
  const exitListeners: ((e: { exitCode: number }) => void)[] = []
  const backlog: string[] = []
  let buffer = rest
  let exitCode: number | undefined
  let detached = false
  let disconnected = () => {}
  const read = (chunk: Buffer): void => {
    const decoded = decodeFrames(Buffer.concat([buffer, chunk]))
    buffer = decoded.rest
    for (const { kind, payload } of decoded.frames) {
      if (kind === 'X') exitCode = Number.parseInt(payload.toString(), 10)
      if (kind !== 'D') continue
      const text = decoder.write(payload)
      if (!text) continue
      if (dataListeners.length) for (const l of dataListeners) l(text)
      else backlog.push(text)
    }
  }
  conn.on('data', read)
  conn.on('error', () => conn.destroy())
  conn.on('close', () => {
    if (detached) return
    if (exitCode === undefined || !Number.isInteger(exitCode)) return disconnected()
    for (const l of exitListeners) l({ exitCode })
  })
  queueMicrotask(() => read(Buffer.alloc(0)))
  return {
    write: (data) => {
      if (!conn.destroyed) conn.write(encodeFrame('I', Buffer.from(data, 'utf8')))
    },
    resize: (cols, rows) => {
      const size = Buffer.alloc(4)
      size.writeUInt16BE(cols, 0)
      size.writeUInt16BE(rows, 2)
      if (!conn.destroyed) conn.write(encodeFrame('R', size))
    },
    detach: () => {
      detached = true
      conn.destroy()
    },
    onDisconnect: (listener) => {
      disconnected = listener
    },
    onData: (listener) => {
      dataListeners.push(listener)
      for (const text of backlog.splice(0)) listener(text)
    },
    onExit: (listener) => {
      exitListeners.push(listener)
    }
  }
}
