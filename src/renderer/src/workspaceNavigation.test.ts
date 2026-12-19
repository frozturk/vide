import { agentDrafts } from './drafts'
import { runtime } from './runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Project, Workspace } from '../../shared/types'
import {
  applyAgentState,
  confirmDeleteWorkspace,
  createWorkspace,
  dropAgent,
  openChat,
  requestClose,
  requestDeleteWorkspace,
  restoreAgent,
  selectAgent,
  selectWorker,
  selectSibling,
  selectWorkspace,
  spawnFromDialog,
  switchWorker,
  updateWorkers,
  updateWorkerActivity,
  syncState
} from './actions'
import { dispatch } from './shortcuts'
import { reportView } from './machineViews'
import { interaction, readyTerminal, useStore } from './store'
import { activateVisual, createTerminal, refit } from './terminals'
import { sidebarWorkspaces } from '../../shared/sidebar'
import { overview } from '../../shared/machines'
import {
  navigableMachines,
  terminalNavigation,
  workspaceNavigation,
  workerStatus,
  workspaceStatus,
  workspaceTerminals
} from './workspaceNavigation'

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => {} }) })
})
vi.mock('./terminals', () => ({
  activateVisual: vi.fn(),
  clearTerminalSearch: vi.fn(),
  createTerminal: vi.fn(),
  disposeTerminal: vi.fn(),
  focusTerminal: vi.fn(),
  refit: vi.fn(),
  terminals: new Map()
}))

const project = (id: string): Project => ({ id, name: id, rootPath: `/${id}`, createdAt: 0 })
const workspace = (id: string, projectId: string): Workspace => ({
  id,
  projectId,
  name: id,
  kind: 'worktree',
  path: `/${projectId}/${id}`,
  createdAt: 0
})
const agent = (id: string, workspaceId: string): Agent => ({
  id,
  workspaceId,
  kindId: 'shell',
  title: id,
  cwd: '/a',
  projectRoot: '/a',
  createdAt: 0
})

beforeEach(() => {
  vi.clearAllMocks()
  useStore.setState(
    {
      ...useStore.getInitialState(),
      projects: [project('a'), project('b')],
      workspaces: [workspace('a-main', 'a'), workspace('b-main', 'b')],
      agents: [agent('a-terminal', 'a-main'), agent('b-terminal', 'b-main')],
      selectedWorkspaceId: 'a-main',
      selectedId: 'a-terminal'
    },
    true
  )
})

