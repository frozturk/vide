import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../shared/types'
import { configFor, readTerminal, wireIpc } from './ipc'
import { attachPty, canResume, spawnPty } from './pty'
import { DESKTOP, registerClient, unregisterClient } from './clients'
import { cancelScripts } from './lifecycle'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  state: { version: 2, projects: [], workspaces: [], agents: [] } as PersistedState
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler),
    on: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler)
  },
  clipboard: {}, dialog: {}, shell: {}
}))
vi.mock('./state', () => ({
  loadState: async () => mocks.state,
  saveState: (state: PersistedState) => { mocks.state = state },
  updateAgents: vi.fn()
}))
vi.mock('./config', () => ({
  getConfig: () => ({ agentKinds: [{ id: 'shell', command: '' }, { id: 'claude', command: 'claude {prompt}' }], shell: '/bin/sh' }),
  configPath: vi.fn(), reloadConfig: vi.fn(), saveConfig: vi.fn()
}))
vi.mock('./pty', () => ({
  spawnPty: vi.fn(), sessionName: () => 'test-session', attachPty: vi.fn(), canResume: vi.fn(),
  killPty: vi.fn(), resizePty: vi.fn(), writePty: vi.fn()
}))

let root: string
const invoke = (name: string, request: unknown) => mocks.handlers.get(name)!({ sender: undefined }, request)

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vide-project-test-')))
  mocks.state = { version: 2, projects: [], workspaces: [], agents: [] }
  vi.clearAllMocks()
  wireIpc({} as BrowserWindow)
})
afterEach(() => {
  cancelScripts()
  unregisterClient(DESKTOP)
  rmSync(root, { recursive: true, force: true })
})

it('reads terminal snapshots only from the host renderer and cancels outstanding requests', async () => {
  const agent = { id: 'tab', cwd: root, kindId: 'claude' }
  const remote = vi.fn()
  registerClient('other', remote)
  const renderer = vi.fn()
  registerClient(DESKTOP, renderer)
  try {
    const controller = new AbortController()
    const pending = readTerminal(agent, controller.signal)
    expect(renderer).toHaveBeenCalledWith('chat:readTerminal', { id: expect.any(String), agentId: agent.id })
    const { id } = renderer.mock.calls[0][1]
    const reply = mocks.handlers.get('chat:terminalResult')!
    reply({ sender: 'other' }, { id, snapshot: { lines: ['unrelated'] } })
    const snapshot = { lines: ['ready'], clipped: false }
    reply({ sender: undefined }, { id, snapshot })
    await expect(pending).resolves.toEqual(snapshot)
    expect(remote).not.toHaveBeenCalled()
    const next = readTerminal(agent, controller.signal)
    controller.abort()
    await expect(next).rejects.toThrow('Stopped')
  } finally { unregisterClient('other') }
})

describe('conversation recovery', () => {
  it('keeps a failed resume for the next launch without relaunching on every attach', async () => {
    const saved = { id: 'a', cwd: root, kindId: 'claude', workspaceId: 'w', createdAt: 123 }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    vi.mocked(canResume).mockReturnValueOnce(true)
    expect(await invoke('agent:attach', saved)).toMatchObject({ ...saved, resumeFailed: true })
    expect(mocks.state.agents).toEqual([saved])
    expect(spawnPty).not.toHaveBeenCalled()
    await invoke('agent:kill', { agentId: saved.id })
    expect(mocks.state.agents).toEqual([])
  })

  it('still removes a missing shell without a conversation', async () => {
    const saved = { id: 'a', cwd: root, kindId: 'shell' }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    vi.mocked(canResume).mockReturnValueOnce(false)
    expect(await invoke('agent:attach', saved)).toBeNull()
    expect(mocks.state.agents).toEqual([])
  })
})

