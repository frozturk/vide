import type { Inventory } from '../../shared/types'
import type { VideStore } from './store'

// Only changes received during the current inventory read can supersede it.
export interface WorkerChanges {
  scopes: Set<string>
  activity: Map<string, string>
}

export function reconcileInventory(s: VideStore, snapshot: Inventory, changes: WorkerChanges) {
  const { projects, workspaces, agents } = snapshot
  const scopes = new Set(['all', ...projects.map((p) => p.id)])
  const spaces = new Set(workspaces.map((w) => w.id))
  const newer = s.workerTabs.filter((w) => changes.scopes.has(w.scope))
  const workers = snapshot.workerTabs
    .filter((w) => !changes.scopes.has(w.scope))
    .map((w) => {
      const activity = changes.activity.get(w.agentId)
      return activity === undefined ? w : { ...w, activity }
    })
  const workerTabs = [...workers, ...newer].filter((w) => scopes.has(w.scope) && spaces.has(w.workspaceId))
  const pending = Object.entries(s.chatPending).filter(([id]) => scopes.has(id))
  const dialog = s.dialog
  const previous = s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
  let selectedWorkspaceId = s.selectedWorkspaceId
  if (selectedWorkspaceId && !spaces.has(selectedWorkspaceId)) {
    selectedWorkspaceId = workspaces.find((w) => w.projectId === previous?.projectId)?.id ?? workspaces[0]?.id ?? null
  }

  // Both representations share one ID. A chat event can remove the worker
  // before the snapshot containing its replacement terminal arrives.
  const current =
    s.selectedId ?? s.selectedWorkerId ?? s.workerTabs.find((w) => w.workspaceId === s.selectedWorkspaceId)?.agentId
  const terminals = agents.filter((a) => a.workspaceId === selectedWorkspaceId)
  const tabs = workerTabs.filter((w) => w.workspaceId === selectedWorkspaceId)
  let selectedId = terminals.find((a) => a.id === current)?.id ?? null
  let selectedWorkerId = null
  if (!selectedId) {
    const keepWorker =
      tabs.some((w) => w.agentId === current) ||
      snapshot.workerTabs.some((w) => w.agentId === current && w.workspaceId === selectedWorkspaceId)
    if (keepWorker) selectedWorkerId = current ?? null
    else if (terminals.length) selectedId = terminals[0].id
    else selectedWorkerId = tabs[0]?.agentId ?? null
  }
  return {
    state: {
      projects,
      workspaces,
      workerTabs,
      selectedWorkspaceId,
      selectedId,
      selectedWorkerId,
      chatPending: pending.length === Object.keys(s.chatPending).length ? s.chatPending : Object.fromEntries(pending),
      chatScope: s.chatScope && !scopes.has(s.chatScope) ? 'all' : s.chatScope,
      lastChat: scopes.has(s.lastChat) ? s.lastChat : 'all',
      dialog: dialog?.kind === 'delete-workspace' && !spaces.has(dialog.workspaceId) ? null : dialog
    },
    draftOwners: { ...snapshot, workerTabs: [...snapshot.workerTabs, ...newer] }
  }
}
