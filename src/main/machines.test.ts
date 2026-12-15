import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { RelayGroup } from './relay'
import { startMachines } from './machines'

const fixture = vi.hoisted(() => ({
  dir: '', handlers: new Map<string, (...args: any[]) => any>(),
  group: undefined as RelayGroup | undefined
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.dir },
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => any) => fixture.handlers.set(ch, fn), on: vi.fn() }
}))
vi.mock('./relay', () => ({ setRelayGroup: (group: RelayGroup) => { fixture.group = group } }))
vi.mock('./web', () => ({ openRemoteClient: vi.fn() }))

const sender = { send: vi.fn() }
const close = vi.fn()
const win = { webContents: sender, isDestroyed: () => false, on: vi.fn(), once: close } as unknown as BrowserWindow
const peer = { id: 'studio', session: 'session', name: 'Studio' }
const list = () => fixture.handlers.get('machines:list')!({ sender })
const allow = (enabled: boolean) => fixture.handlers.get('machines:allow')!({ sender }, peer.id, enabled)
const stop = () => close.mock.calls.at(-1)![1]()
function start(scope: string) {
  startMachines(win, async () => ({ projects: [], agents: [], workspaces: [], pending: {} }))
  fixture.group!.scope(scope)
  return fixture.group!
}

beforeEach(() => {
  fixture.dir = mkdtempSync(join(tmpdir(), 'vide-access-'))
})
afterEach(() => {
  stop()
  rmSync(fixture.dir, { recursive: true, force: true })
})

it('only accepts local grants, remembers them across reconnects and revokes while offline', async () => {
  const write = vi.fn()
  const group = start('A')
  group.roster([peer], write)
  await vi.waitFor(() => expect(list()[0].overview).toBeDefined())
  expect(write).not.toHaveBeenCalled()
  expect(() => fixture.handlers.get('machines:allow')!({ sender: {} }, peer.id, true)).toThrow()
  allow(true)
  expect(write).toHaveBeenCalledWith(peer.session, expect.objectContaining({ t: 'overview' }))
  stop()
  const restarted = start('A')
  expect(list()[1]).toMatchObject({ allowed: true, status: 'offline' })
  restarted.roster([{ ...peer, session: 'new' }], write)
  expect(list()[1]).toMatchObject({ allowed: true, status: 'locked' })
  restarted.roster([], write)
  allow(false)
  expect(list()).toHaveLength(1)
  stop()
  start('A').roster([peer], write)
  expect(list()[1].allowed).toBe(false)
})

it('keeps offline viewers distinct and forgets revoked devices on the next live roster', () => {
  const group = start('A')
  const permit = vi.fn()
  group.roster([{ ...peer, session: '', role: 'viewer' }], vi.fn(), permit)
  allow(true)
  group.roster([], vi.fn())
  expect(list()[1]).toMatchObject({ allowed: true, role: 'viewer' })
  group.roster([], vi.fn(), permit)
  expect(permit).toHaveBeenLastCalledWith([])
  expect(list()).toHaveLength(1)
  stop()
  start('A')
  expect(list()).toHaveLength(1)
})

it('never carries a grant to another group or a different computer with the same name', () => {
  const group = start('A')
  group.roster([peer], vi.fn())
  allow(true)
  group.roster([{ ...peer, id: 'another-id', session: 'another-session' }], vi.fn())
  expect(list()[1].allowed).toBe(false)
  stop()
  start('B').roster([peer], vi.fn())
  expect(list()[1].allowed).toBe(false)
})