describe('folder projects', () => {
  it.runIf(process.platform !== 'win32')('waits for setup before launch and preserves the workspace when teardown fails', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
    git('init', '-b', 'main')
    git('config', 'user.email', 'vide@example.test')
    git('config', 'user.name', 'Vide Test')
    git('commit', '--allow-empty', '-m', 'base')
    const { project } = await invoke('project:add', { path: root })
    mkdirSync(join(root, '.vide'))
    const config = join(root, '.vide/config.json')
    writeFileSync(config, JSON.stringify({ scripts: {
      setup: 'if [ ! -e ready ]; then echo prepared > ready; exit 1; fi',
      teardown: 'echo teardown-error >&2; exit 2'
    } }))
    const answers: (string | false)[] = [false, 'run', 'retry', 'run', false, 'run']
    const prompts: string[] = []
    registerClient(DESKTOP, (channel, event: any) => {
      if (channel !== 'script:prompt' || !event.card || event.card.script === 'running') return
      prompts.push(event.card.text)
      void invoke('script:decide', { id: event.id, value: answers.shift() })
    })
    const create = () => invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'test' })
    await expect(create()).rejects.toThrow('declined')
    expect(existsSync(join(root, '.vide/worktrees/test'))).toBe(false)
    let prepared = ''
    vi.mocked(spawnPty).mockImplementationOnce(async (_client, _id, _shell, _cmd, cwd) => {
      prepared = readFileSync(join(cwd, 'ready'), 'utf8').trim()
    })
    const { workspace } = await create()
    expect(prepared).toBe('prepared')
    expect(workspace.name).toBe('test')
    expect(spawnPty).toHaveBeenCalledTimes(1)
    const remove = () => invoke('workspace:delete', { workspaceId: workspace.id, force: true, deleteBranch: false })
    await expect(remove()).rejects.toThrow('teardown failed')
    expect(prompts.at(-1)).toContain('teardown-error')
    expect(existsSync(workspace.path)).toBe(true)
    expect(mocks.state.agents).toHaveLength(1)
    writeFileSync(config, JSON.stringify({ scripts: { teardown: 'echo done > "$VIDE_ROOT_PATH/removed"' } }))
    await remove()
    expect(existsSync(join(root, 'removed'))).toBe(true)
    expect(existsSync(workspace.path)).toBe(false)
    expect(answers).toHaveLength(0)
  })

  it.each([
    ['workspace:create', 'feature/base'], ['agent:spawn', 'feature/base'],
    ['workspace:create', 'refs/remotes/origin/base'], ['agent:spawn', 'refs/remotes/origin/base']
  ])('%s creates from %s and preserves the current checkout', async (channel, baseBranch) => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 'vide@example.test')
    git('config', 'user.name', 'Vide Test')
    git('commit', '--allow-empty', '-m', 'initial')
    const mainSha = git('rev-parse', 'HEAD')
    git('checkout', '-b', 'feature/base')
    git('commit', '--allow-empty', '-m', 'base branch commit')
    const baseSha = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/base', baseSha)
    git('checkout', 'main')
    git('tag', 'feature/base') // A same-named tag must not override the chosen branch.
    const { project } = await invoke('project:add', { path: root })
    const references = [{ provider: 'tasks', id: 'APP-8', title: 'Track work', url: 'https://example.test/APP-8' }]
    const result = await invoke(channel, {
      projectId: project.id, cwd: root, name: 'feature', worktreeName: 'feature',
      kindId: 'shell', baseBranch, ...(channel === 'workspace:create' ? { references } : {})
    })
    const workspace = channel === 'workspace:create' ? result.workspace : result
    if (channel === 'workspace:create') expect(mocks.state.workspaces.find((w) => w.id === workspace.id)?.references).toEqual(references)
    expect(workspace.baseSha).toBe(baseSha)
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace.path ?? workspace.cwd, encoding: 'utf8' }).trim()).toBe(baseSha)
    expect(git('branch', '--show-current')).toBe('main')
    expect(git('rev-parse', 'HEAD')).toBe(mainSha)
  })

  it('opens a non-Git folder, reuses Main, and launches a terminal', async () => {
    const added = await invoke('project:add', { path: root })
    expect(added.workspace).toMatchObject({ kind: 'main', path: root })
    expect(await invoke('project:add', { path: join(root, '.') })).toEqual(added)
    const agent = await invoke('agent:spawn', { kindId: 'shell', cwd: root, workspaceId: added.workspace.id })
    expect(agent).toMatchObject({ cwd: root, repoRoot: null, projectRoot: root, workspaceId: added.workspace.id })
    expect(spawnPty).toHaveBeenCalledWith('desktop', agent.id, '/bin/sh', '', root, 'shell')
    expect(mocks.state.projects).toHaveLength(1)
    expect(mocks.state.agents).toHaveLength(1)
  })

  it('rejects worktree operations for a non-Git folder without adding workspaces', async () => {
    const { project } = await invoke('project:add', { path: root })
    expect(await invoke('git:repoRoot', { cwd: root })).toBeNull()
    await expect(invoke('workspace:create', { projectId: project.id, name: 'feature', kindId: 'shell' })).rejects.toThrow('Worktrees require a Git repository')
    await expect(invoke('workspace:adopt', { projectId: project.id, path: root, kindId: 'shell' })).rejects.toThrow('Worktrees require a Git repository')
    await expect(invoke('agent:spawn', { cwd: root, kindId: 'shell', worktreeName: 'feature' })).rejects.toThrow('Worktrees require a Git repository')
    expect(mocks.state.workspaces).toHaveLength(1)
    expect(spawnPty).not.toHaveBeenCalled()
  })

  it('recognizes a repository even before its first commit', async () => {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
    expect(await invoke('git:repoRoot', { cwd: root })).toBe(root)
    expect((await invoke('project:add', { path: root })).project.rootPath).toBe(root)
  })

  it('does not register a file or missing folder as a project', async () => {
    const file = join(root, 'file.txt')
    writeFileSync(file, 'test')
    await expect(invoke('project:add', { path: file })).rejects.toThrow('Choose a project folder')
    await expect(invoke('project:add', { path: join(root, 'missing') })).rejects.toThrow()
    expect(mocks.state.projects).toHaveLength(0)
  })
})

describe('config for clients', () => {
  it('keeps legacy relay tokens out of all renderers', () => {
    const config = { agentKinds: [], worktreeBase: '.vide', relayUrl: 'https://relay.example', relayToken: 'secret' }
    expect(configFor(config, 'desktop')).not.toHaveProperty('relayToken')
    expect(configFor(config, 'web-1')).not.toHaveProperty('relayToken')
    expect(JSON.stringify(configFor(config, 'web-1'))).not.toContain('secret')
    expect(configFor(config, 'web-1').relayUrl).toBeUndefined()
  })
})
