import type { Machine } from '../../shared/machines'
import { runtime } from './runtime'
import { useStore } from './store'
import { activateVisual, createTerminal, feedData, terminals, refit } from './terminals'
import * as actions from './actions'

const current = runtime.machine
const remote = runtime.remoteDesktop

let viewed: string | null | undefined

export function reportView(): void {
  const s = useStore.getState()
  if (s.booting || s.connection !== 'online') {
    viewed = undefined
    return
  }
  if (!s.machineActive && remote && viewed === undefined) return
  const selected = s.machineActive && !s.chatScope ? s.selectedId : null
  // Mount the selected xterm even when a browser loads in the background.
  // Subscribe to the host only when this view can display its output.
  if (selected && !runtime.local && !terminals.has(selected)) {
    const agent = s.agents.find((a) => a.id === selected)
    if (agent) createTerminal(selected, agent.kindId)
  }
  // Electron can still report a newly selected WebContentsView as hidden.
  const visible = remote || document.visibilityState === 'visible'
  const id = visible && selected && s.statuses[selected] !== 'exited' ? selected : null
  if (id === viewed) return
  viewed = id
  window.vide.ptyView(id)
  if (!id || runtime.local) return
  void window.vide
    .terminalAttach({ id })
    .then((result) => {
      const current = useStore.getState()
      if (current.statuses[id] === 'exited' || !current.agents.some((a) => a.id === id)) return
      // Only a host inventory change removes a tab. An exited worktree can
      // still have a useful screen in this renderer.
      if (!result) return actions.applyAgentState(id, 'exited', null)
      if (result.resumeFailed) return actions.showInterrupted(id)
      // Reattaching after a tab switch must not focus the terminal behind
      // an open palette, search field or dialog.
      if (viewed === id) refit(id)
    })
    .catch(() => {
      if (viewed === id) feedData(id, '\r\nCould not attach to this machine. Reopen the session to retry.\r\n')
    })
}

export function installMachines(refreshRemote: () => void): void {
  const api = window.machines
  if (!api) return
  const update = (machines: Machine[]) => {
    const s = useStore.getState()
    const machine = machines.find((item) => item.id === current)
    if (!remote) {
      useStore.setState({ machines })
      return
    }
    const online = machine?.status === 'online'
    const reconnected = online && s.connection !== 'online'
    useStore.setState({ machines, connection: online ? 'online' : 'reconnecting' })
    if (reconnected) refreshRemote()
  }
  let received = false
  api.onList((items) => {
    received = true
    update(items)
  })
  void api.list().then((items) => {
    if (!received) update(items)
  })
  api.onSelect((target) => {
    const active = target.machine === current
    // The local view remains underneath a remote one. Release its focused
    // button and prevent Space or a delayed focus call from activating it.
    document.body.inert = !active
    useStore.setState({ machineActive: false, panel: 'closed', drawerOpen: false })
    if (!active) return
    if (target.worker && useStore.getState().workerTabs.some((w) => w.agentId === target.worker))
      actions.selectWorker(target.worker)
    else if (target.chat) actions.openChat(target.chat)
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
  // Reloading a machine view clears its in-memory composers.
  api.drafts(false)
  api.ready()
}
