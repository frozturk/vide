import type { AgentStatus, PersistedState, SessionAgent } from './types'

export type MachineStatus = 'locked' | 'online' | 'offline'
export interface MachineOverview {
  projects: { id: string; name: string }[]
  workspaces: { projectId: string; id: string; name: string; chatOwner?: string }[]
  agents: { id: string; workspaceId: string; title: string; status?: AgentStatus }[]
  pending: Record<string, number>
}

export interface Machine {
  id: string
  name: string
  status: MachineStatus
  role?: 'desktop' | 'viewer'
  allowed?: boolean
  overview?: MachineOverview
}

export interface Destination {
  machine: string
  workspace?: string
  agent?: string
  chat?: string
  sidebar?: { panelPinned: boolean; panelWidth: number; collapsedMachines: string[] }
}
export interface MachineApi {
  current: string
  list(): Promise<Machine[]>
  allow(id: string, enabled: boolean): Promise<void>
  select(target: Destination): Promise<void>
  onList(cb: (machines: Machine[]) => void): () => void
  onSelect(cb: (target: Destination) => void): () => void
  ready(): void
  failed(): void
}

// Send only the sidebar data to other desktop views. Paths, prompts, diffs
// and terminal contents belong to the owning machine's renderer.
export function overview(state: PersistedState, pending: Record<string, number> = {},
  describe?: (agent: SessionAgent) => { state: string }): MachineOverview {
  return {
    projects: state.projects.map(({ id, name }) => ({ id, name })),
    workspaces: state.workspaces.map(({ id, projectId, name, chatOwner }) => ({ id, projectId, name, chatOwner })),
    agents: state.agents.flatMap((agent) => {
      if (!agent.workspaceId) return []
      const status = describe?.(agent).state
      return [{ id: agent.id, workspaceId: agent.workspaceId, title: agent.title || agent.kindId,
        status: status === 'idle' || status === 'busy' || status === 'waiting' || status === 'exited' ? status : undefined }]
    }),
    pending
  }
}
