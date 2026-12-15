import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import type { SessionAgent } from '../shared/types'
import { loadState, mergeAgents, migrateLegacySessions, saveState, saveWorkspaceReferences } from './state'
import { runtimeStateFile } from './runtime'

const mock = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir } }))

it('persists approved links across unrelated changes and rejects outdated workspace approvals', async () => {
  mock.dir = mkdtempSync(join(tmpdir(), 'vide-links-'))
  try {
    const workspace = { id: 'w', projectId: 'p', path: mock.dir, kind: 'main' as const, name: 'Main', createdAt: 0 }
    const issue = { provider: 'tasks', id: 'APP-3', title: 'Sidebar', url: 'https://example.test/APP-3' }
    saveState({ version: 2, projects: [], agents: [], workspaces: [workspace] })
    const original = (await loadState()).workspaces[0]
    const agent = { id: 'a', workspaceId: 'w', kindId: 'codex', cwd: mock.dir }
    saveState({ ...await loadState(), agents: [agent] })
    saveWorkspaceReferences(original, [issue])
    expect(() => saveWorkspaceReferences(original, [])).toThrow('Workspace changed')
    const saved = JSON.parse(readFileSync(join(mock.dir, runtimeStateFile('state')), 'utf8'))
    expect(saved).toMatchObject({ agents: [agent], workspaces: [{ references: [issue] }] })
    saveState({ ...await loadState(), workspaces: [] })
    expect(() => saveWorkspaceReferences(original, [issue])).toThrow('Workspace changed')
    expect((await loadState()).workspaces).toEqual([])
  } finally {
    rmSync(mock.dir, { recursive: true, force: true })
  }
})

describe('legacy state migration', () => {
  it('groups repositories, creates Main, and shares a worktree workspace', async () => {
    const sessions: SessionAgent[] = [
      { id: 'main-a', kindId: 'shell', cwd: '/repos/app', createdAt: 1 },
      { id: 'wt-a', kindId: 'codex', cwd: '/repos/app/.vide/worktrees/auth', worktreePath: '/repos/app/.vide/worktrees/auth', worktreeBranch: 'vide/auth', createdAt: 2 },
      { id: 'wt-b', kindId: 'claude', cwd: '/repos/app/.vide/worktrees/auth', worktreePath: '/repos/app/.vide/worktrees/auth', worktreeBranch: 'vide/auth', createdAt: 3 },
      { id: 'other', kindId: 'shell', cwd: '/repos/other', createdAt: 4 }
    ]
    const state = await migrateLegacySessions(sessions, async (cwd) => cwd.includes('/app') ? '/repos/app' : '/repos/other')
    expect(state.version).toBe(2)
    expect(state.projects).toHaveLength(2)
    expect(state.workspaces.filter((w) => w.kind === 'main')).toHaveLength(2)
    expect(state.workspaces.filter((w) => w.kind === 'worktree')).toHaveLength(1)
    expect(state.agents.find((a) => a.id === 'wt-a')?.workspaceId).toBe(state.agents.find((a) => a.id === 'wt-b')?.workspaceId)
    expect(state.agents.find((a) => a.id === 'main-a')?.id).toBe('main-a')
  })

  it('returns an empty v2 state for an empty legacy session', async () => {
    expect(await migrateLegacySessions([])).toEqual({ version: 2, projects: [], workspaces: [], agents: [] })
  })
})

describe('agent metadata updates', () => {
  it('merges titles without adding or removing agents', () => {
    const current: SessionAgent[] = [
      { id: 'a', kindId: 'shell', cwd: '/a', title: 'old' },
      { id: 'b', kindId: 'shell', cwd: '/b' }
    ]
    const merged = mergeAgents(current, [{ id: 'a', kindId: 'shell', cwd: '/a', title: 'new' }, { id: 'stale', kindId: 'shell', cwd: '/x' }])
    expect(merged).toEqual([{ id: 'a', kindId: 'shell', cwd: '/a', title: 'new' }, { id: 'b', kindId: 'shell', cwd: '/b' }])
  })
})
