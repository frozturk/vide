import { randomUUID } from 'crypto'
import { basename } from 'path'
import type {
  Agent,
  Workspace,
  WorkspaceAdoptRequest,
  WorkspaceCreateRequest,
  WorkspaceDeleteRequest
} from '../../shared/types'
import { hasBrowserTabs, removeBrowserWorkspace } from '../browser'
import { broadcast } from '../clients'
import { getConfig } from '../config'
import {
  createWorktree,
  hasLocalFiles,
  orphanWorktrees,
  projectRootOf,
  removeWorktree,
  repoRoot,
  requireUnlockedWorktree
} from '../git'
import { confirmDiscard, prepareScript, type ScriptChat } from '../lifecycle'
import { defaultShell } from '../platform'
import { killPty } from '../pty'
import { loadState, updateState } from '../state'
import { parseReferences } from '../taskReferences'
import { launchTerminal, requireProvider } from './terminals'
import {
  checkoutMissing,
  duringCreation,
  inUse,
  requireWorkspaceCheckout,
  samePath,
  withWorkspace
} from './workspaceAccess'

type Ownership = (id: string, projectId: string) => boolean
type Busy = (id: string) => boolean
const shell = () => getConfig().shell || defaultShell()

function projectFor(id: string) {
  const project = loadState().projects.find((p) => p.id === id)
  if (!project) throw new Error('Project not found')
  return project
}

function registeredAt(path: string) {
  const matches = loadState().workspaces.filter((w) => samePath(w.path, path))
  if (matches.length > 1) throw new Error('Multiple workspaces refer to this checkout')
  return matches[0]
}

function register(workspace: Workspace) {
  if (registeredAt(workspace.path)) throw new Error('Checkout is already managed')
  projectFor(workspace.projectId)
  updateState((s) => ({ ...s, workspaces: [...s.workspaces, workspace] }))
}

async function launch(workspace: Workspace, kind: string, client: string, prompt?: string) {
  try {
    return { workspace, agent: await launchTerminal(workspace, kind, client, prompt) }
  } catch (error) {
    return { workspace, launchError: error instanceof Error ? error.message : String(error) }
  }
}

interface WorkspaceResult {
  workspace: Workspace
  agent?: Agent
  launchError?: string
}

type Launch = { mode: 'terminal'; prompt?: string } | { mode: 'prepare' }

export function createWorkspace(
  req: WorkspaceCreateRequest,
  client: string,
  launch: Launch = { mode: 'terminal' },
  chat?: ScriptChat
): Promise<WorkspaceResult> {
  return duringCreation(req.projectId, () => prepareWorkspace(req, client, launch, chat))
}

async function prepareWorkspace(req: WorkspaceCreateRequest, client: string, target: Launch, chat?: ScriptChat) {
  requireProvider(req.kindId)
  const references = parseReferences(req.references)
  const project = projectFor(req.projectId)
  if (!(await repoRoot(project.rootPath))) throw new Error('Worktrees require a Git repository')
  const setup = await prepareScript('setup', project.rootPath, req.name, shell(), client, chat)
  const wt = await createWorktree(
    project.rootPath,
    'workspace',
    req.name,
    req.baseBranch,
    (path) => inUse(path) || !!registeredAt(path)
  )
  return withWorkspace(wt.path, async () => {
    const workspace: Workspace = {
      id: randomUUID(),
      projectId: project.id,
      kind: 'worktree',
      ...wt,
      createdAt: Date.now(),
      ...(references.length ? { references } : {})
    }
    let setupError: string | undefined
    try {
      await setup(wt.path)
      if (target.mode === 'prepare') await requireWorkspaceCheckout(workspace, [project])
    } catch (error) {
      setupError = error instanceof Error ? error.message : 'Setup stopped. Workspace kept.'
    }
    if (setupError || chat?.signal.aborted) workspace.setupFailed = true
    register(workspace)
    if (setupError || chat?.signal.aborted)
      return { workspace, launchError: setupError || 'Setup cancelled. Workspace kept.' }
    if (target.mode === 'prepare') return { workspace }
    return launch(workspace, req.kindId, client, target.prompt)
  })
}

function active(workspace: Workspace, mayHaveWorker: Ownership) {
  return (
    workspace.kind === 'main' ||
    workspace.setupFailed ||
    hasBrowserTabs(workspace.id) ||
    mayHaveWorker(workspace.id, workspace.projectId) ||
    loadState().agents.some((a) => a.workspaceId === workspace.id)
  )
}

export async function listOrphans(cwd: string, mayHaveWorker: Ownership) {
  const paths = loadState()
    .workspaces.filter((w) => active(w, mayHaveWorker))
    .map((w) => w.path)
  return (await orphanWorktrees(cwd, paths)).filter((w) => !inUse(w.path))
}

