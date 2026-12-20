import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserManager } from './browser'
import { startBrowserControl } from './browser-control'
import { registerClient, unregisterClient } from './clients'
import { fileShares, viewPty } from './pty'
import { parseInput, parseResult, remoteEvents } from '../shared/channels'
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, type FileOffer } from '../shared/fileShares'

let dir: string
const agentId = randomUUID()
const client = 'viewer'
const offers: FileOffer[][] = []
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('./state', () => ({ loadState: () => ({ agents: [{ id: agentId }] }) }))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vide-shares-'))
  offers.length = 0
  registerClient(client, (channel, payload) => {
    if (channel === 'shares:changed') {
      const parsed = remoteEvents[channel].parse(payload)
      offers.push(parsed.files)
    }
  })
  viewPty(client, agentId)
})

afterEach(() => {
  unregisterClient(client)
  viewPty(client, null)
  fileShares.clear(agentId)
  vi.useRealTimers()
  rmSync(dir, { force: true, recursive: true })
})

it('offers metadata only to the current terminal and reads the latest version in bounded chunks', async () => {
  const path = join(dir, 'result.txt')
  writeFileSync(path, 'old')
  viewPty(client, 'other')
  await fileShares.add(agentId, path)
  expect(offers).toEqual([])
  viewPty(client, agentId)
  const [offer] = offers.at(-1)!
  expect(offer).toEqual({ name: 'result.txt', size: 3, expiresAt: expect.any(Number), id: expect.any(String) })
  const replacement = join(dir, 'new')
  writeFileSync(replacement, 'a'.repeat(FILE_CHUNK_BYTES) + 'z')
  renameSync(replacement, path)
  const first = parseResult('shares:read', await fileShares.read(client, offer.id, 0))
  expect(Buffer.from(first.data, 'base64').length).toBe(FILE_CHUNK_BYTES)
  expect(first.size).toBe(FILE_CHUNK_BYTES + 1)
  const last = await fileShares.read(client, offer.id, FILE_CHUNK_BYTES)
  expect(last.version).toBe(first.version)
  expect(Buffer.from(last.data, 'base64').toString()).toBe('z')
  writeFileSync(path, '')
  const empty = await fileShares.read(client, offer.id, 0)
  expect(empty).toMatchObject({ size: 0, data: '' })
  expect(empty.version).not.toBe(first.version)
  expect(() => parseInput('shares:read', { id: offer.id, offset: 0, path })).toThrow()
  await expect(fileShares.read(client, offer.id, 1)).rejects.toThrow('offset')
  viewPty(client, 'other')
  await expect(fileShares.read(client, offer.id, 0)).rejects.toThrow('no longer shared')
})

it('expires offers and refuses directories and oversized files', async () => {
  vi.useFakeTimers()
  const path = join(dir, 'log')
  writeFileSync(path, 'hello')
  await fileShares.add(agentId, path)
  const [offer] = offers.at(-1)!
  vi.advanceTimersByTime(30 * 60 * 1000)
  expect(offers.at(-1)).toEqual([])
  await expect(fileShares.read(client, offer.id, 0)).rejects.toThrow('no longer shared')
  await expect(fileShares.add(agentId, dir)).rejects.toThrow('regular file')
  truncateSync(path, MAX_FILE_BYTES + 1)
  await expect(fileShares.add(agentId, path)).rejects.toThrow('8 MiB')
})

it.skipIf(process.platform === 'win32')(
  'does not follow a replacement symlink or disclose paths on failure',
  async () => {
    const path = join(dir, 'report')
    writeFileSync(path, 'hello')
    await fileShares.add(agentId, path)
    const [offer] = offers.at(-1)!
    renameSync(path, path + '.old')
    symlinkSync(path + '.old', path)
    await expect(fileShares.read(client, offer.id, 0)).rejects.toThrow(/^File changed or unavailable. Open it again.$/)
  }
)

const cli = join(process.cwd(), 'session-hook', 'target', 'release', process.platform === 'win32' ? 'vide.exe' : 'vide')
it.runIf(existsSync(cli))('publishes and withdraws from the bundled CLI using the terminal profile', async () => {
  const previous = process.env.VIDE_BROWSER_INFO
  const stop = await startBrowserControl({} as BrowserManager)
  try {
    const run = (...args: string[]) =>
      promisify(execFile)(cli, args, {
        cwd: dir,
        env: { ...process.env, VIDE_TERMINAL_ID: agentId }
      })
    writeFileSync(join(dir, 'test ü.txt'), 'hello')
    await run('share', 'test ü.txt')
    const [offer] = offers.at(-1)!
    expect(offer.name).toBe('test ü.txt')
    expect((await fileShares.read(client, offer.id, 0)).data).toEqual(Buffer.from('hello').toString('base64'))
    await run('unshare')
    expect(offers.at(-1)).toEqual([])
    await expect(fileShares.read(client, offer.id, 0)).rejects.toThrow('no longer shared')
  } finally {
    stop()
    if (previous) process.env.VIDE_BROWSER_INFO = previous
    else delete process.env.VIDE_BROWSER_INFO
  }
})
