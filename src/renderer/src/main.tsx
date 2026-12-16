import './styles.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useStore } from './store'
import { activateVisual, createTerminal, feedData, focusTerminal, terminals, refit } from './terminals'
import { terminalSnapshot } from './terminalSnapshot'
import type { Machine } from '../../shared/machines'
import { dispatch, installKeyboard } from './shortcuts'
import * as actions from './actions'
import { createWebApi } from './webApi'
import { composerFocused, rememberKeyboard } from './keyboard'

function syncViewport(): void {
  const vv = window.visualViewport
  const root = document.documentElement
  let stable = window.innerHeight
  let width = window.innerWidth
  const update = (): void => {
    const visible = vv ? vv.height : window.innerHeight
    if (window.innerWidth !== width || visible >= stable - 120) {
      width = window.innerWidth
      stable = window.innerHeight
    }
    const keyboard = vv ? Math.max(0, stable - vv.height - vv.offsetTop) : 0
    root.style.setProperty('--vv-h', `${visible}px`)
    if (keyboard > 120) {
      root.style.setProperty('--kb-h', `${keyboard}px`)
      root.classList.add('keyboard-open')
      rememberKeyboard(keyboard)
    } else if (!composerFocused()) {
      root.style.setProperty('--kb-h', '0px')
      root.classList.remove('keyboard-open')
    }
    if (vv && vv.offsetTop > 0) window.scrollTo(0, 0)
  }
  update()
  vv?.addEventListener('resize', update)
  vv?.addEventListener('scroll', update)
  window.addEventListener('resize', update)
}