it('uses the checkout resolved by the host even when a different local path string matches', async () => {
  const previous = window
  const { projects, workspaces } = useStore.getState()
  const linked = workspace('linked', 'a')
  const projectAdd = async () => ({ project: projects[0], workspace: linked })
  const terminalSpawn = vi.fn(async () => agent('new', linked.id))
  vi.stubGlobal('window', { vide: { projectAdd, terminalSpawn } })
  try {
    await spawnFromDialog('shell', workspaces[0].path)
    expect(terminalSpawn).toHaveBeenCalledWith({ kindId: 'shell', workspaceId: linked.id })
    expect(useStore.getState().selectedWorkspaceId).toBe(linked.id)
    expect(useStore.getState().workspaces).toContainEqual(linked)
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it('only lists computers this device can open, regardless of reverse access', () => {
  const local = { id: 'local', name: 'This computer', status: 'online' as const }
  const remote = { id: 'studio', name: 'Studio', status: 'online' as const, role: 'desktop' as const, allowed: false }
  expect(
    navigableMachines([
      local,
      remote,
      { id: 'locked', name: 'Locked', status: 'locked', allowed: true },
      { id: 'offline', name: 'Offline', status: 'offline', allowed: true },
      { id: 'phone', name: 'Phone', status: 'online', role: 'viewer' }
    ])
  ).toEqual([local, remote])
  expect(navigableMachines([local, { ...remote, status: 'locked' }])).toEqual([local])
})

it('lists remote sessions without attaching terminals or changing the selected workspace', async () => {
  const previous = window
  const terminalAttach = vi.fn()
  vi.stubGlobal('window', { vide: { terminalAttach } })
  const local = runtime.local
  runtime.local = false
  try {
    await restoreAgent({ id: 'remote', workspaceId: 'b-main', kindId: 'shell', cwd: '/b', title: 'Build' })
    expect(useStore.getState().agents.find((a) => a.id === 'remote')?.title).toBe('Build')
    expect(useStore.getState().selectedId).toBe('a-terminal')
    expect(terminalAttach).not.toHaveBeenCalled()
    expect(createTerminal).not.toHaveBeenCalled()
  } finally {
    runtime.local = local
    vi.stubGlobal('window', previous)
  }
})

it('only attaches a browser terminal when it is visible, including after a reconnect in chat', async () => {
  const previous = window
  const previousDocument = globalThis.document
  const terminalAttach = vi.fn(async () => agent('a-terminal', 'a-main'))
  const ptyView = vi.fn()
  const ptySync = vi.fn()
  vi.stubGlobal('window', { vide: { terminalAttach, ptyView, ptySync } })
  vi.stubGlobal('document', { visibilityState: 'visible' })
  const unsubscribe = useStore.subscribe(reportView)
  try {
    useStore.setState({ booting: false, chatScope: 'all' })
    useStore.setState({ connection: 'reconnecting' })
    useStore.setState({ connection: 'online' })
    expect(ptySync).not.toHaveBeenCalled()
    expect(terminalAttach).not.toHaveBeenCalled()
    useStore.setState({ chatScope: null })
    expect(terminalAttach).toHaveBeenCalledExactlyOnceWith({ id: 'a-terminal' })
    expect(ptyView).toHaveBeenLastCalledWith('a-terminal')
    await Promise.resolve()
    expect(refit).toHaveBeenCalledWith('a-terminal')
    expect(activateVisual).not.toHaveBeenCalled()
    useStore.setState({ chatScope: 'all' })
    expect(ptyView).toHaveBeenLastCalledWith(null)
    applyAgentState('a-terminal', 'busy', 'Thinking')
    applyAgentState('a-terminal', 'idle', null)
    expect(useStore.getState().unread['a-terminal']).toBe(true)
    applyAgentState('a-terminal', 'exited', null)
    useStore.setState({ chatScope: null })
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    expect(useStore.getState().selectedId).toBe('a-terminal')
    useStore.setState({ connection: 'reconnecting' })
    useStore.setState({ connection: 'online' })
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    // The host resumed this ID while disconnected.
    applyAgentState('a-terminal', 'idle', null)
    expect(terminalAttach).toHaveBeenCalledTimes(2)
    await Promise.resolve()
  } finally {
    unsubscribe()
    vi.stubGlobal('window', previous)
    vi.stubGlobal('document', previousDocument)
  }
})

it('waits for the current attachment even after returning to the same terminal', async () => {
  const previous = window
  const previousDocument = globalThis.document
  const pending: ((result: Agent | null) => void)[] = []
  const terminalAttach = () => new Promise<Agent | null>((resolve) => pending.push(resolve))
  vi.stubGlobal('window', { vide: { terminalAttach, ptyView: vi.fn() } })
  vi.stubGlobal('document', { visibilityState: 'visible' })
  const unsubscribe = useStore.subscribe(reportView)
  const ready = () => readyTerminal(useStore.getState(), 'a-terminal')
  const result = agent('a-terminal', 'a-main')
  try {
    useStore.setState({ booting: false })
    expect(ready()).toBeNull()
    pending.shift()!(result)
    await Promise.resolve()
    expect(ready()).toBeTruthy()
    useStore.setState({ connection: 'reconnecting' })
    expect(ready()).toBeNull()
    useStore.setState({ connection: 'online' })
    applyAgentState('a-terminal', 'idle', null)
    expect(ready()).toBeNull()
    useStore.setState({ chatScope: 'all' })
    useStore.setState({ chatScope: null })
    pending.shift()!(result)
    await Promise.resolve()
    expect(ready()).toBeNull()
    pending.shift()!(result)
    await Promise.resolve()
    expect(ready()).toBeTruthy()
    applyAgentState('a-terminal', 'disconnected', null)
    expect(ready()).toBeNull()
    applyAgentState('a-terminal', 'idle', null)
    expect(ready()).toBeTruthy()
    useStore.setState({ chatScope: 'all' })
    expect(ready()).toBeNull()
  } finally {
    unsubscribe()
    vi.stubGlobal('window', previous)
    vi.stubGlobal('document', previousDocument)
  }
})

it('retains the selected tab if its shell exited while the browser was away', async () => {
  const previous = window
  const previousDocument = globalThis.document
  const terminalAttach = vi.fn(async () => null)
  vi.stubGlobal('window', { vide: { terminalAttach, ptyView: vi.fn(), ptySync: vi.fn() } })
  vi.stubGlobal('document', { visibilityState: 'visible' })
  try {
    reportView()
    useStore.setState({ booting: false })
    reportView()
    await Promise.resolve()
    expect(terminalAttach).toHaveBeenCalledOnce()
    expect(useStore.getState()).toMatchObject({
      selectedId: 'a-terminal',
      statuses: { 'a-terminal': 'exited' }
    })
  } finally {
    vi.stubGlobal('window', previous)
    vi.stubGlobal('document', previousDocument)
  }
})

it.each(['click', 'keyboard'] as const)('clears only the opened terminal on workspace selection via %s', (via) => {
  useStore.setState({
    agents: [...useStore.getState().agents, agent('b-other', 'b-main')],
    unread: { 'b-terminal': true, 'b-other': true }
  })
  selectWorkspace('b-main', via)
  expect(useStore.getState().selectedId).toBe('b-terminal')
  expect(useStore.getState().unread).toEqual({ 'b-other': true })
})

it('acknowledges the agent opened by keyboard workspace cycling', () => {
  useStore.setState({ unread: { 'b-terminal': true } })
  selectSibling(1)
  expect(useStore.getState().selectedId).toBe('b-terminal')
  expect(useStore.getState().unread).toEqual({})
})

it('acknowledges the fallback terminal when the selected terminal closes', () => {
  useStore.setState({
    agents: [...useStore.getState().agents, agent('a-other', 'a-main')],
    unread: { 'a-other': true, 'b-terminal': true }
  })
  dropAgent('a-terminal')
  expect(useStore.getState().selectedId).toBe('a-other')
  expect(useStore.getState().unread).toEqual({ 'b-terminal': true })
})

describe('workspace keyboard navigation', () => {
  it('starts with machine groups collapsed and publishes only the workspaces in the sidebar', () => {
    expect(useStore.getState().expandedMachines).toEqual([])
    const projects = ['inactive', 'terminal', 'browser', 'chat'].map(project)
    const workspaces: Workspace[] = [
      ...projects.map((p): Workspace => ({ ...workspace(p.id, p.id), kind: 'main' })),
      workspace('running', 'terminal'),
      workspace('idle', 'terminal'),
      workspace('worker', 'chat')
    ]
    const agents = [agent('live', 'running'), agent('orphan', 'removed')]
    const worker = { workspaceId: 'worker', kindId: 'codex', status: 'idle' as const, title: 'Private job' }
    const summary = overview(
      {
        projects,
        workspaces,
        agents,
        version: 2,
        workerTabs: [
          { ...worker, scope: 'all', agentId: 'first' },
          { ...worker, scope: 'chat', agentId: 'second' }
        ]
      },
      {},
      undefined,
      ['browser']
    )
    expect(summary.workspaces.at(-1)?.workers).toEqual([
      { scope: 'all', agentId: 'first' },
      { scope: 'chat', agentId: 'second' }
    ])
    expect(summary.projects.map((p) => p.id)).toEqual(['terminal', 'browser', 'chat'])
    expect(summary.workspaces.map((w) => w.id)).toEqual(['terminal', 'running', 'browser', 'chat', 'worker'])
    expect(summary.agents.map((a) => a.id)).toEqual(['live'])
    expect(summary.projects[0]).toEqual({ id: 'terminal', name: 'terminal' })
  })

  it('keeps workspaces with browser tabs visible after their last terminal closes', () => {
    const projects = [project('a'), project('b')]
    const workspaces = [workspace('a-main', 'a'), workspace('b-main', 'b')]
    expect(sidebarWorkspaces(projects, workspaces, [], ['b-main']).map((w) => w.id)).toEqual(['b-main'])
    expect(sidebarWorkspaces(projects, workspaces, [], [])).toEqual([])
  })

  it('orders the left bar by workspace, with each workspace matching its terminal tabs and Cmd+S', () => {
    useStore.setState({
      workspaces: [workspace('a-main', 'a'), workspace('b-main', 'b'), workspace('a-new', 'a')],
      agents: [
        agent('b-terminal', 'b-main'),
        agent('new-terminal', 'a-new'),
        agent('a-second', 'a-main'),
        agent('a-first', 'a-main')
      ]
    })
    const s = useStore.getState()
    const navigation = workspaceNavigation(s.projects, s.workspaces, s.agents)
    expect(terminalNavigation(navigation, s.agents).map((a) => a.id)).toEqual([
      'a-second',
      'a-first',
      'new-terminal',
      'b-terminal'
    ])
    expect(workspaceTerminals(s.agents, 'a-main').map((a) => a.id)).toEqual(['a-second', 'a-first'])
    selectWorkspace('a-main', 'click')
    expect(useStore.getState().selectedId).toBe('a-second')
    dispatch('next-terminal')
    expect(useStore.getState().selectedId).toBe('a-first')
    dispatch('next-terminal')
    expect(useStore.getState().selectedId).toBe('a-second')
  })

  it('loops through all terminals and moves the latest state change to the front', () => {
    useStore.setState({
      workspaces: [workspace('a-main', 'a'), workspace('b-main', 'b'), workspace('a-new', 'a')],
      agents: [agent('a-terminal', 'a-main'), agent('b-terminal', 'b-main'), agent('new-terminal', 'a-new')]
    })
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('new-terminal')
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('b-terminal')
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('a-terminal')
    applyAgentState('b-terminal', 'waiting', null)
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('b-terminal')
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('new-terminal')
    dispatch('next-attention')
    expect(useStore.getState().selectedId).toBe('a-terminal')
  })

  it('visits a newly created workspace beside its project in both directions', async () => {
    vi.stubGlobal('window', {
      vide: {
        workspaceCreate: vi.fn().mockResolvedValue({
          workspace: workspace('a-new', 'a'),
          agent: agent('new-terminal', 'a-new')
        })
      }
    })
    await createWorkspace('a', 'a-new', 'shell')
    selectWorkspace('a-main', 'click')
    dispatch('next')
    expect(useStore.getState().selectedWorkspaceId).toBe('a-new')
    expect(activateVisual).toHaveBeenLastCalledWith('new-terminal')
    dispatch('next')
    expect(useStore.getState().selectedWorkspaceId).toBe('b-main')
    dispatch('prev')
    expect(useStore.getState().selectedWorkspaceId).toBe('a-new')
  })

  it('keeps a workspace saved but hides it when its terminal fails to launch', async () => {
    const terminalKill = vi.fn()
    vi.stubGlobal('window', {
      vide: {
        terminalKill,
        workspaceCreate: vi.fn().mockResolvedValue({
          workspace: workspace('a-empty', 'a'),
          launchError: 'Launch failed'
        })
      }
    })
    await createWorkspace('a', 'a-empty', 'shell')
    expect(useStore.getState()).toMatchObject({
      selectedWorkspaceId: 'a-empty',
      selectedId: null,
      selectedWorkerId: null
    })
    await requestClose()
    expect(terminalKill).not.toHaveBeenCalled()
    expect(useStore.getState().workspaces.some((w) => w.id === 'a-empty')).toBe(true)
    selectWorkspace('a-main', 'click')
    selectSibling(1)
    expect(useStore.getState().selectedWorkspaceId).toBe('b-main')
    selectSibling(1)
    expect(useStore.getState().selectedWorkspaceId).toBe('a-main')
  })

  it('uses the sidebar order for numbered jumps and excludes empty workspaces and projects', () => {
    useStore.setState({
      projects: [project('hidden'), project('a'), project('b')],
      workspaces: [
        workspace('hidden-main', 'hidden'),
        workspace('a-main', 'a'),
        workspace('b-main', 'b'),
        workspace('a-new', 'a')
      ]
    })
    const s = useStore.getState()
    expect(workspaceNavigation(s.projects, s.workspaces, s.agents).map((w) => w.id)).toEqual(['a-main', 'b-main'])
    expect(sidebarWorkspaces(s.projects, s.workspaces, s.agents).map((w) => w.id)).toEqual(['a-main', 'b-main'])
    for (const [index, id] of ['a-main', 'b-main'].entries()) {
      dispatch(`jump-${index + 1}` as 'jump-1' | 'jump-2' | 'jump-3')
      expect(useStore.getState().selectedWorkspaceId).toBe(id)
    }
  })

  it('keeps an idle Main in the sidebar but hides idle worktrees', () => {
    const projects = [project('c')]
    const workspaces = [
      { ...workspace('c-main', 'c'), kind: 'main' as const },
      workspace('c-busy', 'c'),
      workspace('c-idle', 'c')
    ]
    const agents = [agent('busy-terminal', 'c-busy')]
    expect(sidebarWorkspaces(projects, workspaces, agents).map((w) => w.id)).toEqual(['c-main', 'c-busy'])
  })

  it('hides a workspace after its last terminal closes and shows it again when a terminal opens', async () => {
    vi.stubGlobal('window', { vide: { terminalKill: vi.fn().mockResolvedValue(undefined) } })
    useStore.setState({ agents: [...useStore.getState().agents, agent('a-second', 'a-main')] })
    const visibleIds = () => {
      const s = useStore.getState()
      return workspaceNavigation(s.projects, s.workspaces, s.agents).map((w) => w.id)
    }
    await requestClose()
    expect(visibleIds()).toEqual(['a-main', 'b-main'])
    await requestClose()
    expect(visibleIds()).toEqual(['b-main'])
    expect(useStore.getState().workspaces.some((w) => w.id === 'a-main')).toBe(true)
    useStore.setState({ agents: [...useStore.getState().agents, agent('a-reopened', 'a-main')] })
    expect(visibleIds()).toEqual(['a-main', 'b-main'])
  })

  it('wraps and handles a missing selection or no visible workspaces', () => {
    selectSibling(-1)
    expect(useStore.getState().selectedWorkspaceId).toBe('b-main')
    selectSibling(1)
    expect(useStore.getState().selectedWorkspaceId).toBe('a-main')
    useStore.setState({ selectedWorkspaceId: null })
    selectSibling(-1)
    expect(useStore.getState().selectedWorkspaceId).toBe('b-main')
    useStore.setState({ selectedWorkspaceId: null })
    selectSibling(1)
    expect(useStore.getState().selectedWorkspaceId).toBe('a-main')
    useStore.setState({ agents: [], selectedWorkspaceId: null })
    selectSibling(1)
    expect(useStore.getState().selectedWorkspaceId).toBeNull()
  })
})

describe('workspace status', () => {
  const agents = [agent('one', 'w'), agent('two', 'w')]

  it('shows the most urgent agent status for a workspace', () => {
    expect(workspaceStatus(agents, { one: 'busy', two: 'waiting' })).toBe('waiting')
    expect(workspaceStatus(agents, { one: 'busy' })).toBe('busy')
    expect(workspaceStatus(agents, { one: 'exited', two: 'exited' })).toBe('exited')
    expect(workspaceStatus([], {})).toBe('idle')
  })
})

it('opens a chat-only workspace from shortcuts and keeps mixed tabs independent of terminal focus', () => {
  const w = workspace('plan', 'a')
  const worker = {
    scope: 'all',
    agentId: 'worker',
    workspaceId: w.id,
    title: 'Plan',
    kindId: 'codex',
    status: 'waiting' as const
  }
  useStore.setState({ workspaces: [...useStore.getState().workspaces, w], workerTabs: [worker] })
  dispatch('jump-2')
  expect(useStore.getState()).toMatchObject({ selectedWorkspaceId: 'plan', selectedId: null, chatScope: null })
  expect(activateVisual).not.toHaveBeenCalled()
  expect(workerStatus(worker)).toBe('waiting')
  useStore.setState({ agents: [...useStore.getState().agents, agent('shell', 'plan')] })
  dispatch('next-terminal')
  expect(useStore.getState().selectedId).toBe('shell')
  dispatch('next-terminal')
  expect(useStore.getState()).toMatchObject({ selectedId: null, selectedWorkerId: 'worker' })
  expect(activateVisual).toHaveBeenCalledTimes(1)
})

const workerTab = {
  scope: 'all',
  agentId: 'job',
  workspaceId: 'a-main',
  title: 'Task',
  kindId: 'codex',
  status: 'idle' as const
}

it('preserves a draft when a remote handoff changes worker tabs before the terminal inventory arrives', async () => {
  const previous = window
  const { projects, workspaces, agents } = useStore.getState()
  const tab = workerTab
  const native = { projects, workspaces, agents, workerTabs: [tab] }
  const terminal = {
    projects,
    workspaces,
    agents: [...agents, { ...agent('job', 'a-main'), kindId: 'codex' }],
    workerTabs: []
  }
  const stateLoad = vi
    .fn()
    .mockImplementationOnce(async () => {
      updateWorkers('all', [])
      return native
    })
    .mockResolvedValueOnce(terminal)
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({ ...native, workerTabs: [] })
  const drafts = vi.fn()
  vi.stubGlobal('window', { vide: { stateLoad }, machines: { drafts } })
  try {
    updateWorkers('all', [tab])
    selectWorker('job')
    agentDrafts.set('job', 'follow up')
    await syncState()
    expect(useStore.getState().workerTabs).toEqual([])
    await syncState()
    expect(useStore.getState().agents.some((a) => a.id === 'job')).toBe(true)
    expect(useStore.getState()).toMatchObject({
      selectedId: 'job',
      selectedWorkerId: null,
      selectedWorkspaceId: 'a-main'
    })
    updateWorkers('all', [tab])
    await syncState()
    expect(useStore.getState()).toMatchObject({
      selectedId: null,
      selectedWorkerId: 'job',
      selectedWorkspaceId: 'a-main'
    })
    expect(agentDrafts.get('job').text).toBe('follow up')
    expect(drafts.mock.calls).toEqual([[true]])
    await syncState()
    expect(drafts.mock.calls).toEqual([[true], [false]])
  } finally {
    agentDrafts.clear('job')
    vi.stubGlobal('window', previous)
  }
})

it.each(['chat', 'another tab'])('does not steal focus when a handoff finishes behind %s', async (destination) => {
  const previous = window
  const { projects, workspaces, agents } = useStore.getState()
  const job = {
    scope: 'all',
    agentId: 'job',
    workspaceId: 'a-main',
    kindId: 'codex',
    status: 'idle' as const,
    title: 'Task'
  }
  updateWorkers('all', [job])
  selectWorker('job')
  const stateLoad = async () => {
    updateWorkers('all', [])
    if (destination === 'chat') openChat()
    else selectAgent('a-terminal', 'click')
    vi.mocked(activateVisual).mockClear()
    return { projects, workspaces, agents: [...agents, agent('job', 'a-main')], workerTabs: [] }
  }
  vi.stubGlobal('window', { vide: { stateLoad, chatSwitch: vi.fn() } })
  try {
    await switchWorker('all', job.agentId, 'terminal')
    expect(useStore.getState()).toMatchObject(
      destination === 'chat' ? { chatScope: 'all', selectedId: 'job' } : { chatScope: null, selectedId: 'a-terminal' }
    )
    expect(activateVisual).not.toHaveBeenCalled()
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it.each(['all', 'b'])(
  'opens a terminal from a Chat card only if still in the initiating Chat (now %s)',
  async (scope) => {
    const previous = window
    const { projects, workspaces, agents } = useStore.getState()
    openChat('all')
    const stateLoad = async () => {
      openChat(scope)
      return { projects, workspaces, agents: [...agents, agent('job', 'a-main')], workerTabs: [] }
    }
    vi.stubGlobal('window', { vide: { stateLoad, chatSwitch: vi.fn() } })
    try {
      await switchWorker('all', 'job', 'terminal')
      expect(useStore.getState()).toMatchObject(
        scope === 'all' ? { chatScope: null, selectedId: 'job' } : { chatScope: 'b', selectedId: 'a-terminal' }
      )
    } finally {
      vi.stubGlobal('window', previous)
    }
  }
)

it('retains the latest worker activity during a read without losing other workers or changing focus', async () => {
  const previous = window
  const { projects, workspaces, agents } = useStore.getState()
  const job = {
    scope: 'all',
    agentId: 'job',
    workspaceId: 'a-main',
    kindId: 'codex',
    status: 'busy' as const,
    title: 'Task'
  }
  updateWorkers('all', [job])
  selectWorker('job')
  const stateLoad = async () => {
    updateWorkerActivity('all', job.agentId, 'Editing')
    useStore.setState({ selectedWorkspaceId: 'b-main', selectedId: 'b-terminal', chatScope: 'all' })
    return { projects, workspaces, agents, workerTabs: [job, { ...job, agentId: 'second' }] }
  }
  vi.stubGlobal('window', { vide: { stateLoad } })
  try {
    await syncState()
    expect(useStore.getState()).toMatchObject({
      workerTabs: [{ agentId: 'job', activity: 'Editing' }, { agentId: 'second' }],
      selectedId: 'b-terminal',
      chatScope: 'all'
    })
    expect(activateVisual).not.toHaveBeenCalled()
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it('clears only removed project prompts and invalid dialogs, including delayed status replies', async () => {
  const previous = window
  const { agents, workspaces, projects } = useStore.getState()
  const stateLoad = async () => ({
    projects: projects.slice(1),
    workspaces: workspaces.slice(1),
    agents: agents.slice(1),
    workerTabs: []
  })
  let finish!: () => void
  const worktreeStatus = () =>
    new Promise<void>((resolve) => {
      finish = resolve
    })
  vi.stubGlobal('window', { vide: { stateLoad, worktreeStatus } })
  try {
    const request = requestDeleteWorkspace('a-main')
    useStore.setState({
      chatPending: { all: 1, a: 2, b: 3 },
      lastChat: 'a',
      dialog: { kind: 'delete-workspace', workspaceId: 'a-main', dirty: true, hasOwnCommits: false }
    })
    await syncState()
    expect(useStore.getState().chatPending).toEqual({ all: 1, b: 3 })
    expect(useStore.getState().lastChat).toBe('all')
    expect(interaction(useStore.getState())).toBe('terminal')
    finish()
    await request
    expect(useStore.getState().dialog).toBeNull()
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it('preserves a newer selection and dialog while a workspace deletion is pending', async () => {
  const previous = window
  let finish!: () => void
  const deletion = new Promise<void>((resolve) => {
    finish = resolve
  })
  const newer = workspace('new', 'b')
  const persisted = {
    workerTabs: [],
    projects: [project('b')],
    workspaces: [newer, workspace('b-main', 'b')],
    agents: [agent('b-terminal', 'b-main')]
  }
  vi.stubGlobal('window', { vide: { workspaceDelete: () => deletion, stateLoad: async () => persisted } })
  try {
    useStore.setState({
      dialog: { kind: 'delete-workspace', workspaceId: 'a-main', dirty: false, hasOwnCommits: false },
      replies: { 'a-terminal': { text: 'done', at: 1 } }
    })
    const pending = confirmDeleteWorkspace(false)
    useStore.setState({ dialog: { kind: 'spawn' }, selectedWorkspaceId: 'b-main', selectedId: 'b-terminal' })
    finish()
    await pending
    expect(useStore.getState()).toMatchObject({
      ...persisted,
      selectedWorkspaceId: 'b-main',
      selectedId: 'b-terminal',
      dialog: { kind: 'spawn' }
    })
    expect(useStore.getState().replies).toEqual({})
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it('re-reads a stale inventory when a local terminal opens while loading', async () => {
  const previous = window
  const { agents, workspaces, projects } = useStore.getState()
  const added = agent('new', 'b-main')
  const stateLoad = vi
    .fn()
    .mockImplementationOnce(async () => {
      useStore.setState({ agents: [...agents, added] })
      return { agents, workspaces, projects, workerTabs: [] }
    })
    .mockResolvedValue({ agents: [...agents, added], workspaces, projects, workerTabs: [] })
  vi.stubGlobal('window', { vide: { stateLoad } })
  try {
    await syncState()
    expect(stateLoad).toHaveBeenCalledTimes(2)
    expect(useStore.getState().agents).toContain(added)
  } finally {
    vi.stubGlobal('window', previous)
  }
})

it.each(['servers', 'branches'] as const)('closes the %s menu before the terminal', (toolbarMenu) => {
  useStore.setState({ toolbarMenu })
  dispatch('close')
  expect(useStore.getState()).toMatchObject({ toolbarMenu: null, selectedId: 'a-terminal' })
})

it('keeps global shortcuts available when the search terminal disappears', () => {
  useStore.setState({ searchOpen: true, selectedId: null })
  dispatch('palette')
  expect(useStore.getState().dialog?.kind).toBe('palette')
})

it.each(['settings', 'palette', 'spawn'] as const)('protects the underlying terminal when closing %s', (kind) => {
  const terminalKill = vi.fn()
  const previous = window.vide
  window.vide = { terminalKill } as unknown as typeof window.vide
  try {
    useStore.setState({ dialog: { kind }, searchOpen: true })
    dispatch('browser-close-tab')
    expect(useStore.getState().dialog?.kind).toBe(kind)
    dispatch('close')
    expect(terminalKill).not.toHaveBeenCalled()
    expect(useStore.getState().dialog).toBeNull()
    expect(useStore.getState().searchOpen).toBe(true)
  } finally {
    window.vide = previous
  }
})
