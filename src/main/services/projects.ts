import { randomUUID } from 'crypto'
import { stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, resolve } from 'path'
import type { ProjectAddRequest, Workspace } from '../../shared/types'
import { removeBrowserWorkspace } from '../browser'
import { projectRootOf } from '../git'
import { loadState, updateState } from '../state'
import { checkoutMissing, creatingWorkspace, inUse, samePath } from './workspaceAccess'

export async function addProject(req: ProjectAddRequest) {
  const path = resolve(req.path.replace(/^~(?=$|\/)/, homedir()))
  if (!(await stat(path)).isDirectory()) throw new Error('Choose a project folder')
  const rootPath = await projectRootOf(path)
  const state = loadState()
  const existing = state.projects.find((p) => samePath(p.rootPath, rootPath))
  if (existing) {
    const workspace = state.workspaces.find((w) => w.projectId === existing.id && w.kind === 'main')
    if (!workspace) throw new Error('Project is missing its Main workspace')
    return { project: existing, workspace }
  }
  if (state.workspaces.some((w) => samePath(w.path, rootPath))) throw new Error('Checkout is already managed')
  const now = Date.now()
  const project = {
    id: randomUUID(),
    name: basename(rootPath) || rootPath,
    rootPath,
    createdAt: now
  }
  const workspace: Workspace = {
    id: randomUUID(),
    projectId: project.id,
    name: 'Main',
    kind: 'main',
    path: rootPath,
    createdAt: now
  }
  updateState((s) => ({ ...s, projects: [...s.projects, project], workspaces: [...s.workspaces, workspace] }))
  return { project, workspace }
}

export function removeProject(projectId: string, busy: (id: string) => boolean, removeChat: (id: string) => void) {
  if (creatingWorkspace(projectId)) throw new Error('Wait for workspace creation to finish')
  const { projects, workspaces, agents } = loadState()
  if (!projects.some((p) => p.id === projectId)) return
  const owned = workspaces.filter((w) => w.projectId === projectId)
  if (owned.some((w) => w.kind === 'worktree' && !checkoutMissing(w.path)))
    throw new Error('Delete isolated workspaces first')
  if (owned.some((w) => busy(w.id))) throw new Error('Stop the chat worker before removing its project')
  if (owned.some((w) => inUse(w.path) || agents.some((a) => a.workspaceId === w.id)))
    throw new Error('Close project terminals first')
  updateState((s) => {
    const lastHandoffs = { ...s.lastHandoffs }
    delete lastHandoffs[projectId]
    return {
      ...s,
      lastHandoffs,
      projects: s.projects.filter((p) => p.id !== projectId),
      workspaces: s.workspaces.filter((w) => w.projectId !== projectId)
    }
  })
  removeChat(projectId)
  for (const workspace of owned) removeBrowserWorkspace(workspace.id)
}
