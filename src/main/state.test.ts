import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeStateFile } from './runtime'

const mock = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir } }))
const file = () => join(mock.dir, runtimeStateFile('state'))

beforeEach(() => {
  vi.resetModules()
  mock.dir = mkdtempSync(join(tmpdir(), 'vide-state-'))
})
afterEach(() => rmSync(mock.dir, { recursive: true, force: true }))

it.each([
  '{"version":2,"projects":[{"name":"test","rootPath":"/test","id":"p"}],"workspaces":[],"agents":[]}',
  '{',
  '{}',
  '{"version":2,"projects":[],"workspaces":[],"agents":[{"id":"a"}]}'
])('refuses to load or replace invalid state %s', async (raw) => {
  writeFileSync(file(), raw)
  const { loadState, updateTitles } = await import('./state')
  expect(loadState).toThrow('Invalid')
  expect(() => updateTitles(new Map())).toThrow('Invalid')
  expect(readFileSync(file(), 'utf8')).toBe(raw)
})

it('merges titles into current state and rejects stale links and dangling agents', async () => {
  const { canReapSessions, loadState, updateState, updateTitles, saveWorkspaceReferences } = await import('./state')
  expect(loadState().projects).toEqual([])
  expect(canReapSessions()).toBe(false)
  const project = { id: 'p', name: 'Test', rootPath: mock.dir, createdAt: 0 }
  const workspace = { id: 'w', projectId: 'p', path: mock.dir, kind: 'main' as const, name: 'Main', createdAt: 0 }
  const issue = { provider: 'tasks', id: 'APP-3', title: 'Sidebar', url: 'https://example.test/APP-3' }
  const agent = { id: 'a', workspaceId: 'w', kindId: 'codex', cwd: mock.dir }
  updateState((s) => ({ ...s, projects: [project], workspaces: [workspace], agents: [agent] }))
  expect(() => updateState((s) => ({ ...s, projects: [project, project] }))).toThrow('Inconsistent')
  expect(() => updateState((s) => ({ ...s, projects: [{ ...project, createdAt: NaN }] }))).toThrow('Inconsistent')
  const other = { ...agent, id: 'b' }
  updateState((s) => ({ ...s, agents: [...s.agents, other] }))
  saveWorkspaceReferences(workspace, [issue])
  updateTitles(
    new Map([
      ['a', 'Building'],
      ['removed', 'old']
    ])
  )
  expect(() => saveWorkspaceReferences(workspace, [])).toThrow('Workspace changed')
  expect(() => updateState((s) => ({ ...s, workspaces: [] }))).toThrow('Inconsistent')
  expect(loadState()).toMatchObject({
    agents: [{ ...agent, title: 'Building' }, other],
    workspaces: [{ references: [issue] }]
  })
  vi.resetModules()
  const restarted = await import('./state')
  expect(restarted.loadState()).toEqual(loadState())
  expect(restarted.canReapSessions()).toBe(true)
})
