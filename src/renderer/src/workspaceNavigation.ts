import type { WorkerTab } from '../../shared/chat'
import type { Machine } from '../../shared/machines'
import type { Agent, AgentStatus, Project, Workspace } from '../../shared/types'

export function navigableMachines(machines: Machine[]): Machine[] {
  // "allowed" controls access in the opposite direction.
  return machines.filter((m) => m.role !== 'viewer' && m.status === 'online')
}

export function workerStatus(worker: WorkerTab): AgentStatus {
  if (worker.status === 'waiting') return 'waiting'
  if (worker.status === 'starting' || worker.status === 'busy') return 'busy'
  return worker.status === 'failed' ? 'exited' : 'idle'
}

export function workspaceNavigation(
  projects: Project[],
  workspaces: Workspace[],
  agents: Agent[],
  workers: WorkerTab[] = []
): Workspace[] {
  const activeWorkspaceIds = new Set([...agents, ...workers].map((agent) => agent.workspaceId))
  return projects.flatMap((project) =>
    workspaces.filter((workspace) => workspace.projectId === project.id && activeWorkspaceIds.has(workspace.id))
  )
}

export function workspaceTerminals(agents: Agent[], workspaceId: string | null): Agent[] {
  return agents.filter((agent) => agent.workspaceId === workspaceId)
}

export function terminalNavigation(workspaces: Workspace[], agents: Agent[]): Agent[] {
  return workspaces.flatMap((workspace) => workspaceTerminals(agents, workspace.id))
}

export function switchQueue(queue: string[], agents: Agent[]): string[] {
  const ids = agents.map((agent) => agent.id)
  const kept = queue.filter((id) => ids.includes(id))
  return [...kept, ...ids.filter((id) => !kept.includes(id))]
}

export function workspaceStatus(agents: Pick<Agent, 'id'>[], statuses: Record<string, AgentStatus>): AgentStatus {
  const values = agents.map((agent) => statuses[agent.id] ?? 'idle')
  if (values.includes('waiting')) return 'waiting'
  if (values.includes('busy')) return 'busy'
  if (values.length && values.every((value) => value === 'exited')) return 'exited'
  return 'idle'
}
