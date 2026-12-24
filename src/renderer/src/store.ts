import { runtime } from './runtime'
import { create } from 'zustand'
import { useCallback, useEffect } from 'react'
import type { Agent, AgentStatus, BrowserTab, Config, Project, RecentDir, Workspace } from '../../shared/types'
import { PANEL_MAX_WIDTH, PANEL_MIN_WIDTH, PANEL_WIDTH } from '../../shared/layout'

type PanelState = 'closed' | 'hover' | 'keyboard'
type OverlayState = 'none' | 'diff'

export type DialogState =
  | { kind: 'settings' }
  | { kind: 'shares' }
  | { kind: 'palette' }
  | { kind: 'spawn' }
  | { kind: 'new-workspace' }
  | { kind: 'add-terminal' }
  | { kind: 'delete-workspace'; workspaceId: string; dirty: boolean; hasOwnCommits: boolean; missing?: boolean }

export interface VideStore {
  machines: import('../../shared/machines').Machine[]
  machineActive: boolean
  windowVisible: boolean
  expandedMachines: string[]
  toolbarMenu: 'branches' | 'servers' | null
  browserTabs: BrowserTab[]
  browserOpen: boolean
  browserFraction: number
  workerTabs: import('../../shared/chat').WorkerTab[]
  selectedWorkerId: string | null
  chatScope: string | null
  lastChat: string
  chatPending: Record<string, number>
  scriptPrompts: import('../../shared/chat').ChatApproval[]
  booting: boolean
  config: Config | null
  projects: Project[]
  workspaces: Workspace[]
  agents: Agent[]
  selectedWorkspaceId: string | null
  selectedId: string | null
  statuses: Record<string, AgentStatus>
  activities: Record<string, string | null>
  replies: Record<string, { text: string; at: number }>
  diffFullFile: boolean
  unread: Record<string, boolean>
  switchQueue: string[]
  titles: Record<string, string>
  panel: PanelState
  panelPinned: boolean
  panelWidth: number
  overlay: OverlayState
  dialog: DialogState | null
  recentDirs: RecentDir[]
  suppressUnread: boolean
  searchOpen: boolean
  searchSeq: number
  compact: boolean
  drawerOpen: boolean
  connection: 'online' | 'reconnecting'
  sharedFiles: import('../../shared/fileShares').FileOffer[]
  terminalView: { id: string | null; attached: boolean; deferInput?: (data: string) => void } | null
  ctrlArmed: boolean
}

const compactQuery = window.matchMedia('(max-width: 768px)')

export const useStore = create<VideStore>(() => ({
  machines: [],
  expandedMachines: [],
  machineActive: !runtime.remoteDesktop,
  windowVisible: true,
  toolbarMenu: null,
  browserTabs: [],
  browserOpen: false,
  browserFraction: Math.max(0.25, Math.min(0.85, Number(localStorage.getItem('browserFraction')) || 0.55)),
  chatScope: null,
  workerTabs: [],
  selectedWorkerId: null,
  lastChat: 'all',
  chatPending: {},
  scriptPrompts: [],
  booting: true,
  config: null,
  projects: [],
  workspaces: [],
  agents: [],
  selectedWorkspaceId: null,
  selectedId: null,
  statuses: {},
  activities: {},
  replies: {},
  diffFullFile: localStorage.getItem('diffFullFile') !== '0',
  unread: {},
  switchQueue: [],
  titles: {},
  panel: 'closed',
  panelPinned: localStorage.getItem('panelPinned') === '1',
  panelWidth: Math.min(
    PANEL_MAX_WIDTH,
    Math.max(PANEL_MIN_WIDTH, Number(localStorage.getItem('panelWidth')) || PANEL_WIDTH)
  ),
  overlay: 'none',
  dialog: null,
  recentDirs: [],
  suppressUnread: false,
  searchOpen: false,
  searchSeq: 0,
  compact: compactQuery.matches,
  drawerOpen: false,
  connection: 'online',
  sharedFiles: [],
  terminalView: null,
  ctrlArmed: false
}))

// Every selection path (workspace navigation, terminal removal, direct clicks)
// must acknowledge the terminal it opens, while preserving other unread agents.
useStore.subscribe((state) => {
  if (state.chatScope || !state.selectedId || !state.unread[state.selectedId]) return
  const unread = { ...state.unread }
  delete unread[state.selectedId]
  useStore.setState({ unread })
})

compactQuery.addEventListener('change', (e) => useStore.setState({ compact: e.matches, drawerOpen: false }))

// Keep the view identity so delayed input cannot cross a reattachment.
export function readyTerminal(s: VideStore, id: string) {
  const view = s.terminalView
  const status = s.statuses[id]
  return s.connection === 'online' &&
    view?.id === id &&
    view.attached &&
    status !== 'disconnected' &&
    status !== 'exited'
    ? view
    : null
}

// Ctrl is a one-shot modifier on the current compact terminal only.
useStore.subscribe((s) => {
  if (s.ctrlArmed && (!s.compact || !s.selectedId || !readyTerminal(s, s.selectedId)))
    useStore.setState({ ctrlArmed: false })
})

export function selectedWorkerTab(s: VideStore) {
  if (s.selectedId) return undefined
  return (
    s.workerTabs.find((w) => w.workspaceId === s.selectedWorkspaceId && w.agentId === s.selectedWorkerId) ??
    s.workerTabs.find((w) => w.workspaceId === s.selectedWorkspaceId)
  )
}

export function selectedAgent(s: VideStore): Agent | null {
  return s.agents.find((a) => a.id === s.selectedId) ?? null
}

export function selectedWorkspace(s: VideStore): Workspace | null {
  return s.workspaces.find((w) => w.id === s.selectedWorkspaceId) ?? null
}

export function selectedProject(s: VideStore): Project | null {
  const workspace = selectedWorkspace(s)
  return workspace ? (s.projects.find((p) => p.id === workspace.projectId) ?? null) : null
}

export function kindOf(s: VideStore, agent: Agent) {
  return s.config?.agentKinds.find((k) => k.id === agent.kindId) ?? null
}

export function useToolbarMenu(menu: NonNullable<VideStore['toolbarMenu']>) {
  const open = useStore((s) => s.toolbarMenu === menu)
  const setOpen = useCallback(
    (show: boolean) => {
      if (show || useStore.getState().toolbarMenu === menu) useStore.setState({ toolbarMenu: show ? menu : null })
    },
    [menu]
  )
  useEffect(() => () => setOpen(false), [setOpen])
  return [open, setOpen] as const
}

export function interaction(s: VideStore) {
  if (s.dialog) return s.dialog.kind
  if (s.drawerOpen) return 'drawer'
  if (s.overlay === 'diff') return 'diff'
  if (s.toolbarMenu) return 'menu'
  if (s.searchOpen && s.selectedId) return 'search'
  if (s.chatScope) return 'chat'
  return 'terminal'
}

export function browserObscured(s: VideStore) {
  return interaction(s) !== 'terminal' || s.panel !== 'closed'
}
