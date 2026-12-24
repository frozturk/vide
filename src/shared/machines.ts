import type { LinkState } from './pairing'
import { sidebarWorkspaces } from './sidebar'
import type { Inventory, SessionAgent } from './types'

type MachineStatus = 'locked' | 'online' | 'offline'
export type MachineOverview = import('zod').infer<typeof import('./contracts').overview>

export interface Machine {
  id: string
  name: string
  status: MachineStatus
  role?: 'desktop' | 'viewer'
  allowed?: boolean
  overview?: MachineOverview
  links?: Record<string, LinkState>
}

// A desktop can retain its overview and pending requests during ICE recovery.
export function machineReady(machine: Machine | undefined): boolean {
  return (
    machine?.status === 'online' && !Object.values(machine.links ?? {}).some((link) => link.status === 'reconnecting')
  )
}

export type Destination = import('zod').infer<typeof import('./contracts').destination>

export interface MachineApi {
  current: string
  list(): Promise<Machine[]>
  allow(id: string, enabled: boolean): Promise<void>
  pair(route: string, action: 'confirm' | 'reject' | 'retry', code?: string): Promise<void>
  select(target: Destination): Promise<void>
  onList(cb: (machines: Machine[]) => void): () => void
  onSelect(cb: (target: Destination) => void): () => void
  onVisible(cb: (visible: boolean) => void): () => void
  drafts(dirty: boolean): void
  ready(): void
  failed(): void
}

// Send only the sidebar data to other desktop views. Paths, prompts, diffs
// and terminal contents belong to the owning machine's renderer.
export function overview(
  state: Inventory,
  pending: Record<string, number> = {},
  describe?: (agent: SessionAgent) => { state: string },
  browserWorkspaceIds: string[] = []
): MachineOverview {
  const workers = state.workerTabs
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
            status === 'idle' ||
            status === 'busy' ||
            status === 'waiting' ||
            status === 'disconnected' ||
            status === 'exited'
              ? status
              : undefined
        }
      ]
    }),
    pending
  }
}
