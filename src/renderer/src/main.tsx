import { reconcileDrafts } from './drafts'
import { runtime } from './runtime'
import './styles.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useStore } from './store'
import { activateVisual, feedData, focusTerminal, terminals, refit } from './terminals'
import { terminalSnapshot } from './terminalSnapshot'
import { installMachines, reportView } from './machineViews'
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
const remote = runtime.remoteDesktop

function loadSnapshot() {
  return Promise.all([window.vide.configGet(), window.vide.recentDirsLoad(), window.vide.stateLoad()])
}

function initialSnapshot(): ReturnType<typeof loadSnapshot> {
  if (!runtime.viewer) return loadSnapshot()
  document.documentElement.classList.add('web')
  if ('serviceWorker' in navigator && !import.meta.env.DEV)
    void navigator.serviceWorker.register('sw.js').catch(() => {})

  // Each connection gets a fresh snapshot until the renderer can mount.
  // Only retry reads interrupted by a disconnect, never user actions.
  return new Promise((resolve, reject) => {
    let initialized = false
    let generation = 0
    window.vide = createWebApi(
      () => {
        useStore.setState({ connection: 'online' })
        if (initialized) {
          refreshRemote()
          return
        }
        const current = generation
        void loadSnapshot().then(
          (snapshot) => {
            if (current !== generation) return
            initialized = true
            resolve(snapshot)
          },
          (error) => {
            if (current === generation) reject(error)
          }
        )
      },
      () => {
        generation++
        useStore.setState({ connection: 'reconnecting' })
      }
    )
  })
}

function refreshRemote() {
  void actions.syncState().then(() => {
    if (useStore.getState().connection === 'online') window.vide.ptySync()
  })
  const before = useStore.getState().recentDirs
  void window.vide
    .recentDirsLoad()
    .then((recentDirs) => {
      if (useStore.getState().recentDirs === before) useStore.setState({ recentDirs })
    })
    .catch(console.error)
  void actions.reloadConfigFromServer().catch(console.error)
  void refreshChatPending()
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
    useStore.setState((s) => ({
      workerTabs: [...saved.filter((w) => !changed(w.scope)), ...s.workerTabs.filter((w) => changed(w.scope))]
    }))
  }
}

async function bootstrap(): Promise<void> {
  // A reload starts with no in-memory composers. Report this before the
  // first render so slow background restores cannot clear a new draft.
  window.machines?.drafts(false)
  useStore.subscribe(reconcileDrafts)
  syncViewport()
  const [config, recentDirs, persisted] = await initialSnapshot()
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
    const s = useStore.getState()
    const agent = s.agents.find((a) => a.id === agentId)
    if (!agent || s.statuses[agentId] === 'exited') return
    if (resumable) return actions.showInterrupted(agentId)
    if (s.workspaces.find((w) => w.id === agent.workspaceId)?.kind === 'worktree') {
      useStore.setState({ statuses: { ...s.statuses, [agentId]: 'exited' } })
      return
    }
    actions.dropAgent(agentId)
  })

  window.vide.onPtyState(({ agentId, state, activity }) => actions.applyAgentState(agentId, state, activity))
  window.vide.onPtyReply(({ agentId, text, at }) =>
    useStore.setState((s) => ({ replies: { ...s.replies, [agentId]: { text, at } } }))
  )

  window.vide.onChatChanged(({ scope, pending, workers, activity }) => {
    if (activity) {
      useStore.setState((s) => ({
        workerTabs: s.workerTabs.map((w) =>
          w.scope === scope && w.agentId === activity.agentId ? { ...w, activity: activity.label } : w
        )
      }))
      return
    }
    if (workers) {
      workerUpdates.set(scope, (workerUpdates.get(scope) ?? 0) + 1)
      useStore.setState((s) => ({ workerTabs: [...s.workerTabs.filter((w) => w.scope !== scope), ...workers] }))
    }
    const s = useStore.getState()
    if ((s.chatPending[scope] ?? 0) !== pending)
      useStore.setState({ chatPending: { ...s.chatPending, [scope]: pending } })
  })
  const chatReady = refreshChatPending()
  window.vide.onStateChanged(() => void actions.syncState())
  window.vide.onRecentChanged((recentDirs) => useStore.setState({ recentDirs }))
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
    if (!runtime.nativeWindow) return
    // Let Electron finish restoring the previously focused element first.
    requestAnimationFrame(() => {
      const s = useStore.getState()
      if (
        !document.hasFocus() ||
        (s.compact && !runtime.local) ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], [data-browser-pane]')
      )
        return
      focusTerminal(s.selectedId)
    })
  })
  document.addEventListener('visibilitychange', reassertSize)
  document.addEventListener('visibilitychange', reportView)
  useStore.subscribe(reportView)
  reportView()
  window.addEventListener('pointerdown', reassertSize, { passive: true })

  window.vide.onPtyTitle(({ agentId, title }) => {
    const st = useStore.getState()
    useStore.setState({ titles: { ...st.titles, [agentId]: title } })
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
  if (runtime.viewer && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
      if (
        data?.type === 'open-chat' &&
        (data.scope === 'all' || useStore.getState().projects.some((p) => p.id === data.scope))
      )
        actions.openChat(data.scope)
    })
  }
  if (runtime.viewer && (requested || useStore.getState().compact)) {
    await chatReady
    const pending = useStore.getState().chatPending
    const previous = localStorage.getItem(scope + 'chatScope')
    const last = persisted.projects.find((p) => p.id === previous)
    const target = requested === 'all' || persisted.projects.some((p) => p.id === requested) ? requested : undefined
    actions.openChat(target ?? Object.keys(pending).find((key) => pending[key]) ?? last?.id ?? 'all')
    if (requested) history.replaceState(null, '', location.pathname + location.search)
  }
  requestAnimationFrame(() => {
    useStore.setState({ booting: false })
    const { selectedId, chatScope } = useStore.getState()
    if (runtime.viewer && selectedId && !chatScope) activateVisual(selectedId)
  })
  await restoring
  // The host may deliver a worker destination immediately after machines:ready.
  if (runtime.remoteDesktop) await chatReady
  if (!runtime.local) window.vide.ptySync()
  installMachines(refreshRemote)
  setTimeout(() => useStore.setState({ suppressUnread: false }), 3000)
  useStore.subscribe((state, prev) => {
    if (state.chatScope && state.chatScope !== prev.chatScope)
      localStorage.setItem(scope + 'chatScope', state.chatScope)
    if (state.selectedId !== prev.selectedId && state.selectedId) {
      localStorage.setItem(`${scope}lastSelectedId`, state.selectedId)
    }
  })
  useStore.subscribe((state, prev) => {
    if (state.selectedWorkspaceId !== prev.selectedWorkspaceId && state.selectedWorkspaceId)
      localStorage.setItem(`${scope}lastWorkspaceId`, state.selectedWorkspaceId)
  })
}

void bootstrap().catch((err) => {
  if (!remote) throw err
  window.machines?.failed()
})
