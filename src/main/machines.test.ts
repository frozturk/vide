import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { RelayGroup } from './relay'
import { startMachines } from './machines'

const fixture = vi.hoisted(() => ({
  dir: '',
  handlers: new Map<string, (...args: any[]) => any>(),
  listeners: new Map<string, (...args: any[]) => void>(),
  guest: {
    send: vi.fn(),
    focus: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    isDestroyed: vi.fn(() => false),
    close: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    loadFile: vi.fn(),
    loadURL: vi.fn()
  },
  group: undefined as RelayGroup | undefined
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.dir },
  WebContentsView: class {
    webContents = fixture.guest
    setBounds = vi.fn()
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: any[]) => any) => fixture.handlers.set(ch, fn),
    on: (ch: string, fn: (...args: any[]) => void) => fixture.listeners.set(ch, fn)
  }
}))
vi.mock('./relay', () => ({
  setRelayGroup: (group: RelayGroup) => {
    fixture.group = group
  }
}))
vi.mock('./web', () => ({ openRemoteClient: vi.fn() }))

const sender = { send: vi.fn(), on: vi.fn(), focus: vi.fn() }
const close = vi.fn()
const win = {
  webContents: sender,
  isDestroyed: () => false,
  on: vi.fn(),
  once: close,
  getContentSize: () => [900, 600],
  contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }
} as unknown as BrowserWindow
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
  vi.clearAllMocks()
  fixture.dir = mkdtempSync(join(tmpdir(), 'vide-access-'))
})
afterEach(() => {
  stop()
  rmSync(fixture.dir, { recursive: true, force: true })
})

it('forwards only metadata requests from a guest before activation and while hidden', async () => {
  const write = vi.fn()
  const group = start('A')
  group.roster([peer], write)
  group.receive(peer.session, { t: 'overview', value: { projects: [], agents: [], workspaces: [], pending: {} } })
  const select = fixture.handlers.get('machines:select')!
  const send = fixture.listeners.get('machines:send')!
  const guest = { sender: fixture.guest }
  const check = () => {
    write.mockClear()
    send(guest, 'pty:input', { agentId: 'a', data: 'x' })
    send(guest, 'pty:resize', { agentId: 'a', cols: 80, rows: 24 })
    send(guest, 'pty:view', { agentId: 'a' })
    send({ sender: {} }, 'pty:sync', null)
    send(guest, 'pty:sync', null)
    expect(write).toHaveBeenCalledExactlyOnceWith(peer.session, { t: 'send', ch: 'pty:sync', arg: null })
  }
  const destination = { machine: peer.id, worker: 'agent', chat: 'all' }
  await select({ sender }, destination)
  check()
  fixture.listeners.get('machines:ready')!(guest)
  expect(fixture.guest.send).toHaveBeenLastCalledWith('machines:selected', destination)
  await select(guest, { machine: 'local' })
  check()
})

it('keeps focus and selection on the visible machine when a hidden button fires again', async () => {
  const group = start('A')
  group.roster([peer], vi.fn())
  group.receive(peer.session, { t: 'overview', value: { projects: [], agents: [], workspaces: [], pending: {} } })
  const select = fixture.handlers.get('machines:select')!
  const ready = fixture.listeners.get('machines:ready')!
  await select({ sender }, { machine: peer.id })
  ready({ sender: fixture.guest })
  expect(fixture.guest.focus).toHaveBeenCalledOnce()
  await select({ sender }, { machine: 'local' })
  expect(sender.focus).not.toHaveBeenCalled()
  expect(() => select({ sender: {} }, { machine: 'local' })).toThrow('Unknown machine view')
  sender.on.mock.calls.find(([event]) => event === 'focus')![1]()
  expect(fixture.guest.focus).toHaveBeenCalledTimes(2)
  ready({ sender: fixture.guest })
  expect(fixture.guest.send).toHaveBeenLastCalledWith('machines:selected', { machine: peer.id })
  await select({ sender: fixture.guest }, { machine: 'local' })
  expect(sender.focus).toHaveBeenCalledOnce()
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
