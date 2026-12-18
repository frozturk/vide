import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { PersistedState, TaskReference, Workspace } from '../shared/types'
import { persistedState as stateSchema } from '../shared/contracts'
import { runtimeStateFile } from './runtime'

let current: PersistedState | undefined
let loadedFromDisk = false

export function canReapSessions(): boolean {
  return loadedFromDisk
}

function statePath(): string {
  return join(app.getPath('userData'), runtimeStateFile('state'))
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
  const result = stateSchema.safeParse(parsed)
  if (!result.success) throw new Error('Invalid or unsupported workspace state in ' + path)
  loadedFromDisk = true
  current = result.data
  return current
}

// Read, transform and atomically replace in one synchronous main-process turn.
// Finish asynchronous work before entering this transaction.
export function updateState(change: (latest: PersistedState) => PersistedState): void {
  const previous = loadState()
  const next = change(previous)
  if (next === previous) return
  // Keep unchanged references for operations that check workspace identity.
  if (!stateSchema.safeParse(next).success) throw new Error('Inconsistent workspace state')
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
