import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../shared/types'
import { remoteDiff } from './ipc/git'
import { configFor } from './ipc/desktop'
import { chat, readTerminal } from './chatRuntime'
import { removeProject } from './services/projects'
import { createWorkspace } from './services/workspaces'
import { wireIpc } from './ipc'
import { attachTerminal } from './services/terminals'
import { attachPty, canResume, killPty, spawnPty } from './pty'
import { DESKTOP, registerClient, unregisterClient } from './clients'
import { cancelScripts } from './lifecycle'
import * as browser from './browser'
import * as config from './config'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  state: { version: 2, projects: [], workspaces: [], agents: [] } as PersistedState
}))
vi.mock('electron', () => ({
  app: { getPath: () => root },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler),
    on: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler)
  },
  clipboard: {},
  dialog: {},
  shell: {}
}))
vi.mock('./state', () => ({
  loadState: () => mocks.state,
  updateState: (change: (state: PersistedState) => PersistedState) => {
    mocks.state = change(mocks.state)
  }
}))
vi.mock('./config', () => ({
  getConfig: () => ({
    agentKinds: [
      { id: 'shell', command: '' },
      { id: 'claude', command: 'claude' }
    ],
    shell: '/bin/sh'
  }),
  configPath: vi.fn(),
  reloadConfig: vi.fn(),
  saveConfig: vi.fn()
}))
vi.mock('./pty', () => ({
  terminalReadTarget: vi.fn(),
  describeWorker: vi.fn(),
  sendWorkerMessage: vi.fn(),
  spawnPty: vi.fn(),
  sessionName: () => 'test-session',
  attachPty: vi.fn(),
  canResume: vi.fn(),
  killPty: vi.fn(),
  markInterrupted: vi.fn(),
  resizePty: vi.fn(),
  writePty: vi.fn()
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

it('keeps handoff commit IDs private to host storage', async () => {
  mocks.state.lastHandoffs = { all: '55f3a5ff-39e3-4f4a-b9c0-498178d24487' }
  const inventory = await invoke('state:load', undefined)
  expect(inventory).not.toHaveProperty('lastHandoffs')
  expect(inventory).toMatchObject({ agents: [], workerTabs: [] })
})

it('merges sequential launches from two clients on the host', async () => {
  const api = wireIpc({} as BrowserWindow)
  const listener = vi.fn()
  registerClient(DESKTOP, listener)
  for (const client of [DESKTOP, 'phone', DESKTOP]) {
    const path = join(root, client)
    mkdirSync(path, { recursive: true })
    const { workspace } = await invoke('project:add', { path })
    await api.invoke('terminal:spawn', { workspaceId: workspace.id, kindId: 'shell' }, client)
  }
  const recent = await invoke('recent:load', undefined)
  expect(recent.map((d: { path: string }) => d.path)).toEqual([join(root, DESKTOP), join(root, 'phone')])
  expect(listener.mock.calls.filter(([ch]) => ch === 'recent:changed')).toHaveLength(3)
  expect(listener).toHaveBeenCalledWith('recent:changed', recent)
})

it('keeps projects with a running or waiting worker even without terminals', async () => {
  const { project, workspace } = await invoke('project:add', { path: root })
  const stop = vi.fn()
  expect(() => removeProject(project.id, (id) => id === workspace.id, stop)).toThrow('chat worker')
  expect(mocks.state.projects).toEqual([project])
  expect(stop).not.toHaveBeenCalled()
})

it('discards queued project messages on removal and clears the quit warning', async () => {
  const { project } = await invoke('project:add', { path: root })
  const service = chat()
  const run = vi
    .spyOn(service.provider, 'run')
    .mockImplementation(({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve())))
  try {
    await service.send(project.id, 'first')
    await service.send(project.id, 'next', {}, [], 'queue')
    expect(service.shutdownSummary()).toMatchObject({ turns: 1, queued: 1 })
    await invoke('project:remove', { projectId: project.id })
    await expect(service.get(project.id)).rejects.toThrow('Project unavailable')
    expect(run.mock.calls[0][0].signal.aborted).toBe(true)
    expect(run).toHaveBeenCalledOnce()
    expect(service.shutdownSummary()).toMatchObject({ turns: 0, queued: 0 })
    expect(service.pending()).not.toHaveProperty(project.id)
  } finally {
    run.mockRestore()
  }
})

it('reads terminal snapshots only from the host renderer and cancels outstanding requests', async () => {
  const agent = { id: 'tab', workspaceId: 'w', cwd: root, kindId: 'claude' }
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
  } finally {
    unregisterClient('other')
  }
})

describe('conversation recovery', () => {
  it('keeps a failed resume for the next launch without relaunching on every attach', async () => {
    const saved = { id: 'a', cwd: root, kindId: 'claude', workspaceId: 'w', createdAt: 123 }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    vi.mocked(canResume).mockReturnValueOnce(true)
    expect(await invoke('terminal:attach', { id: saved.id })).toMatchObject({ ...saved, resumeFailed: true })
    expect(mocks.state.agents).toEqual([saved])
    expect(spawnPty).not.toHaveBeenCalled()
    await invoke('terminal:kill', { agentId: saved.id })
    expect(mocks.state.agents).toEqual([])
  })

  it('restores a live custom terminal by saved identity after its provider is removed', async () => {
    const { project, workspace } = await invoke('project:add', { path: root })
    const saved = { id: 'custom', workspaceId: workspace.id, kindId: 'removed', cwd: root }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(true)
    expect(await invoke('terminal:attach', { id: saved.id })).toMatchObject(saved)
    expect(attachPty).toHaveBeenCalledWith(DESKTOP, saved.id, saved.kindId)
    expect(spawnPty).not.toHaveBeenCalled()
    await invoke('terminal:kill', { agentId: saved.id })
    await invoke('project:remove', { projectId: project.id })
    expect(mocks.state.projects).toEqual([])
  })

  it('forgets a missing custom terminal when the provider no longer exists', async () => {
    mocks.state.agents = [{ id: 'custom', workspaceId: 'w', kindId: 'removed', cwd: root }]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    expect(await invoke('terminal:attach', { id: 'custom' })).toBeNull()
    expect(mocks.state.agents).toEqual([])
    expect(canResume).not.toHaveBeenCalled()
  })

  it('still removes a missing shell without a conversation', async () => {
    const saved = { id: 'a', workspaceId: 'w', cwd: root, kindId: 'shell' }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    vi.mocked(canResume).mockReturnValueOnce(false)
    expect(await invoke('terminal:attach', { id: saved.id })).toBeNull()
    expect(mocks.state.agents).toEqual([])
  })

  it('keeps an exited worktree tab until explicit close when a viewer tries to reattach', async () => {
    const saved = { id: 'exit', workspaceId: 'w', cwd: root, kindId: 'shell' }
    mocks.state.agents = [saved]
    vi.mocked(attachPty).mockResolvedValueOnce(false)
    vi.mocked(canResume).mockReturnValueOnce(false)
    const host = vi.fn()
    registerClient(DESKTOP, host)
    expect(await attachTerminal({ id: saved.id }, 'web-phone')).toBeNull()
    expect(mocks.state.agents).toEqual([saved])
    expect(host).not.toHaveBeenCalled()
    await invoke('terminal:kill', { agentId: saved.id })
    expect(mocks.state.agents).toEqual([])
  })
})

describe('folder projects', () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()

  function initRepository() {
    git('init', '-b', 'main')
    git('config', 'user.email', 'vide@example.test')
    git('config', 'user.name', 'Vide Test')
    git('commit', '--allow-empty', '-m', 'base')
  }

  it('resolves linked checkout paths on the host for both Git discovery and terminal launch', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace } = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'task' })
    const sub = join(workspace.path, 'sub')
    mkdirSync(sub)
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root)
    try {
      for (const path of [workspace.path + '/', sub, '~/.vide/worktrees/task']) {
        expect(await invoke('git:repoRoot', { cwd: path })).toBe(workspace.path)
        expect((await invoke('git:worktreeBranches', { cwd: path })).length).toBeGreaterThan(0)
        const added = await invoke('project:add', { path })
        expect(added.workspace.id).toBe(workspace.id)
        const agent = await invoke('terminal:spawn', { kindId: 'shell', workspaceId: added.workspace.id })
        expect(agent.cwd).toBe(workspace.path)
      }
    } finally {
      vi.unstubAllEnvs()
    }
    git('worktree', 'add', '-b', 'vide/other', join(root, 'other'))
    await expect(invoke('project:add', { path: join(root, 'other') })).rejects.toThrow('adopt')
    const parent = await invoke('project:add', { path: join(root, 'other'), projectOnly: true })
    expect(parent.project.id).toBe(project.id)
    expect(mocks.state.projects).toHaveLength(1)
  })

  it('does not open Main if a registered checkout loses its Git marker', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace } = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'task' })
    rmSync(join(workspace.path, '.git'))
    writeFileSync(join(root, 'main-only.txt'), 'Main changes')
    const cwd = workspace.path
    expect(await invoke('diff:get', { cwd: root })).toMatchObject({
      files: expect.arrayContaining([expect.objectContaining({ path: 'main-only.txt' })])
    })
    for (const query of [{ cwd }, { cwd, allChanges: true }, { cwd, ref: 'HEAD' }])
      expect(await invoke('diff:get', query)).toEqual({ kind: 'no-repo' })
    expect(await invoke('git:log', { cwd })).toEqual([])
    expect(await invoke('git:summary', { cwd })).toMatchObject({ branch: null })
    expect(await invoke('diff:statusHash', { cwd })).toBe('no-repo')
    const path = join(workspace.path, 'sub')
    mkdirSync(path)
    await expect(invoke('project:add', { path })).rejects.toThrow('checkout')
    vi.mocked(spawnPty).mockClear()
    await expect(invoke('terminal:spawn', { workspaceId: workspace.id, kindId: 'shell' })).rejects.toThrow('checkout')
    expect(spawnPty).not.toHaveBeenCalled()
  })

  it('keeps a separate Git directory out of the selected project and its worktrees', async () => {
    const path = join(root, 'project')
    git('init', '-b', 'main', '--separate-git-dir=metadata', path)
    git(
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'base'
    )
    const { project, workspace } = await invoke('project:add', { path })
    expect(workspace.path).toBe(path)
    const task = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'task' })
    expect(task.workspace.path).toBe(join(path, '.vide', 'worktrees', 'task'))
    expect((await invoke('project:add', { path: task.workspace.path })).workspace.id).toBe(task.workspace.id)
  })

  it('keeps browser-only workspaces out of orphan listings and rejects stale orphan actions', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace, agent } = await invoke('workspace:create', {
      projectId: project.id,
      kindId: 'shell',
      name: 'task'
    })
    await invoke('terminal:kill', { agentId: agent.id })
    const list = () => invoke('git:orphanWorktrees', { cwd: root })
    expect(await list()).toHaveLength(1)
    const tabs = vi.spyOn(browser, 'hasBrowserTabs').mockImplementation((id) => id === workspace.id)
    try {
      expect(await list()).toEqual([])
      await expect(invoke('git:deleteOrphan', { path: workspace.path })).rejects.toThrow('managed')
      await expect(
        invoke('workspace:adopt', { projectId: project.id, kindId: 'shell', path: workspace.path })
      ).rejects.toThrow('managed')
      await invoke('workspace:delete', { workspaceId: workspace.id, branchAction: 'keep' })
      expect(existsSync(workspace.path)).toBe(false)
    } finally {
      tabs.mockRestore()
    }
  })

  it('prepares and registers a worker checkout without launching a terminal', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const request = { projectId: project.id, kindId: 'claude', name: 'prepare' }
    const result = await createWorkspace(request, DESKTOP, { mode: 'prepare' })
    expect(result).toEqual({ workspace: mocks.state.workspaces[1] })
    expect(existsSync(result.workspace.path)).toBe(true)
    expect(mocks.state.agents).toEqual([])
    expect(spawnPty).not.toHaveBeenCalled()
  })

  it('handles a locked worktree and publishes only confirmed stops if deletion fails partway', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace } = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'task' })
    const workspaceId = workspace.id
    const second = await invoke('terminal:spawn', { workspaceId, kindId: 'shell' })
    const untouched = await invoke('terminal:spawn', { workspaceId: mocks.state.workspaces[0].id, kindId: 'shell' })
    const remove = () => invoke('workspace:delete', { workspaceId, branchAction: 'keep' })
    const caller = vi.fn()
    const viewer = vi.fn()
    registerClient(DESKTOP, caller)
    registerClient('viewer', viewer)
    try {
      git('worktree', 'lock', workspace.path)
      await expect(remove()).rejects.toThrow('locked')
      expect(killPty).not.toHaveBeenCalled()
      expect(caller).not.toHaveBeenCalled()
      git('worktree', 'unlock', workspace.path)

      vi.mocked(killPty).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Kill failed'))
      await expect(remove()).rejects.toThrow('Kill failed')
      expect(mocks.state.agents.map((a) => a.id)).toEqual([second.id, untouched.id])
      expect(caller).toHaveBeenCalledExactlyOnceWith('state:changed', null)
      expect(viewer).toHaveBeenCalledExactlyOnceWith('state:changed', null)

      vi.mocked(killPty).mockImplementationOnce(async () => {
        git('worktree', 'lock', workspace.path)
      })
      await expect(remove()).rejects.toThrow()
      expect(mocks.state.agents.map((a) => a.id)).toEqual([untouched.id])
      expect(mocks.state.workspaces).toContainEqual(workspace)
      expect(caller).toHaveBeenCalledTimes(2)
      expect(viewer).toHaveBeenCalledTimes(2)
      git('worktree', 'unlock', workspace.path)
      await remove()
      expect(mocks.state.workspaces).not.toContainEqual(workspace)
      expect(killPty).toHaveBeenCalledTimes(3)
    } finally {
      unregisterClient('viewer')
    }
  })

  it.runIf(process.platform !== 'win32')(
    'waits for setup before launch and preserves the workspace when teardown fails',
    async () => {
      initRepository()
      const { project } = await invoke('project:add', { path: root })
      mkdirSync(join(root, '.vide'))
      const config = join(root, '.vide/config.json')
      writeFileSync(
        config,
        JSON.stringify({
          scripts: {
            setup: 'if [ ! -e ready ]; then echo prepared > ready; exit 1; fi',
            teardown: 'echo teardown-error >&2; exit 2'
          }
        })
      )
      const answers: (string | false)[] = [false, 'run', 'retry', 'run', false, 'run']
      const prompts: string[] = []
      registerClient(DESKTOP, (channel, event: any) => {
        if (channel !== 'script:prompt' || !event.card || event.card.script === 'running') return
        prompts.push(event.card.text)
        void invoke('script:decide', { id: event.id, value: answers.shift() })
      })
      const create = () => invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'test' })
      const creating = create()
      await expect(invoke('project:remove', { projectId: project.id })).rejects.toThrow('workspace creation')
      await expect(creating).rejects.toThrow('declined')
      expect(existsSync(join(root, '.vide/worktrees/test'))).toBe(false)
      let prepared = ''
      vi.mocked(spawnPty).mockImplementationOnce(async (_client, _id, _shell, _cmd, cwd) => {
        prepared = readFileSync(join(cwd, 'ready'), 'utf8').trim()
      })
      const { workspace } = await create()
      expect(prepared).toBe('prepared')
      expect(workspace.name).toBe('test')
      expect(spawnPty).toHaveBeenCalledTimes(1)
      const remove = () => invoke('workspace:delete', { workspaceId: workspace.id, branchAction: 'auto' })
      await expect(remove()).rejects.toThrow('teardown failed')
      expect(prompts.at(-1)).toContain('teardown-error')
      expect(existsSync(workspace.path)).toBe(true)
      expect(mocks.state.agents).toHaveLength(1)
      writeFileSync(
        config,
        JSON.stringify({ scripts: { teardown: 'echo temp > generated && echo done > "$VIDE_ROOT_PATH/removed"' } })
      )
      await remove()
      expect(existsSync(join(root, 'removed'))).toBe(true)
      expect(existsSync(workspace.path)).toBe(false)
      expect(answers).toHaveLength(0)
    }
  )

  it('reserves saved paths until forgotten and refuses ambiguous checkout ownership', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const create = (kindId = 'shell') => invoke('workspace:create', { projectId: project.id, kindId, name: 'repeat' })
    await expect(create('removed')).rejects.toThrow('Unknown agent')
    expect(existsSync(join(root, '.vide'))).toBe(false)
    const { workspace } = await create()
    git('worktree', 'remove', workspace.path)
    git('branch', '-D', workspace.branch)
    const { workspace: next } = await create()
    expect(next.name).toBe('repeat-2')
    const remove = (workspaceId: string) => invoke('workspace:delete', { workspaceId, branchAction: 'auto' })
    expect(await invoke('git:worktreeStatus', { workspaceId: workspace.id })).toMatchObject({ missing: true })
    await remove(workspace.id)
    expect(mocks.state.workspaces.map((w) => w.id)).not.toContain(workspace.id)
    expect(existsSync(next.path)).toBe(true)
    mocks.state.workspaces.push({ ...next, path: next.path + '/.', id: 'other' })
    await expect(remove(next.id)).rejects.toThrow('Multiple workspaces')
    expect(existsSync(next.path)).toBe(true)
  })

  it('checks the named branch and honors explicit keep even when the branch is at its starting point', async () => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace } = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'test' })
    git('-C', workspace.path, 'switch', '-c', 'another')
    git('-C', workspace.path, 'commit', '--allow-empty', '-m', 'moved')
    const workspaceId = workspace.id
    expect(await invoke('git:worktreeStatus', { workspaceId })).toMatchObject({ hasOwnCommits: false })
    expect(await invoke('workspace:delete', { workspaceId, branchAction: 'keep' })).toEqual({ branchKept: true })
    expect(git('rev-parse', workspace.branch)).toBe(workspace.baseSha)
  })

  it.each([
    { commit: false, detach: false, approve: false, kept: false },
    { commit: true, detach: false, approve: false, kept: true },
    { commit: true, detach: true, approve: false, kept: true },
    { commit: true, detach: false, approve: true, kept: false }
  ])('separates discarding files from branch approval %o', async ({ commit, detach, approve, kept }) => {
    initRepository()
    const { project } = await invoke('project:add', { path: root })
    const { workspace } = await invoke('workspace:create', { projectId: project.id, kindId: 'shell', name: 'feature' })
    writeFileSync(join(workspace.path, 'file'), 'change')
    if (commit) {
      git('-C', workspace.path, 'add', 'file')
      git('-C', workspace.path, 'commit', '-m', 'save work')
    }
    if (detach) git('-C', workspace.path, 'checkout', '--quiet', '--detach', workspace.baseSha)
    expect(await invoke('git:worktreeStatus', { workspaceId: workspace.id })).toMatchObject({ hasOwnCommits: commit })
    const result = await invoke('workspace:delete', {
      workspaceId: workspace.id,
      branchAction: approve ? 'delete' : commit ? 'keep' : 'auto'
    })
    expect(result.branchKept).toBe(kept)
    expect(git('branch', '--list', workspace.branch).length > 0).toBe(kept)
  })

  it.each(['feature/base', 'refs/remotes/origin/base'])(
    'creates from %s and preserves the current checkout',
    async (baseBranch) => {
      initRepository()
      const mainSha = git('rev-parse', 'HEAD')
      git('checkout', '-b', 'feature/base')
      git('commit', '--allow-empty', '-m', 'base branch commit')
      const baseSha = git('rev-parse', 'HEAD')
      git('update-ref', 'refs/remotes/origin/base', baseSha)
      git('checkout', 'main')
      git('tag', 'feature/base') // A same-named tag must not override the chosen branch.
      const { project } = await invoke('project:add', { path: root })
      const references = [{ provider: 'tasks', id: 'APP-8', title: 'Track work', url: 'https://example.test/APP-8' }]
      const { workspace } = await invoke('workspace:create', {
        projectId: project.id,
        name: 'feature',
        kindId: 'shell',
        baseBranch,
        references
      })
      expect(mocks.state.workspaces.find((w) => w.id === workspace.id)?.references).toEqual(references)
      expect(workspace.baseSha).toBe(baseSha)
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace.path, encoding: 'utf8' }).trim()).toBe(baseSha)
      expect(git('branch', '--show-current')).toBe('main')
      expect(git('rev-parse', 'HEAD')).toBe(mainSha)
      const remove = () => invoke('git:deleteOrphan', { path: workspace.path })
      await expect(remove()).rejects.toThrow('already managed')
      expect(existsSync(workspace.path)).toBe(true)
      expect(mocks.state.agents).toHaveLength(1)
      await invoke('terminal:kill', { agentId: mocks.state.agents[0].id })
      const listener = vi.fn()
      registerClient('viewer', listener)
      const deleting = remove()
      await expect(invoke('terminal:spawn', { kindId: 'shell', workspaceId: workspace.id })).rejects.toThrow(
        'operation in progress'
      )
      await expect(
        invoke('workspace:adopt', { projectId: project.id, kindId: 'shell', path: workspace.path })
      ).rejects.toThrow('operation in progress')
      try {
        await deleting
        expect(listener).toHaveBeenCalledWith('state:changed', null)
        expect(mocks.state.workspaces).toHaveLength(1)
        expect(existsSync(workspace.path)).toBe(false)
      } finally {
        unregisterClient('viewer')
      }
    }
  )

  it.runIf(process.platform !== 'win32')(
    'requires explicit discard approval for local files, including changes made by teardown',
    async () => {
      initRepository()
      const path = join(root, '.vide/worktrees/task')
      git('worktree', 'add', '-b', 'vide/task', path)
      const file = join(path, 'local')
      const config = join(root, '.vide/config.json')
      writeFileSync(config, JSON.stringify({ scripts: { teardown: 'echo keep > local' } }))
      const remove = () => invoke('git:deleteOrphan', { path })
      const prompts: string[] = []
      let approve = false
      registerClient(DESKTOP, (channel, event: any) => {
        if (channel !== 'script:prompt' || !event.card || event.card.script === 'running') return
        prompts.push(event.card.script)
        const value = event.card.script === 'approve' ? 'run' : approve && 'discard'
        void invoke('script:decide', { id: event.id, value })
      })
      await expect(remove()).rejects.toThrow('cancelled')
      expect(prompts).toEqual(['approve', 'discard'])
      expect(readFileSync(file, 'utf8').trim()).toBe('keep')
      writeFileSync(config, '{}')
      git('config', 'status.showUntrackedFiles', 'no')
      await expect(remove()).rejects.toThrow('cancelled')
      expect(existsSync(file)).toBe(true)
      approve = true
      await remove()
      expect(prompts).toEqual(['approve', 'discard', 'discard', 'discard'])
      expect(existsSync(path)).toBe(false)
      git('show-ref', '--verify', 'refs/heads/vide/task')
    }
  )

  it('opens a non-Git folder, reuses Main, and launches a terminal', async () => {
    const added = await invoke('project:add', { path: root })
    expect(added.workspace).toMatchObject({ kind: 'main', path: root })
    expect(await invoke('project:add', { path: join(root, '.') })).toEqual(added)
    const agent = await invoke('terminal:spawn', { kindId: 'shell', workspaceId: added.workspace.id })
    expect(agent).toMatchObject({ cwd: root, projectRoot: root, workspaceId: added.workspace.id })
    expect(spawnPty).toHaveBeenCalledWith('desktop', agent.id, '/bin/sh', '', root, 'shell')
    expect(mocks.state.projects).toHaveLength(1)
    expect(mocks.state.agents).toHaveLength(1)
  })

  it('rejects worktree operations for a non-Git folder without adding workspaces', async () => {
    const { project } = await invoke('project:add', { path: root })
    expect(await invoke('git:repoRoot', { cwd: root })).toBeNull()
    await expect(
      invoke('workspace:create', { projectId: project.id, name: 'feature', kindId: 'shell' })
    ).rejects.toThrow('Worktrees require a Git repository')
    await expect(invoke('workspace:adopt', { projectId: project.id, path: root, kindId: 'shell' })).rejects.toThrow(
      'Worktrees require a Git repository'
    )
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

it('publishes reloads and refuses to overwrite a newer config from an open Settings form', async () => {
  const api = wireIpc({} as BrowserWindow)
  const first = { agentKinds: [], shell: '/bin/sh', relayUrl: 'https://relay.example' }
  const changed = { ...first, shell: '/bin/zsh' }
  const current = vi.spyOn(config, 'getConfig').mockReturnValue(first)
  const notify = vi.fn()
  registerClient('viewer', notify)
  try {
    const expected = await api.invoke('config:get', undefined, 'viewer')
    vi.mocked(config.reloadConfig).mockImplementationOnce(() => {
      current.mockReturnValue(changed)
      return changed
    })
    await invoke('config:reload', undefined)
    expect(notify).toHaveBeenCalledExactlyOnceWith('config:changed', null)
    const edit = { agentKinds: [], shell: '/bin/bash' }
    await expect(api.invoke('config:save', { config: edit, expected }, 'viewer')).rejects.toThrow('changed elsewhere')
    expect(config.saveConfig).not.toHaveBeenCalled()
    const latest = await api.invoke('config:get', undefined, 'viewer')
    await api.invoke('config:save', { config: edit, expected: JSON.parse(JSON.stringify(latest)) }, 'viewer')
    expect(config.saveConfig).toHaveBeenCalledExactlyOnceWith({ ...edit, relayUrl: first.relayUrl })
  } finally {
    current.mockRestore()
    unregisterClient('viewer')
  }
})

it('limits enrollment settings to the desktop', () => {
  const config = { agentKinds: [], relayUrl: 'https://relay.example' }
  expect(configFor(config, DESKTOP).relayUrl).toBe(config.relayUrl)
  expect(configFor(config, 'web-1').relayUrl).toBeUndefined()
})

it('rejects invalid IPC payloads before dispatch or notification', async () => {
  const listener = vi.fn()
  registerClient('viewer', listener)
  try {
    await expect(invoke('workspace:delete', { workspaceId: 'w', branchAction: 'false' })).rejects.toThrow()
    await expect(invoke('git:deleteOrphan', { path: root, force: true })).rejects.toThrow()
    expect(listener).not.toHaveBeenCalled()
  } finally {
    unregisterClient('viewer')
  }
})

it('limits remote diffs by escaped UTF-8 bytes without cutting patches or changing local results', () => {
  const small = { path: 'a', status: 'modified' as const, hunks: '+ok' }
  const large = { ...small, path: 'b', hunks: '🌍\n"'.repeat(100) }
  const result = { kind: 'ok' as const, base: 'HEAD', basis: 'head' as const, files: [large, small], truncated: 2 }
  expect(remoteDiff(result, JSON.stringify(large).length)).toEqual({ ...result, files: [small], truncated: 3 })
  expect(result.files).toHaveLength(2)
  expect(remoteDiff(result, 1)).toEqual({ ...result, files: [], truncated: 4 })
})
