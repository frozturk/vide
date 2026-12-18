import { createServer } from 'net'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { attach, decodeFrames, encodeFrame, listSessions } from './litemux'

describe('litemux frames', () => {
  it('encodes kind, big-endian length and payload', () => {
    expect([...encodeFrame('I', Buffer.from('ls\r'))]).toEqual([73, 0, 0, 0, 3, 108, 115, 13])
  })

  it('decodes whole frames and keeps a partial tail for the next chunk', () => {
    const data = Buffer.concat([
      Buffer.from([68, 0, 0, 0, 2]),
      Buffer.from('hi'),
      Buffer.from([88, 0, 0, 0, 1]),
      Buffer.from('3'),
      Buffer.from([68, 0, 0])
    ])
    const { frames, rest } = decodeFrames(data)
    expect(frames.map((f) => [f.kind, f.payload.toString()])).toEqual([
      ['D', 'hi'],
      ['X', '3']
    ])
    expect([...rest]).toEqual([68, 0, 0])
  })
})

it('rejects malformed terminal server replies without crashing the client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vide-litemux-'))
  const info = join(dir, 'server.json')
  const responses = [
    'invalid',
    JSON.stringify({ ok: true, sessions: [{ pid: 'wrong' }] }),
    JSON.stringify({ ok: true, sessions: [] })
  ]
  const server = createServer((socket) => socket.once('data', () => socket.end(responses.shift() + '\n')))
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')
    writeFileSync(info, JSON.stringify({ port: addr.port, token: 'test' }))
    await expect(listSessions(info)).rejects.toThrow('Invalid litemux response')
    await expect(listSessions(info)).rejects.toThrow()
    await expect(listSessions(info)).resolves.toEqual([])
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([false, true])('distinguishes socket loss from explicit exit (%s)', async (exit) => {
  const dir = mkdtempSync(join(tmpdir(), 'vide-attach-'))
  const info = join(dir, 'server.json')
  const server = createServer((socket) =>
    socket.once('data', () => socket.end('{"ok":true}\n' + (exit ? 'X\0\0\0\x013' : '')))
  )
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')
    writeFileSync(info, JSON.stringify({ port: addr.port, token: 'test' }))
    const client = await attach(info, 'shell')
    const outcome = await new Promise((resolve) => {
      client.onDisconnect(() => resolve('disconnected'))
      client.onExit(({ exitCode }) => resolve(exitCode))
    })
    expect(outcome).toBe(exit ? 3 : 'disconnected')
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
