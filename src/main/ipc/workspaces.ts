import type { Handlers } from '../../shared/channels'
import { stopProject, workspaceBusy } from '../chatRuntime'
import { loadRecent, recordRecent } from '../recent'
import { addProject, removeProject } from '../services/projects'
import { attachTerminal, closeTerminal, spawnTerminal } from '../services/terminals'
import { adoptWorkspace, createWorkspace, deleteOrphan, deleteWorkspace, listOrphans } from '../services/workspaces'
import { loadState } from '../state'

async function opened<T extends { workspaceId: string } | { workspace: { id: string } }>(
  operation: Promise<T>
): Promise<T> {
  const result = await operation
  const id = 'workspaceId' in result ? result.workspaceId : result.workspace.id
  const { projects, workspaces } = loadState()
  const workspace = workspaces.find((w) => w.id === id)
  const project = projects.find((p) => p.id === workspace?.projectId)
  if (project) recordRecent(project.rootPath)
  return result
}

export function workspacesHandlers() {
  return {
    'state:load': loadState,
    'recent:load': loadRecent,
    'terminal:spawn': (req, client) => opened(spawnTerminal(req, client)),
    'terminal:attach': attachTerminal,
    'terminal:kill': (p) => closeTerminal(p.agentId),
    'project:add': addProject,
    'project:remove': (p) => removeProject(p.projectId, workspaceBusy, () => stopProject(p.projectId)),
    'workspace:create': (req, client) => opened(createWorkspace(req, client)),
    'workspace:adopt': (req, client) => opened(adoptWorkspace(req, client)),
    'workspace:delete': (req, client) => deleteWorkspace(req, client, workspaceBusy),
    'git:orphanWorktrees': (p) => listOrphans(p.cwd),
    'git:deleteOrphan': (p, client) => deleteOrphan(p.path, client, workspaceBusy)
  } satisfies Partial<Handlers>
}
