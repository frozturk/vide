import type { Machine } from '../../shared/machines'
import { runtime } from './runtime'
import { useStore } from './store'
import { activateVisual, createTerminal, feedData, terminals, refit } from './terminals'
import * as actions from './actions'

const current = runtime.machine
const remote = runtime.remoteDesktop
const attached = new Set<string>()

let viewed: string | null | undefined

export function reportView(): void {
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
  void window.vide
    .terminalAttach({ id })
    .then((result) => {
      if (!result) {
        attached.delete(id)
        actions.dropAgent(id)
        return
      }
      if (result.resumeFailed) actions.showInterrupted(id)
      else if (viewed === id) {
        refit(id)
        activateVisual(id)
      }
    })
    .catch(() => {
      attached.delete(id)
      if (viewed === id) feedData(id, '\r\nCould not attach to this machine. Reopen the session to retry.\r\n')
    })
}

export function installMachines(refreshChatPending: () => Promise<void>): void {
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

export function resetView() {
  viewed = undefined
  reportView()
}

export function forgetView(agentId: string) {
  attached.delete(agentId)
}
