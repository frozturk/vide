import { randomUUID } from 'crypto'
import type { Agent, AttachRequest, SessionAgent, SpawnRequest, Workspace } from '../../shared/types'
import { acceptsPrompt } from '../chatTools'
import { getConfig } from '../config'
import { projectRootOf, repoRoot } from '../git'
import { defaultShell } from '../platform'
import { attachPty, canResume, killPty, sessionName, spawnPty } from '../pty'
import { loadState, updateState } from '../state'
import { withWorkspace } from './workspaceAccess'

export function sessionAgent(agent: SessionAgent, workspace: Workspace): SessionAgent {
  return {
    id: agent.id, workspaceId: workspace.id, kindId: agent.kindId, cwd: agent.cwd,
    worktreePath: workspace.kind === 'worktree' ? workspace.path : undefined,
    worktreeBranch: workspace.branch, baseSha: workspace.baseSha, createdAt: agent.createdAt
  }
}

// Callers reserve this checkout for the duration of launch and registration.
export async function launchTerminal(workspace: Workspace, kindId: string, clientId: string, prompt?: string): Promise<Agent> {
  const cfg = getConfig()
  const kind = cfg.agentKinds.find(k => k.id === kindId)
  if (!kind) throw new Error('Unknown agent kind: ' + kindId)
  if (prompt && !acceptsPrompt(kind)) throw new Error('Unsupported worker command')
  const cwd = workspace.path
  const [root, projectRoot] = await Promise.all([repoRoot(cwd), projectRootOf(cwd)])
  const id = randomUUID()
  const title = sessionName(id, kindId, cwd)
  const shell = cfg.shell ?? defaultShell()
  const command = kind.command.replace('{prompt}', '').trim()
  if (prompt) await spawnPty(clientId, id, shell, command, cwd, kindId, prompt)
  else await spawnPty(clientId, id, shell, command, cwd, kindId)
  const createdAt = Date.now()
  const saved = sessionAgent({ id, cwd, kindId, createdAt }, workspace)
  try {
    updateState(state => ({ ...state, agents: [...state.agents, saved] }))
  } catch (error) {
    await killPty(id)
    throw error
  }
  return { ...saved, createdAt, workspaceId: workspace.id, title, sessionName: title, repoRoot: root, projectRoot }
}

export function spawnTerminal(req: SpawnRequest, clientId: string) {
  const workspace = loadState().workspaces.find(w => w.id === req.workspaceId)
  if (!workspace) throw new Error('Workspace not found')
  return withWorkspace(workspace.path, () => launchTerminal(workspace, req.kindId, clientId))
}

function forgetAgent(id: string) {
  updateState(state => state.agents.some(a => a.id === id)
    ? { ...state, agents: state.agents.filter(a => a.id !== id) } : state)
}

export async function closeTerminal(id: string) {
  await killPty(id)
  forgetAgent(id)
}

export async function attachTerminal(req: AttachRequest, clientId: string): Promise<Agent | null> {
  const saved = loadState().agents.find(a => a.id === req.id)
  if (!saved) return null
  const { id, kindId, cwd } = saved
  const kind = getConfig().agentKinds.find(k => k.id === kindId)
  if (!kind) throw new Error('Unknown agent kind: ' + kindId)
  const title = sessionName(id, kindId, cwd)
  // Probe Git before subscribing to exits. A resume can exit immediately.
  const [root, projectRoot] = await Promise.all([repoRoot(cwd), projectRootOf(cwd)])
  if (!loadState().agents.some(a => a.id === id)) return null
  const attached = await attachPty(clientId, id, kindId, cwd).catch(error => {
    if (!canResume(id, kind)) throw error
    console.error('[vide/resume] Could not attach', title, error)
    return false
  })
  if (!attached && !canResume(id, kind)) {
    forgetAgent(id)
    return null
  }
  return { ...saved, resumeFailed: !attached, workspaceId: saved.workspaceId!, title,
    sessionName: title, repoRoot: root, projectRoot, createdAt: saved.createdAt ?? Date.now() }
}
