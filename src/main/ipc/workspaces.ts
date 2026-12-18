import type { Handlers } from '../../shared/channels'
import { stopProject, workspaceBusy } from '../chatRuntime'
import { loadRecent, saveRecent } from '../recent'
import { addProject, removeProject } from '../services/projects'
import { attachTerminal, closeTerminal, spawnTerminal } from '../services/terminals'
import { adoptWorkspace, createWorkspace, deleteOrphan, deleteWorkspace, listOrphans } from '../services/workspaces'
import { loadState } from '../state'

export function workspacesHandlers() {
  return {
    'state:load': loadState,
    'recent:load': loadRecent,
    'recent:save': saveRecent,
    'terminal:spawn': spawnTerminal,
    'terminal:attach': attachTerminal,
    'terminal:kill': (p) => closeTerminal(p.agentId),
    'project:add': addProject,
    'project:remove': (p) => removeProject(p.projectId, () => stopProject(p.projectId)),
    'workspace:create': (req, client) => createWorkspace(req, client),
    'workspace:adopt': adoptWorkspace,
    'workspace:delete': (req, client) => deleteWorkspace(req, client, workspaceBusy),
    'git:orphanWorktrees': (p) => listOrphans(p.cwd),
    'git:deleteOrphan': (p, client) => deleteOrphan(p.path, client, workspaceBusy)
  } satisfies Partial<Handlers>
}
