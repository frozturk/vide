import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { PersistedState, TaskReference, Workspace } from '../shared/types'
import { runtimeStateFile } from './runtime'

let current: PersistedState | undefined
let loadedFromDisk = false

export function canReapSessions(): boolean {
  return loadedFromDisk
}

function statePath(): string {
  return join(app.getPath('userData'), runtimeStateFile('state'))
}

function validState(value: unknown): value is PersistedState {
  if (!value || typeof value !== 'object') return false
  const s = value as PersistedState
  if (s.version !== 2 || !Array.isArray(s.projects) || !Array.isArray(s.workspaces) || !Array.isArray(s.agents))
    return false
  const id = (v: unknown) => typeof v === 'string' && v.length > 0
  const projects = new Set(s.projects.map((p) => p?.id))
  const workspaces = new Set(s.workspaces.map((w) => w?.id))
  return (
    projects.size === s.projects.length &&
    workspaces.size === s.workspaces.length &&
    new Set(s.agents.map((a) => a?.id)).size === s.agents.length &&
    s.projects.every((p) => id(p?.id) && id(p.rootPath) && id(p.name)) &&
    s.workspaces.every(
      (w) =>
        id(w?.id) &&
        projects.has(w.projectId) &&
        id(w.path) &&
        id(w.name) &&
        (w.kind === 'main' || w.kind === 'worktree')
    ) &&
    s.agents.every((a) => id(a?.id) && id(a.kindId) && id(a.cwd) && !!a.workspaceId && workspaces.has(a.workspaceId))
  )
}

// Startup uses these IDs to decide which litemux sessions to keep. Only a
// missing file is a first launch. Never replace invalid or unreadable data.
export function loadState(): PersistedState {
  if (current) return current
  const path = statePath()
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    current = { version: 2, projects: [], workspaces: [], agents: [] }
    return current
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Invalid JSON in ' + path)
  }
  if (!validState(parsed)) throw new Error('Invalid or unsupported workspace state in ' + path)
  loadedFromDisk = true
  current = parsed
  return current
}

// Read, transform and atomically replace in one synchronous main-process turn.
// Finish asynchronous work before entering this transaction.
export function updateState(change: (latest: PersistedState) => PersistedState): void {
  const previous = loadState()
  const next = change(previous)
  if (next === previous) return
  if (!validState(next)) throw new Error('Inconsistent workspace state')
  const path = statePath()
  writeFileSync(path + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
  current = next
}

export function saveWorkspaceReferences(expected: Workspace, references: TaskReference[]): void {
  updateState((state) => {
    if (!state.workspaces.includes(expected)) throw new Error('Workspace changed. Check its current links first.')
    return { ...state, workspaces: state.workspaces.map((w) => (w === expected ? { ...w, references } : w)) }
  })
}

export function updateTitles(titles: ReadonlyMap<string, string>): void {
  updateState((state) => {
    let changed = false
    const agents = state.agents.map((agent) => {
      const title = titles.get(agent.id)
      if (!title || title === agent.title) return agent
      changed = true
      return { ...agent, title }
    })
    return changed ? { ...state, agents } : state
  })
}
