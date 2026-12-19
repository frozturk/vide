import { randomUUID } from 'crypto'
import type { Agent, AttachRequest, SpawnRequest, Workspace } from '../../shared/types'
import { acceptsPrompt } from '../agentCommands'
import { broadcast, DESKTOP } from '../clients'
import { getConfig } from '../config'
import { defaultShell } from '../platform'
import { attachPty, canResume, killPty, markInterrupted, spawnPty } from '../pty'
import { loadState, updateState } from '../state'
import { requireWorkspaceCheckout, withWorkspace } from './workspaceAccess'

function projectRootFor(workspaceId: string, cwd: string) {
  const { projects, workspaces } = loadState()
  const projectId = workspaces.find((w) => w.id === workspaceId)?.projectId
  return projects.find((p) => p.id === projectId)?.rootPath ?? cwd
}

export function requireProvider(kindId: string) {
  const kind = getConfig().agentKinds.find((k) => k.id === kindId)
  if (!kind) throw new Error('Unknown agent kind: ' + kindId)
  return kind
}

// Callers reserve this checkout for the duration of launch and registration.
export async function launchTerminal(
  workspace: Workspace,
  kindId: string,
  clientId: string,
  prompt?: string
): Promise<Agent> {
  const kind = requireProvider(kindId)
  if (prompt && !acceptsPrompt(kind)) throw new Error('Unsupported worker command')
  const cwd = workspace.path
  const projectRoot = await requireWorkspaceCheckout(workspace, loadState().projects)
  const id = randomUUID()
  const title = kind.name || kindId
  const shell = getConfig().shell ?? defaultShell()
  const command = kind.command.trim()
  if (prompt) await spawnPty(clientId, id, shell, command, cwd, kindId, prompt)
  else await spawnPty(clientId, id, shell, command, cwd, kindId)
  const createdAt = Date.now()
  const saved = { id, cwd, kindId, createdAt, workspaceId: workspace.id }
  try {
    updateState((state) => ({ ...state, agents: [...state.agents, saved] }))
  } catch (error) {
    await killPty(saved)
    throw error
  }
  return { ...saved, title, projectRoot }
}

export function spawnTerminal(req: SpawnRequest, clientId: string) {
  const workspace = loadState().workspaces.find((w) => w.id === req.workspaceId)
  if (!workspace) throw new Error('Workspace not found')
  return withWorkspace(workspace.path, () => launchTerminal(workspace, req.kindId, clientId))
}

function forgetAgent(id: string) {
  updateState((state) =>
    state.agents.some((a) => a.id === id) ? { ...state, agents: state.agents.filter((a) => a.id !== id) } : state
  )
}

export function forgetExitedMain(id: string): boolean {
  const { agents, workspaces } = loadState()
  const agent = agents.find((a) => a.id === id)
  if (!agent || !workspaces.some((w) => w.id === agent.workspaceId && w.kind === 'main')) return false
  try {
    forgetAgent(id)
    broadcast('state:changed', null)
    return true
  } catch (error) {
    console.error('[vide/terminal] Could not save terminal exit', error)
    return false
  }
}

export async function closeTerminal(id: string) {
  const saved = loadState().agents.find((a) => a.id === id)
  if (!saved) return
  await killPty(saved)
  forgetAgent(id)
}

export async function attachTerminal(req: AttachRequest, clientId: string): Promise<Agent | null> {
  const saved = loadState().agents.find((a) => a.id === req.id)
  if (!saved) return null
  const { id, kindId, cwd } = saved
  const kind = getConfig().agentKinds.find((k) => k.id === kindId)
  // A live session can still be attached and closed after its provider is removed.
  const title = kind?.name || kindId
  const projectRoot = projectRootFor(saved.workspaceId, cwd)
  const attached = await attachPty(clientId, id, kindId).catch((error) => {
    if (!kind || !canResume(id, kind)) throw error
    console.error('[vide/resume] Could not attach', title, error)
    return false
  })
  if (!loadState().agents.some((a) => a.id === id)) return null
  if (!attached && (!kind || !canResume(id, kind))) {
    // A remote view may be reopening an exited tab with retained scrollback.
    // Only the host reconciles missing sessions when restoring its inventory.
    if (clientId !== DESKTOP) return null
    forgetAgent(id)
    broadcast('state:changed', null, clientId)
    return null
  }
  if (!attached && clientId === DESKTOP) markInterrupted(id)
  return {
    ...saved,
    resumeFailed: !attached,
    title,
    projectRoot,
    createdAt: saved.createdAt ?? Date.now()
  }
}