const scope = location.pathname.match(/^\/i\/[\w-]+\//)?.[0] ?? ''
const current = window.machines?.current ?? 'local'
const remote = current !== 'local'
const attached = new Set<string>()

let viewed: string | null | undefined

function reportView(): void {
  const s = useStore.getState()
  // Electron can still report a newly selected WebContentsView as hidden.
  const visible = s.machineActive && (remote || document.visibilityState === 'visible')
  const id = visible && s.connection === 'online' && !s.chatScope ? s.selectedId : null
  if (id === viewed) return
  viewed = id
  // A new renderer can share a still-live relay client. Its xterm has no
  // screen yet, even if the host has not seen any output since the last view.
  const needsScreen = remote && !!id && !(attached.has(id) && terminals.has(id))
  window.vide.ptyView(id, needsScreen)
  if (!id || !needsScreen) return
  const agent = s.agents.find((a) => a.id === id)
  if (!agent) return
  attached.add(id)
  createTerminal(id, agent.kindId)
  void window.vide.terminalAttach({ id, workspaceId: agent.workspaceId, kindId: agent.kindId, cwd: agent.cwd,
    worktreePath: agent.worktreePath, worktreeBranch: agent.worktreeBranch, baseSha: agent.baseSha, createdAt: agent.createdAt })
    .then((result) => {
      if (!result) { attached.delete(id); actions.dropAgent(id); return }
      if (result.resumeFailed) actions.showInterrupted(id)
      else if (viewed === id) { refit(id); activateVisual(id) }
    }).catch(() => {
      attached.delete(id)
      if (viewed === id) feedData(id, '\r\nCould not attach to this machine. Reopen the session to retry.\r\n')
    })
}

function installMachines(): void {
  const api = window.machines
  if (!api) return
  const update = (machines: Machine[]) => {
    const s = useStore.getState()
    const machine = machines.find((item) => item.id === current)
    if (!remote) { useStore.setState({ machines }); return }
    const online = machine?.status === 'online'
    if (!online) attached.clear()
    const statuses = { ...s.statuses }
    for (const agent of machine?.overview?.agents ?? []) {
      if (agent.status && !attached.has(agent.id)) statuses[agent.id] = agent.status
    }
    const reconnected = online && s.connection !== 'online'
    if (reconnected) {
      viewed = undefined
      for (const entry of terminals.values()) entry.term.reset()
    }
    useStore.setState({ machines, statuses, connection: online ? 'online' : 'reconnecting' })
    if (reconnected) {
      void actions.syncState()
      void actions.reloadConfigFromServer().catch(() => {})
      void refreshChatPending()
    }
  }
  let received = false
  api.onList((items) => { received = true; update(items) })
  void api.list().then((items) => { if (!received) update(items) })
  api.onSelect((target) => {
    const active = target.machine === current
    // The local view remains underneath a remote one. Release its focused
    // button and prevent Space or a delayed focus call from activating it.
    document.body.inert = !active
    useStore.setState({ machineActive: false, panel: 'closed', drawerOpen: false })
    if (!active) return
    if (target.chat) actions.openChat(target.chat)
    else if (target.agent) actions.selectAgent(target.agent, 'click')
    else if (target.workspace) actions.selectWorkspace(target.workspace, 'click')
    const state = useStore.getState()
    if (remote && !state.chatScope && !state.selectedWorkspaceId && state.workspaces[0]) {
      actions.selectWorkspace(state.workspaces[0].id, 'click')
    }
    if (target.sidebar) {
      const { panelPinned, panelWidth, expandedMachines } = target.sidebar
      useStore.setState({ panelPinned, panelWidth, expandedMachines })
      if (!remote) {
        localStorage.setItem('panelPinned', panelPinned ? '1' : '0')
        localStorage.setItem('panelWidth', String(panelWidth))
      }
    }
    useStore.setState({ machineActive: true, compact: window.innerWidth <= 768 })
    const id = useStore.getState().selectedId
    if (id) activateVisual(id)
  })
  api.ready()
}

async function connectWeb(): Promise<void> {
  if (window.vide) return
  const { api, connection, ready } = createWebApi()
  window.vide = api
  useStore.setState({ isWeb: true })
  document.documentElement.classList.add('web')
  if ('serviceWorker' in navigator && !import.meta.env.DEV) void navigator.serviceWorker.register('sw.js').catch(() => {})
  connection.onClose(() => useStore.setState({ connection: 'reconnecting' }))
  connection.onOpen((reconnected) => {
    useStore.setState({ connection: 'online' })
    viewed = undefined
    reportView()
    if (reconnected) {
      void actions.reattachAll()
      void refreshChatPending()
    }
  })
  await ready
}

// A worker can change while the initial list is in flight, especially on reconnect.
const workerUpdates = new Map<string, number>()
async function refreshChatPending(): Promise<void> {
  const previous = useStore.getState().chatPending
  const previousUpdates = new Map(workerUpdates)
  const tabs = window.vide.chatWorkers().catch(() => null)
  const chatPending = await window.vide.chatPending().catch(() => null)
  if (chatPending && useStore.getState().chatPending === previous) useStore.setState({ chatPending })
  const saved = await tabs
  if (saved) {
    const changed = (scope: string) => previousUpdates.get(scope) !== workerUpdates.get(scope)
    useStore.setState((s) => ({ workerTabs: [
      ...saved.filter((w) => !changed(w.scope)), ...s.workerTabs.filter((w) => changed(w.scope))
    ] }))
  }
}

async function bootstrap(): Promise<void> {
  syncViewport()
  await connectWeb()
  if (remote) useStore.setState({ isWeb: true })
  const [config, recentDirs, persisted] = await Promise.all([window.vide.configGet(), window.vide.recentDirsLoad(), window.vide.stateLoad()])
  useStore.setState({ config, recentDirs, projects: persisted.projects, workspaces: persisted.workspaces })

  window.vide.onPtyData(({ agentId, data }) => feedData(agentId, data))
  window.vide.onTerminalSnapshot?.(async (agentId) => {
    const term = terminals.get(agentId)?.term
    if (!term) return null
    // Wait for pending output to be parsed, without changing focus or scroll.
    await new Promise<void>((done) => term.write('', done))
    return terminals.get(agentId)?.term === term ? terminalSnapshot(term.buffer.active) : null
  })

  window.vide.onPtyExit(({ agentId, resumable }) => {
    attached.delete(agentId)
    const s = useStore.getState()
    const agent = s.agents.find((a) => a.id === agentId)
    if (!agent) return
    if (resumable) return actions.showInterrupted(agentId)
    if (s.workspaces.find((w) => w.id === agent.workspaceId)?.kind === 'worktree') {
      useStore.setState({ statuses: { ...s.statuses, [agentId]: 'exited' } })
      return
    }
    if (!s.isWeb) void window.vide.terminalKill(agentId)
    actions.dropAgent(agentId)
  })

  window.vide.onPtyState(({ agentId, state, activity }) => actions.applyAgentState(agentId, state, activity))
  window.vide.onPtyReply(({ agentId, text, at }) => useStore.setState((s) => ({ replies: { ...s.replies, [agentId]: { text, at } } })))

  window.vide.onChatChanged(({ scope, pending, workers }) => {
    if (workers) {
      workerUpdates.set(scope, (workerUpdates.get(scope) ?? 0) + 1)
      useStore.setState((s) => ({ workerTabs: [...s.workerTabs.filter((w) => w.scope !== scope), ...workers] }))
    }
    const s = useStore.getState()
    if ((s.chatPending[scope] ?? 0) !== pending) useStore.setState({ chatPending: { ...s.chatPending, [scope]: pending } })
  })
  const chatReady = refreshChatPending()
  window.vide.onStateChanged(() => void actions.syncState())
  window.vide.onConfigChanged(() => void actions.reloadConfigFromServer())

  let lastAssert = 0
  const reassertSize = (): void => {
    const id = useStore.getState().selectedId
    if (!id || document.visibilityState !== 'visible' || Date.now() - lastAssert < 1500) return
    lastAssert = Date.now()
    refit(id)
  }
  window.addEventListener('focus', () => {
    reassertSize()
    if (!window.machines) return
    // Let Electron finish restoring the previously focused element first.
    requestAnimationFrame(() => {
      const s = useStore.getState()
      if (!document.hasFocus() || !s.machineActive || !s.selectedId || (s.compact && s.isWeb) || s.chatScope ||
        s.dialog || s.paletteOpen || s.settingsOpen || s.searchOpen || s.overlay !== 'none' ||
        document.querySelector('dialog[open]') ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], [data-browser-pane]')) return
      focusTerminal(s.selectedId)
    })
  })
  document.addEventListener('visibilitychange', reassertSize)
  document.addEventListener('visibilitychange', reportView)
  useStore.subscribe(reportView)
  reportView()
  window.addEventListener('pointerdown', reassertSize, { passive: true })

  window.vide.onPtyTitle(({ agentId, title }) => {
    const cleaned = title.replace(/^[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\s]+/u, '').trim()
    const st = useStore.getState()
    useStore.setState({ titles: { ...st.titles, [agentId]: cleaned } })
  })

  installKeyboard()
  if (import.meta.env.DEV) {
    ;(window as unknown as Record<string, unknown>).__vide = { useStore, terminals, dispatch, actions }
  }
  createRoot(document.getElementById('root')!).render(<App />)

  const saved = persisted.agents.filter((s) => s.id)
  const lastSelectedId = localStorage.getItem(`${scope}lastSelectedId`)
  const lastWorkspaceId = localStorage.getItem(`${scope}lastWorkspaceId`)
  useStore.setState({ suppressUnread: true })
  const restore = (s: (typeof saved)[number], select: boolean): Promise<void> =>
    actions.restoreAgent(s, select).catch((err) => console.error('agent restore failed', s, err))
  const first = saved.find((s) => s.id === lastSelectedId)
  const restoring = Promise.all(saved.filter((s) => s !== first).map((s) => restore(s, false)))
  await (first ? restore(first, true) : restoring)
  if (!remote && lastSelectedId && useStore.getState().agents.some((a) => a.id === lastSelectedId)) {
    actions.selectAgent(lastSelectedId, 'click')
  } else if (!remote && lastWorkspaceId && persisted.workspaces.some((w) => w.id === lastWorkspaceId)) {
    actions.selectWorkspace(lastWorkspaceId, 'click')
  } else if (!remote && persisted.workspaces[0]) {
    actions.selectWorkspace(persisted.workspaces[0].id, 'click')
  }
  const requested = location.hash.match(/^#chat=([\w-]+)$/)?.[1]
  if (!remote && useStore.getState().isWeb && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
      if (data?.type === 'open-chat' && (data.scope === 'all' || useStore.getState().projects.some((p) => p.id === data.scope))) actions.openChat(data.scope)
    })
  }
  if (!remote && useStore.getState().isWeb && (requested || useStore.getState().compact)) {
    await chatReady
    const pending = useStore.getState().chatPending
    const previous = localStorage.getItem(scope + 'chatScope')
    const last = persisted.projects.find((p) => p.id === previous)
    const target = requested === 'all' || persisted.projects.some((p) => p.id === requested) ? requested : undefined
    actions.openChat(target ?? Object.keys(pending).find((key) => pending[key]) ?? last?.id ?? 'all')
    if (requested) history.replaceState(null, '', location.pathname + location.search)
  }
  requestAnimationFrame(() => useStore.setState({ booting: false }))
  await restoring
  installMachines()
  if (!useStore.getState().isWeb) void window.vide.sessionSave(useStore.getState().agents.map((a) => ({ id: a.id, workspaceId: a.workspaceId, kindId: a.kindId, cwd: a.cwd, createdAt: a.createdAt })))
  setTimeout(() => useStore.setState({ suppressUnread: false }), 3000)
  useStore.subscribe((state, prev) => {
    if (state.chatScope && state.chatScope !== prev.chatScope) localStorage.setItem(scope + 'chatScope', state.chatScope)
    if (state.selectedId !== prev.selectedId && state.selectedId) {
      localStorage.setItem(`${scope}lastSelectedId`, state.selectedId)
    }
  })
  useStore.subscribe((state, prev) => {
    if (state.selectedWorkspaceId !== prev.selectedWorkspaceId && state.selectedWorkspaceId) localStorage.setItem(`${scope}lastWorkspaceId`, state.selectedWorkspaceId)
  })
  useStore.subscribe((state, prev) => {
    if (state.isWeb) return
    if (state.agents === prev.agents && state.titles === prev.titles) return
    void window.vide.sessionSave(
      state.agents.map((a) => {
        const workspace = state.workspaces.find((w) => w.id === a.workspaceId)
        return {
          id: a.id,
          workspaceId: a.workspaceId,
          kindId: a.kindId,
          cwd: a.cwd,
          worktreePath: workspace?.kind === 'worktree' ? workspace.path : undefined,
          worktreeBranch: workspace?.branch,
          baseSha: workspace?.baseSha,
          title: state.titles[a.id],
          createdAt: a.createdAt
        }
      })
    )
  })
}

void bootstrap().catch((err) => {
  if (!remote) throw err
  window.machines?.failed()
})
