import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enrollDesktop, leaveRelay, relayOrigin, restoreEnrollment, stopRelay, webInfo } from './enrollment'

const fixture = vi.hoisted(() => ({
  dir: '',
  open: vi.fn(),
  connect: vi.fn(),
  available: true,
  plaintext: ''
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.dir },
  shell: { openExternal: fixture.open },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => fixture.available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => {
      fixture.plaintext = value
      return Buffer.from('encrypted')
    },
    decryptStringAsync: async () => ({ result: fixture.plaintext })
  }
}))
vi.mock('./relay', () => ({ connectRelay: fixture.connect }))
const base = 'https://relay.example'
const id = 'a'.repeat(32)
beforeEach(() => {
  fixture.available = true
  fixture.dir = mkdtempSync(join(tmpdir(), 'vide-test-'))
  vi.clearAllMocks()
  fixture.connect.mockImplementation((_, cb) => {
    cb('online')
    return vi.fn()
  })
})
afterEach(() => {
  stopRelay()
  vi.unstubAllGlobals()
  rmSync(fixture.dir, { recursive: true, force: true })
})

it('only accepts a bare HTTPS relay origin', () => {
  for (const bad of ['http://example.test', 'https://user@example.test', 'https://example.test/foo', 'file:///foo']) {
    expect(() => relayOrigin(bad)).toThrow()
  }
  expect(relayOrigin(base + '/')).toBe(base)
})

it('never falls back to plaintext when the OS store is unavailable', async () => {
  fixture.available = false
  await expect(enrollDesktop(base)).rejects.toThrow('key store')
  expect(fixture.open).not.toHaveBeenCalled()
})

it('uses a browser code, persists only encrypted identity and restores without group credentials', async () => {
  const mock = vi.fn(async (url: string, _init: RequestInit) =>
    url.endsWith('/start') ? Response.json({ id, code: 'AABBCCDD' }) : new Response(null, { status: 204 })
  )
  vi.stubGlobal('fetch', mock)
  await enrollDesktop(base)
  await vi.waitFor(() => expect(webInfo().state).toBe('online'))
  const identity = JSON.parse(fixture.plaintext)
  expect(identity.secret).toHaveLength(64)
  expect(mock.mock.calls[0][1].body).not.toContain(identity.secret)
  expect(fixture.open).toHaveBeenCalledWith(base + '/activate#' + id)
  expect(webInfo()).toEqual({ base, id, state: 'online' })
  expect(readFileSync(join(fixture.dir, 'relay-v3.json'), 'utf8')).not.toContain(identity.secret)
  stopRelay()
  await restoreEnrollment()
  expect(fixture.connect).toHaveBeenCalledTimes(2)
  expect(fixture.connect.mock.calls[1][0]).toEqual(identity)
  await leaveRelay()
  expect(webInfo().state).toBe('disconnected')
  await restoreEnrollment()
  expect(fixture.connect).toHaveBeenCalledTimes(2)
})
