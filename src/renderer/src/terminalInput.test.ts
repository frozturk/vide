import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Agent } from '../../shared/types'
import { applyAgentState, selectAgent, updateScriptPrompt } from './actions'
import { installMachines, reportView } from './machineViews'
import type { Machine } from '../../shared/machines'
import { useStore } from './store'
import { disposeTerminal, terminals } from './terminals'

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('window', {
    machines: { current: 'remote' },
    matchMedia: () => ({ matches: false, addEventListener() {} })
  })
  vi.stubGlobal('document', { visibilityState: 'visible' })
  vi.stubGlobal('requestAnimationFrame', () => 0)
})
vi.mock('@xterm/addon-webgl', () => ({}))

const agents = ['one', 'two'].map((id) => ({
  id,
  kindId: 'shell',
  title: id,
  projectRoot: '/',
  cwd: '/',
  workspaceId: 'w',
  createdAt: 0
}))
const writes = vi.fn()
const pending: (() => void)[] = []
let unsubscribe: () => void

beforeEach(() => {
  writes.mockClear()
  pending.length = 0
  Object.assign(window, {
    vide: {
      ptyView: vi.fn(),
      ptyResize: vi.fn(),
      ptyInput: writes,
      terminalAttach: ({ id }: { id: string }) =>
        new Promise<Agent>((resolve) => pending.push(() => resolve(agents.find((a) => a.id === id)!)))
    }
  })
  useStore.setState({ ...useStore.getInitialState(), agents, booting: false, machineActive: true }, true)
  unsubscribe = useStore.subscribe(reportView)
})

afterEach(() => {
  unsubscribe()
  for (const id of terminals.keys()) disposeTerminal(id)
})

async function attach() {
  pending.shift()!()
  await Promise.resolve()
}

it('preserves the command prefix typed into xterm while the remote attachment opens', async () => {
  selectAgent('one', 'click')
  const term = terminals.get('one')!.term
  term.input('echo ')
  term.input('hello')
  expect(writes).not.toHaveBeenCalled()
  await attach()
  term.input('\r')
  expect(writes.mock.calls).toEqual([
    ['one', 'echo '],
    ['one', 'hello'],
    ['one', '\r']
  ])
})

it('preserves physical keyboard input during attachment in a compact window', async () => {
  useStore.setState({ compact: true })
  selectAgent('one', 'click')
  const term = terminals.get('one')!.term
  term.input('echo ')
  expect(writes).not.toHaveBeenCalled()
  await attach()
  term.input('hello\r')
  expect(writes.mock.calls).toEqual([
    ['one', 'echo '],
    ['one', 'hello\r']
  ])
})

it('buffers new input while reconnecting to a terminal with a stale disconnected status', async () => {
  selectAgent('one', 'click')
  await attach()
  const term = terminals.get('one')!.term
  applyAgentState('one', 'disconnected', null)
  term.input('old socket')
  useStore.setState({ connection: 'reconnecting' })
  term.input('offline')
  useStore.setState({ connection: 'online' })
  term.input('echo ')
  applyAgentState('one', 'idle', null)
  expect(writes).not.toHaveBeenCalled()
  await attach()
  term.input('hello\r')
  expect(writes.mock.calls).toEqual([
    ['one', 'echo '],
    ['one', 'hello\r']
  ])
})

it('never replays input from an abandoned view or a previous connection', async () => {
  selectAgent('one', 'click')
  const term = terminals.get('one')!.term
  term.input('old view')
  selectAgent('two', 'click')
  selectAgent('one', 'click')
  term.input('old connection')
  useStore.setState({ connection: 'reconnecting' })
  term.input('offline')
  useStore.setState({ connection: 'online' })
  term.input('current')
  while (pending.length) await attach()
  expect(writes.mock.calls).toEqual([['one', 'current']])
})

it('pauses input on a recovering desktop link until the selected terminal reattaches', async () => {
  const peer: Machine = { id: 'remote', name: 'Remote', status: 'online' }
  const refresh = vi.fn()
  let update!: (machines: Machine[]) => void
  Object.assign(window.machines!, {
    list: async () => [peer],
    onList: (listener: typeof update) => {
      update = listener
    },
    onSelect: vi.fn(),
    onVisible: vi.fn(),
    ready: vi.fn()
  })
  installMachines(refresh)
  const link = (status: 'direct' | 'reconnecting') => {
    update([{ ...peer, links: { route: { status } } }])
  }
  selectAgent('one', 'click')
  await attach()
  const term = terminals.get('one')!.term
  const card = { id: 'setup', title: 'Run setup?', text: 'setup', script: 'approve' as const }
  updateScriptPrompt({ id: card.id, card })
  link('reconnecting')
  term.input('offline')
  expect(useStore.getState().terminalView).toBeNull()
  expect(useStore.getState().scriptPrompts).toEqual([card])
  link('direct')
  expect(refresh).toHaveBeenCalledOnce()
  expect(useStore.getState().scriptPrompts).toEqual([card])
  term.input('new')
  expect(writes).not.toHaveBeenCalled()
  await attach()
  expect(writes.mock.calls).toEqual([['one', 'new']])
  updateScriptPrompt({ id: card.id })
  expect(useStore.getState().scriptPrompts).toEqual([])
  updateScriptPrompt({ id: card.id, card })
  link('reconnecting')
  update([])
  expect(useStore.getState().scriptPrompts).toEqual([])
})

it('scopes Ctrl to one live compact terminal', async () => {
  useStore.setState({ compact: true })
  selectAgent('one', 'click')
  await attach()
  useStore.setState({ ctrlArmed: true })
  expect(useStore.getState().ctrlArmed).toBe(true)
  selectAgent('two', 'click')
  await attach()
  const term = terminals.get('two')!.term
  term.input('c')
  useStore.setState({ ctrlArmed: true })
  term.input('c')
  useStore.setState({ ctrlArmed: true })
  applyAgentState('two', 'disconnected', null)
  term.input('offline')
  applyAgentState('two', 'idle', null)
  term.input('c')
  expect(writes.mock.calls).toEqual([
    ['two', 'c'],
    ['two', '\x03'],
    ['two', 'c']
  ])
})