// The dialog is a snapshot. Check Git and the current owners again after
// every approval, while holding the same reservation used by adoption.
async function checkOrphan(cwd: string, path: string, mayHaveWorker: Ownership) {
  const candidate = (await orphanWorktrees(cwd, [])).find((w) => samePath(w.path, path))
  const existing = registeredAt(path)
  if (!candidate || (existing && active(existing, mayHaveWorker)))
    throw new Error('Worktree is already managed or is not a Vide worktree')
  return { candidate, existing }
}

export function adoptWorkspace(req: WorkspaceAdoptRequest, client: string, mayHaveWorker: Ownership) {
  return withWorkspace(req.path, async () => {
    requireProvider(req.kindId)
    const project = projectFor(req.projectId)
    if (!(await repoRoot(project.rootPath))) throw new Error('Worktrees require a Git repository')
    const { candidate, existing } = await checkOrphan(project.rootPath, req.path, mayHaveWorker)
    const workspace: Workspace = existing ?? {
      ...candidate,
      id: randomUUID(),
      projectId: project.id,
      name: basename(candidate.path),
      kind: 'worktree',
      createdAt: Date.now()
    }
    if (!existing) register(workspace)
    return launch(workspace, req.kindId, client)
  })
}

async function teardown(path: string, client: string) {
  const root = await projectRootOf(path)
  if (samePath(root, path)) throw new Error('Expected an isolated worktree')
  const run = await prepareScript('teardown', root, basename(path), shell(), client)
  await run(path)
}

function forget(workspace: Workspace) {
  updateState((s) => ({
    ...s,
    workspaces: s.workspaces.filter((w) => w.id !== workspace.id),
    agents: s.agents.filter((a) => a.workspaceId !== workspace.id)
  }))
  removeBrowserWorkspace(workspace.id)
}

export function deleteOrphan(path: string, client: string, busy: Busy, mayHaveWorker: Ownership) {
  return withWorkspace(path, async () => {
    const root = await projectRootOf(path)
    const before = await checkOrphan(root, path, mayHaveWorker)
    const unchanged = async () => {
      const { existing, candidate } = await checkOrphan(root, path, mayHaveWorker)
      if (before.existing !== existing || before.candidate.branch !== candidate.branch)
        throw new Error('Workspace changed during deletion')
      if (existing && busy(existing.id)) throw new Error('Stop the chat worker first')
    }
    const { candidate, existing } = before
    if (existing && busy(existing.id)) throw new Error('Stop the chat worker first')
    const dirty = await hasLocalFiles(candidate.path)
    if (dirty) {
      await confirmDiscard(client, candidate.path)
      await unchanged()
    }
    await teardown(candidate.path, client)
    const after = await hasLocalFiles(candidate.path)
    if (!dirty && after) await confirmDiscard(client, candidate.path)
    await unchanged()
    await removeWorktree({ path: candidate.path, force: after, deleteBranch: false })
    if (existing) forget(existing)
  })
}

export async function deleteWorkspace(req: WorkspaceDeleteRequest, client: string, busy: Busy) {
  const workspace = loadState().workspaces.find((w) => w.id === req.workspaceId)
  if (!workspace) throw new Error('Workspace not found')
  if (workspace.kind === 'main') throw new Error('The Main workspace cannot be deleted')
  return withWorkspace(workspace.path, async () => {
    if (busy(workspace.id)) throw new Error('Stop the chat worker before deleting its workspace')
    if (registeredAt(workspace.path) !== workspace) throw new Error('Workspace no longer exists')
    const missing = checkoutMissing(workspace.path)
    if (!missing) {
      await requireUnlockedWorktree(workspace.path)
      await teardown(workspace.path, client)
    }
    if (!loadState().workspaces.includes(workspace)) throw new Error('Workspace changed during teardown')
    const stopped = new Set<string>()
    try {
      for (const agent of loadState().agents) {
        if (agent.workspaceId !== workspace.id) continue
        await killPty(agent)
        stopped.add(agent.id)
      }
      const result = missing
        ? { branchKept: !!workspace.branch }
        : await removeWorktree({
            path: workspace.path,
            branch: workspace.branch,
            cleanupBase: req.branchAction === 'auto' ? workspace.baseSha : undefined,
            force: true,
            deleteBranch: req.branchAction === 'delete'
          })
      forget(workspace)
      return result
    } catch (error) {
      // Failed IPC calls have no success notification. Even the caller needs
      // the new inventory if some terminals have already stopped.
      if (stopped.size) {
        updateState((s) => ({ ...s, agents: s.agents.filter((a) => !stopped.has(a.id)) }))
        broadcast('state:changed', null)
      }
      throw error
    }
  })
}
