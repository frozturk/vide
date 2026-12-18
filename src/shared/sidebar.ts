import type { Project, SessionAgent, Workspace } from './types'

export function sidebarWorkspaces(
  projects: Project[],
  workspaces: Workspace[],
  agents: Pick<SessionAgent, 'workspaceId'>[],
  browserWorkspaceIds: string[] = []
): Workspace[] {
  const active = new Set(browserWorkspaceIds)
  for (const agent of agents) if (agent.workspaceId) active.add(agent.workspaceId)
  for (const w of workspaces) if (w.setupFailed) active.add(w.id)
  const visible = new Set(workspaces.filter((w) => active.has(w.id)).map((w) => w.projectId))
  return projects
    .filter((p) => visible.has(p.id))
    .flatMap((p) => workspaces.filter((w) => w.projectId === p.id && (w.kind === 'main' || active.has(w.id))))
}
