import type { Agent, AgentStatus, Project, Workspace } from '../../shared/types'

export function sidebarWorkspaces(projects: Project[], workspaces: Workspace[], agents: Agent[], browserWorkspaceIds: string[] = []): Workspace[] {
  const activeWorkspaceIds = new Set([...agents.map((agent) => agent.workspaceId), ...browserWorkspaceIds, ...workspaces.filter((w) => w.chatOwner).map((w) => w.id)])
  const visibleProjectIds = new Set(workspaces.filter((workspace) => activeWorkspaceIds.has(workspace.id)).map((workspace) => workspace.projectId))
  return projects.filter((project) => visibleProjectIds.has(project.id))
    .flatMap((project) => workspaces.filter((workspace) =>
      workspace.projectId === project.id && (workspace.kind === 'main' || activeWorkspaceIds.has(workspace.id))
    ))
}

export function workspaceNavigation(projects: Project[], workspaces: Workspace[], agents: Agent[]): Workspace[] {
  const activeWorkspaceIds = new Set(agents.map((agent) => agent.workspaceId))
  return projects.flatMap((project) => workspaces.filter((workspace) =>
    workspace.projectId === project.id && activeWorkspaceIds.has(workspace.id)
  ))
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

export function workspaceStatus(agents: Agent[], statuses: Record<string, AgentStatus>): AgentStatus {
  const values = agents.map((agent) => statuses[agent.id] ?? 'idle')
  if (values.includes('waiting')) return 'waiting'
  if (values.includes('busy')) return 'busy'
  if (values.length && values.every((value) => value === 'exited')) return 'exited'
  return 'idle'
}
