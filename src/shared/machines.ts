import type { LinkState } from './pairing'
import { sidebarWorkspaces } from './sidebar'
import type { AgentStatus, PersistedState, SessionAgent } from './types'

type MachineStatus = 'locked' | 'online' | 'offline'
export interface MachineOverview {
  projects: { id: string; name: string }[]
  workspaces: { projectId: string; id: string; name: string; workers: { agentId: string; scope: string }[] }[]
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
  links?: Record<string, LinkState>
}

export interface Destination {
  machine: string
  workspace?: string
  worker?: string
  agent?: string
  chat?: string
  sidebar?: { panelPinned: boolean; panelWidth: number; expandedMachines: string[] }
}
export interface MachineApi {
  current: string
  list(): Promise<Machine[]>
  allow(id: string, enabled: boolean): Promise<void>
  pair(route: string, action: 'confirm' | 'reject' | 'retry', code?: string): Promise<void>
  select(target: Destination): Promise<void>
  onList(cb: (machines: Machine[]) => void): () => void
  onSelect(cb: (target: Destination) => void): () => void
  drafts(dirty: boolean): void
  ready(): void
  failed(): void
}

// Send only the sidebar data to other desktop views. Paths, prompts, diffs
// and terminal contents belong to the owning machine's renderer.
export function overview(
  state: PersistedState,
  pending: Record<string, number> = {},
  describe?: (agent: SessionAgent) => { state: string },
  browserWorkspaceIds: string[] = [],
  workers: { agentId: string; scope: string; workspaceId: string }[] = []
): MachineOverview {
  const listed = sidebarWorkspaces(state.projects, state.workspaces, [...state.agents, ...workers], browserWorkspaceIds)
  const projectIds = new Set(listed.map((w) => w.projectId))
  const workspaceIds = new Set(listed.map((w) => w.id))
  return {
    projects: state.projects.filter((p) => projectIds.has(p.id)).map(({ id, name }) => ({ id, name })),
    workspaces: listed.map(({ id, projectId, name }) => ({
      id,
      projectId,
      name,
      workers: workers.filter((w) => w.workspaceId === id).map(({ agentId, scope }) => ({ agentId, scope }))
    })),
    agents: state.agents.flatMap((agent) => {
      if (!agent.workspaceId || !workspaceIds.has(agent.workspaceId)) return []
      const status = describe?.(agent).state
      return [
        {
          id: agent.id,
          workspaceId: agent.workspaceId,
          title: agent.title || agent.kindId,
          status:
            status === 'idle' || status === 'busy' || status === 'waiting' || status === 'exited' ? status : undefined
        }
      ]
    }),
    pending
  }
}
