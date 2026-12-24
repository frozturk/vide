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

const sender = { send: vi.fn(), on: vi.fn(), focus: vi.fn(), isDestroyed: () => false }
const close = vi.fn()
const win = {
  webContents: sender,
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: vi.fn(() => false),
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

async function openDraft() {
  const overview = { projects: [], agents: [], workspaces: [], pending: {} }
  const hasDrafts = startMachines(win, async () => overview)
  const group = fixture.group!
  group.scope('A')
  const write = vi.fn()
  group.roster([{ ...peer, invited: true }], write, vi.fn())
  group.receive(peer.session, { t: 'overview', value: overview })
  await fixture.handlers.get('machines:select')!({ sender }, { machine: peer.id })
  const guest = { sender: fixture.guest }
  fixture.listeners.get('machines:ready')!(guest)
  fixture.listeners.get('machines:drafts')!(guest, true)
  return { group, hasDrafts, guest, overview, write }
}

it('blocks terminal input during ICE recovery without closing the view or cancelling reads', async () => {
  const { group, hasDrafts, guest, write } = await openDraft()
  const input = (data: string) => fixture.listeners.get('machines:send')!(guest, 'pty:input', { agentId: 'a', data })
  const read = fixture.handlers.get('machines:invoke')!(guest, 'config:get')
  group.link(peer.id, peer.session, { status: 'reconnecting' })
  input('lost')
  expect(write).toHaveBeenCalledOnce()
  expect(hasDrafts()).toBe(true)
  group.link(peer.id, peer.session, { status: 'direct' })
  group.receive(peer.session, { t: 'result', id: write.mock.calls[0][1].id, ok: true, value: { agentKinds: [] } })
  await expect(read).resolves.toEqual({ agentKinds: [] })
  input('new')
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith(peer.session, {
    t: 'send',
    ch: 'pty:input',
    arg: { agentId: 'a', data: 'new' }
  })
  expect(fixture.guest.close).not.toHaveBeenCalled()
})

it('tells every view when the window is minimized and when it returns maximized', async () => {
  await openDraft()
  const emit = (name: string) =>
    vi.mocked(win.on).mock.calls.forEach(([event, fn]) => (event as string) === name && (fn as () => void)())
  vi.mocked(win.isMinimized).mockReturnValue(true)
  emit('minimize')
  expect(sender.send).toHaveBeenLastCalledWith('window:visible', false)
  expect(fixture.guest.send).toHaveBeenLastCalledWith('window:visible', false)
  vi.mocked(win.isMinimized).mockReturnValue(false)
  emit('maximize')
  expect(sender.send).toHaveBeenLastCalledWith('window:visible', true)
  expect(fixture.guest.send).toHaveBeenLastCalledWith('window:visible', true)
})

it('retains the guest and quit warning across signaling loss and peer session changes', async () => {
  const { group, hasDrafts, guest, overview } = await openDraft()
  const write = vi.fn()
  const send = () => fixture.listeners.get('machines:send')!(guest, 'pty:input', { agentId: 'a', data: 'x' })
  group.link(peer.id, peer.session)
  group.roster([], write)
  expect(hasDrafts()).toBe(true)
  group.roster([{ ...peer, session: '', invited: false }], write, vi.fn())
  group.roster([{ ...peer, session: 'new', invited: false }], write, vi.fn())
  send()
  expect(write).not.toHaveBeenCalled()
  group.roster([{ ...peer, session: 'new', invited: true }], write, vi.fn())
  group.receive('new', { t: 'overview', value: overview })
  send()
  expect(write).toHaveBeenCalledExactlyOnceWith('new', expect.objectContaining({ ch: 'pty:input' }))
  expect(fixture.guest.close).not.toHaveBeenCalled()
  expect(hasDrafts()).toBe(true)
  fixture.listeners.get('machines:drafts')!(guest, false)
  expect(hasDrafts()).toBe(false)
})

it.each(['changed', 'rejected', 'revoked', 'uninvited', 'removed', 'leave'] as const)(
  'closes the guest when access ends (%s)',
  async (reason) => {
    const { group, hasDrafts } = await openDraft()
    if (reason === 'revoked') group.receive(peer.session, { t: 'revoked' })
    else if (reason === 'uninvited') group.roster([{ ...peer, invited: false }], vi.fn(), vi.fn())
    else if (reason === 'changed' || reason === 'rejected') group.link(peer.id, peer.session, { status: reason })
    else {
      group.roster([], vi.fn())
      if (reason === 'removed') group.roster([], vi.fn(), vi.fn())
      else group.scope('')
    }
    expect(fixture.guest.close).toHaveBeenCalledOnce()
    expect(hasDrafts()).toBe(false)
  }
)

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
