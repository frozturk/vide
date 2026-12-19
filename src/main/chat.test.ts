import { withWorkspace } from './services/workspaceAccess'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersistedState } from '../shared/types'
import { ChatService } from './chat'
import type { ChatTurn } from './chatProvider'
import type { WorkerHost } from './chatJobs'
import { prepareScript } from './lifecycle'

let dir: string
let service: ChatService
let state: PersistedState
let workers: WorkerHost
const changed = vi.fn()
const run = vi.fn<(turn: ChatTurn) => Promise<void>>()
const create = () =>
  new ChatService(join(dir, 'history'), join(dir, 'scratch'), workers, changed, {
    name: 'Test',
    run,
    models: async () => []
  })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vide-chat-'))
  run.mockReset()
  changed.mockReset()
  state = {
    version: 2,
    projects: ['one', 'two'].map((id) => ({ id, name: id, rootPath: join(dir, id), createdAt: 0 })),
    workspaces: ['one', 'two'].map((id) => ({
      id,
      name: 'Main',
      path: join(dir, id),
      kind: 'main',
      projectId: id,
      createdAt: 0
    })),
    agents: ['one', 'two'].map((id) => ({ id, kindId: 'codex', workspaceId: id, cwd: join(dir, id) }))
  }
  workers = {
    readTarget: vi.fn(() => ({ native: false, threadId: 'terminal-thread' })),
    history: vi.fn(async () => ({ events: [] })),
    terminal: vi.fn(async () => ({ lines: ['test output'], clipped: false })),
    state: async () => state,
    saveReferences: vi.fn((workspace, references) => {
      state.workspaces = state.workspaces.map((w) => (w === workspace ? { ...w, references } : w))
    }),
    kinds: () => [{ id: 'codex', name: 'Codex', color: '', command: 'codex --no-daemon' }],
    describe: () => ({ state: 'idle' }),
    start: vi.fn(async () => ({ workspace: state.workspaces[0], agent: state.agents[0] })),
    prepare: vi.fn(async () => ({ workspace: state.workspaces[0] })),
    send: vi.fn(async () => {})
  }
  service = create()
})

afterEach(() => {
  service.close()
  rmSync(dir, { recursive: true, force: true })
})

it('lazily starts independent chats, merges streamed text and restores the correct thread on disk', async () => {
  expect((await service.get('all')).messages).toEqual([])
  expect(run).not.toHaveBeenCalled()
  run.mockImplementation(async (turn) => {
    turn.started('thread-' + turn.cwd)
    turn.message('id', 'Hi', true)
    turn.message('id', '!', true)
    turn.message('id', 'Hi!', false)
  })
  await service.send('all', 'global')
  await service.send('one', 'project')
  service = create()
  await service.send('one', 'follow-up')
  expect(run.mock.calls.map(([t]) => [t.cwd, t.threadId])).toEqual([
    [join(dir, 'scratch'), undefined],
    [join(dir, 'one'), undefined],
    [join(dir, 'one'), 'thread-' + join(dir, 'one')]
  ])
  expect((await service.get('all')).messages.map((m) => m.text)).toEqual(['global', 'Hi!'])
  expect((await service.get('one')).messages.map((m) => m.text)).toEqual(['project', 'Hi!', 'follow-up', 'Hi!'])
  await service.reset('one')
  expect((await create().get('one')).messages).toEqual([])
  await expect(service.get('../one')).rejects.toThrow()
})

function pendingTurn(): Promise<ChatTurn> {
  return new Promise((resolve) => {
    run.mockImplementationOnce((turn) => {
      resolve(turn)
      return new Promise((done) => turn.signal.addEventListener('abort', () => done()))
    })
  })
}

it('limits the tools to the selected project, even with valid IDs from another project', async () => {
  const started = pendingTurn()
  await service.send('one', 'status')
  const { call } = await started
  expect(await call('vide_list', {})).toMatchObject({ projects: [{ id: 'one' }], workspaces: [{ id: 'one' }] })
  await expect(call('vide_diff', { workspaceId: 'two' })).rejects.toThrow()
  await expect(call('vide_send', { agentId: 'two', prompt: 'follow-up' })).rejects.toThrow()
  await expect(call('vide_start', { projectId: 'two', kindId: 'codex', name: 'fix', prompt: 'fix' })).rejects.toThrow()
  await expect(call('vide_send', { agentId: 'one', prompt: 'hello\rnext' })).rejects.toThrow()
  await expect(call('vide_start', { projectId: 'one', kindId: 'shell', name: 'fix', prompt: 'fix' })).rejects.toThrow()
  expect((await service.get('one')).approvals).toEqual([])
  expect(workers.start).not.toHaveBeenCalled()
  expect(workers.send).not.toHaveBeenCalled()
  service.stop('one')
})

it('starts workers and sends follow-ups directly without a Vide approval', async () => {
  const started = pendingTurn()
  await service.send('all', 'start task and run tests')
  const { call } = await started
  expect((await service.get('all')).settings.native).toBe(false)
  await call('vide_start', { projectId: 'one', kindId: 'codex', name: 'fix', prompt: 'fix the sidebar' })
  expect(workers.start).toHaveBeenCalledTimes(1)
  expect(workers.prepare).not.toHaveBeenCalled()
  expect(service.workerTabs()).toEqual([])
  expect((await service.get('all')).messages.at(-1)).toMatchObject({ workerEvent: 'started', agentId: 'one' })
  await call('vide_send', { agentId: 'two', prompt: 'run tests' })
  expect(workers.send).toHaveBeenCalledWith(state.agents[1], 'run tests')
  expect((await service.get('all')).approvals).toEqual([])
  service.stop('all')
})

it('finishes a terminal follow-up even when the new reply has no plain-text preview', async () => {
  const started = pendingTurn()
  workers.describe = () => ({ state: 'idle', reply: 'Previous reply', replyAt: 123 })
  await service.send('one', 'follow up', { summarize: false })
  await (await started).call('vide_send', { agentId: 'one', prompt: 'Just give me a code block' })
  workers.describe = () => ({ state: 'busy' })
  await service.tick()
  workers.describe = () => ({ state: 'idle', reply: '', replyAt: 456 })
  await service.tick()
  expect((await service.get('one')).jobs[0]).toMatchObject({ status: 'finished', reply: '' })
  service.stop('one')
})

it('rejects a follow-up when the target changes during the call', async () => {
  const started = pendingTurn()
  await service.send('one', 'follow up')
  const { call } = await started
  const send = call('vide_send', { agentId: 'one', prompt: 'check it' })
  state = { ...state, agents: [] }
  await expect(send).rejects.toThrow('Agent changed')
  expect(workers.send).not.toHaveBeenCalled()
})

it('does not send a follow-up to a worktree that lost its Git checkout', async () => {
  const started = pendingTurn()
  await service.send('one', 'follow up')
  const { call } = await started
  const path = join(dir, 'one', '.vide', 'worktrees', 'task')
  mkdirSync(path, { recursive: true })
  state.workspaces.push({ id: 'task', name: 'Task', projectId: 'one', kind: 'worktree', path, createdAt: 1 })
  state.agents.push({ id: 'worker', workspaceId: 'task', kindId: 'codex', cwd: path })
  await expect(call('vide_send', { agentId: 'worker', prompt: 'run tests' })).rejects.toThrow('Git checkout')
  expect(workers.send).not.toHaveBeenCalled()
  service.stop('one')
})

it('binds provider approvals to their chat and never replays requests on restart', async () => {
  const started = pendingTurn()
  await service.send('one', 'check the issue')
  await expect(service.send('one', 'another')).rejects.toThrow('already')
  const turn = await started
  const ask = () => turn.approve!('Allow update once?', 'Update issue', turn.signal)
  const first = ask()
  const card = (await service.get('one')).approvals[0]
  await expect(service.decide('two', card.id, true)).rejects.toThrow()
  await service.decide('one', card.id, false)
  expect(await first).toBe(false)
  await expect(service.decide('one', card.id, true)).rejects.toThrow()
  const next = ask()
  expect((await service.get('one')).approvals).toHaveLength(1)
  const recovered = await create().get('one')
  expect(recovered).toMatchObject({ approvals: [], running: false })
  expect(recovered.messages.at(-1)?.text).toMatch(/Interrupted/)
  service.stop('one')
  expect(await next).toBe(false)
  expect((await service.get('one')).running).toBe(false)
})

it('keeps one transient MCP issue per server in the active scope and only records tool calls', async () => {
  const started = pendingTurn()
  await service.send('one', 'check Linear')
  const turn = await started
  turn.mcpStatus!('github', 'unavailable')
  const count = changed.mock.calls.length
  turn.mcpStatus!('github', 'unavailable')
  expect(changed).toHaveBeenCalledTimes(count)
  turn.mcpStatus!('demo', 'sign-in')
  turn.mcpStatus!('demo')
  turn.mcpActivity!('linear', 'list_issues')
  const issues = [{ server: 'github', reason: 'unavailable' }]
  const snapshot = await service.get('one')
  expect(snapshot.mcpIssues).toEqual(issues)
  expect(snapshot.messages.map((m) => m.text)).toEqual(['check Linear', 'linear · list_issues'])
  expect((await service.get('all')).mcpIssues).toEqual([])
  expect(await turn.call('vide_list', {})).toMatchObject({ mcpIssues: issues })
  service.stop('one')
  await vi.waitFor(async () => expect((await service.get('one')).running).toBe(false))
  const restored = await create().get('one')
  const calls = restored.messages.filter((m) => m.role === 'notice')
  expect(calls.map((m) => m.text)).toEqual(['linear · list_issues', 'Checked workspaces'])
  expect(calls[0].toolTurn).toBeTruthy()
  expect(calls[1].toolTurn).toBe(calls[0].toolTurn)
  expect(restored.mcpIssues).toEqual([])
  expect(JSON.stringify(restored.messages)).not.toContain('github')
  await service.send('one', 'next')
  turn.mcpStatus!('late', 'unavailable')
  expect((await service.get('one')).mcpIssues).toEqual([])
})

it('detaches a busy terminal on reset without posting its result in the new chat', async () => {
  const started = pendingTurn()
  await service.send('all', 'check the build', { native: false })
  await (await started).call('vide_send', { agentId: 'one', prompt: 'Check the build' })
  await expect(service.reset('all')).rejects.toThrow('Wait for this chat')
  service.stop('all')
  workers.describe = () => ({ state: 'busy' })
  await service.tick()
  expect((await service.get('all')).jobs[0]).toMatchObject({ native: false, status: 'busy' })

  await service.reset('all')
  workers.describe = () => ({ state: 'idle', reply: 'built', replyAt: 10 })
  await service.tick()
  expect(await service.get('all')).toMatchObject({ messages: [], jobs: [] })
  expect(await create().get('all')).toMatchObject({ messages: [], jobs: [] })
  expect(run).toHaveBeenCalledTimes(1)
  expect(workers.send).toHaveBeenCalledTimes(1)
})

it('releases interrupted terminal tasks that go straight from waiting to idle', async () => {
  const ready = pendingTurn()
  await service.send('one', 'test', { summarize: false })
  const { call } = await ready
  await call('vide_send', { agentId: 'one', prompt: 'check' })
  workers.describe = () => ({ state: 'waiting' })
  await service.tick()
  expect((await service.get('one')).jobs[0].status).toBe('waiting')
  workers.describe = () => ({ state: 'idle' })
  await service.tick()
  expect((await service.get('one')).jobs[0].status).toBe('unconfirmed')
  await call('vide_send', { agentId: 'one', prompt: 'retry' })
  expect(workers.send).toHaveBeenCalledTimes(2)
})

it('waits for the whole group, ignores stale replies and summarizes once without allowing more work', async () => {
  const started = pendingTurn()
  await service.send('all', 'compare these tasks', { native: false })
  const { call } = await started
  workers.describe = () => ({ state: 'idle', reply: 'old', replyAt: 8 })
  for (const id of ['one', 'two']) {
    await call('vide_send', { agentId: id, prompt: 'Check the build' })
  }
  const inventory = (await call('vide_list', {})) as {
    workspaces: { agents: { reply?: string; runStatus?: string }[] }[]
  }
  expect(inventory.workspaces[0].agents[0].reply).toBeUndefined()
  expect(inventory.workspaces[0].agents[0].runStatus).toBe('starting')
  service.stop('all')
  await service.tick()
  expect((await service.get('all')).jobs.map((j) => j.status)).toEqual(['starting', 'starting'])
  workers.describe = (a) => (a.id === 'one' ? { state: 'waiting' } : { state: 'idle', reply: 'built', replyAt: 9 })
  await service.tick()
  expect(run).toHaveBeenCalledTimes(1)
  expect((await service.get('all')).jobs.map((j) => j.status)).toEqual(['waiting', 'finished'])
  const summary = pendingTurn()
  workers.describe = () => ({ state: 'idle', reply: 'done', replyAt: 10 })
  await service.tick()
  const turn = await summary
  expect(turn.mcp).toBe(false)
  expect(turn.mcpStatus).toBeUndefined()
  expect(turn.instructions).toContain('Needs review')
  expect(turn.instructions).toContain('Blocked')
  expect(turn.prompt).toContain('"runStatus":"finished"')
  expect(turn.approve).toBeUndefined()
  expect(turn.prompt).toContain('built')
  expect(turn.prompt).toContain('done')
  await expect(turn.call('vide_start', {})).rejects.toThrow('read-only')
  await expect(turn.call('vide_link', {})).rejects.toThrow('read-only')
  await expect(turn.call('vide_send', {})).rejects.toThrow('read-only')
  await expect(turn.call('vide_terminal', { agentId: 'one' })).rejects.toThrow('read-only')
  await expect(turn.call('vide_read', { agentId: 'unrelated' })).rejects.toThrow('limited to this group')
  await expect(turn.call('vide_read', { agentId: 'one' })).resolves.toMatchObject({ source: 'codex' })
  service.stop('all')
  await service.tick()
  await create().tick()
  expect(run).toHaveBeenCalledTimes(2)
})

it('keeps the workspace without starting a worker when native setup fails', async () => {
  const started = pendingTurn()
  await service.send('one', 'start task', { native: true })
  const { call } = await started
  vi.mocked(workers.prepare).mockResolvedValueOnce({ workspace: state.workspaces[0], launchError: 'Setup cancelled' })
  const result = await call('vide_start', { projectId: 'one', kindId: 'codex', name: 'fix', prompt: 'fix it' })
  expect(result).toMatchObject({ workspaceId: 'one', launchError: 'Setup cancelled' })
  expect(service.workerTabs()).toEqual([])
  expect(workers.start).not.toHaveBeenCalled()
  expect(run).toHaveBeenCalledOnce()
  service.stop('one')
})

it('routes worker questions separately from the coordinator and restores a native thread on follow-up', async () => {
  const started = pendingTurn()
  await service.send('one', 'start task', { native: true, summarize: false })
  const { call } = await started
  const worker = pendingTurn()
  await call('vide_start', { projectId: 'one', kindId: 'codex', name: 'fix', prompt: 'fix it' })
  const turn = await worker
  expect(turn.worker).toBe(true)
  expect(turn.cwd).toEqual(state.workspaces[0].path)
  turn.started('worker-thread')
  const ask = turn.call('vide_ask', { question: 'Which?', choices: ['A', 'B'] })
  service.stop('one')
  const snapshot = await service.get('one')
  expect(snapshot.jobs[0].status).toBe('waiting')
  const { agentId } = snapshot.jobs[0]
  expect(agentId).not.toBe(state.agents[0].id)
  expect(workers.start).not.toHaveBeenCalled()
  await expect(service.reset('one')).rejects.toThrow('Stop active chat workers')
  const decision = snapshot.approvals[0]
  expect(decision.question?.options?.[0].label).toBe('A')
  await expect(service.decide('one', decision.id, true)).rejects.toThrow()
  await service.decide('one', decision.id, 'B')
  await expect(ask).resolves.toBe('B')
  service.stop('one', agentId)
  await vi.waitFor(async () => expect((await service.get('one')).jobs[0].status).toBe('stopped'))
  const next = pendingTurn()
  await service.send('one', 'continue')
  const followup = (await next).call('vide_send', { agentId, prompt: 'finish' })
  const resumed = pendingTurn()
  await followup
  expect((await resumed).threadId).toBe('worker-thread')
  expect((await service.get('one')).messages.at(-1)).toMatchObject({ workerEvent: 'sent', agentId })
  expect(workers.send).not.toHaveBeenCalled()
  service.stop('one', agentId)
  service.stop('one')
})

it('validates attachments and keeps only file names in the local transcript', async () => {
  await expect(service.send('all', 'file', {}, [{ type: 'image', data: 'file:///test', name: 'bad' }])).rejects.toThrow(
    'attachment'
  )
  await expect(
    service.send('all', 'file', {}, [{ type: 'text', data: 'a'.repeat(65000), name: 'large' }])
  ).rejects.toThrow()
  const file = { type: 'text' as const, data: 'contents', name: 'test.txt' }
  await service.send('all', 'explain', { model: 'example-model', effort: 'low' }, [file])
  expect(run.mock.calls[0][0].attachments).toEqual([file])
  const snap = await create().get('all')
  expect(snap.settings.model).toBe('example-model')
  expect(snap.messages[0].attachments).toEqual(['test.txt'])
  expect(JSON.stringify(snap)).not.toContain('contents')
})

it('does not relaunch interrupted chat workers and exposes progress to All projects', async () => {
  const started = pendingTurn()
  await service.send('one', 'start task', { native: true })
  const { call } = await started
  const worker = pendingTurn()
  await call('vide_start', { projectId: 'one', kindId: 'codex', name: 'fix', prompt: 'fix it' })
  const turn = await worker
  turn.started('test')
  turn.message('m', 'Investigating. '.repeat(30), false)
  expect(service.shutdownSummary()).toMatchObject({ turns: 1, workers: 1 })
  const global = pendingTurn()
  await service.send('all', 'progress')
  const other = await global
  const result = (await other.call('vide_list', {})) as {
    localDayStart: number
    workspaces: { agents: { external: boolean; replyAt: number; reply: string }[] }[]
  }
  const external = result.workspaces[0].agents.find((a) => a.external)!
  expect(external).toMatchObject({ runStatus: 'busy', replyTruncated: true })
  expect(external.reply).toHaveLength(280)
  expect(external.replyAt).toBeGreaterThanOrEqual(result.localDayStart)
  const fresh = create()
  await fresh.restore()
  await fresh.tick()
  expect((await fresh.get('one')).jobs[0].status).toBe('stopped')
  expect((await fresh.get('one')).settings.native).toBe(true)
  expect(workers.prepare).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledTimes(3)
  fresh.close()
  service.stop('one', service.workerTabs()[0].agentId)
  service.stop('one')
  service.stop('all')
})

it('delivers follow-ups in order, preserves settings and never persists queued file bodies', async () => {
  let finish!: () => void
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await service.send('one', 'start')
  const file = { type: 'text' as const, data: 'file body', name: 'file.txt' }
  await service.send('one', 'second', { model: 'next' }, [file], 'queue')
  await service.send('one', 'remove', {}, [], 'queue')
  await service.send('one', 'third', {}, [], 'queue')
  const snap = await service.get('one')
  expect(snap.queue.map((q) => q.text)).toEqual(['second', 'remove', 'third'])
  expect(JSON.stringify(snap)).not.toContain('file body')
  expect((await create().get('one')).queue).toEqual([])
  await service.queueAction('one', snap.queue[1].id, 'remove')
  finish()
  await vi.waitFor(() => expect(run.mock.calls.map(([t]) => t.prompt)).toEqual(['start', 'second', 'third']))
  expect(run.mock.calls[1][0]).toMatchObject({ settings: { model: 'next' }, attachments: [file] })
})

it('steers once, queues rejected corrections and pauses the queue on stop', async () => {
  const started = pendingTurn()
  await service.send('one', 'start')
  const turn = await started
  const steer = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  turn.onSteerReady!(steer)
  await service.send('one', 'now', {}, [], 'steer')
  await service.send('one', 'later', {}, [], 'steer')
  expect((await service.get('one')).messages.map((m) => m.text)).toEqual(['start', 'now'])
  service.stop('one')
  const snap = await service.get('one')
  expect(snap.queue.map((q) => q.text)).toEqual(['later'])
  expect(service.shutdownSummary().queued).toBe(1)
  await expect(service.reset('one')).rejects.toThrow('queue')
  expect(run).toHaveBeenCalledTimes(1)
  await service.queueAction('one', snap.queue[0].id, 'send')
  expect(run.mock.calls[1][0].prompt).toBe('later')
})

it.each(['chat', 'terminal'] as const)('keeps the previous owner on failed %s handoff writes', async (destination) => {
  let fail = false
  workers.transfer = async (agent, _scope, commit, id) => {
    commit({ threadId: 'original' }, () => {
      if (fail) throw new Error('state rename failed')
      state.agents = id ? [...state.agents, agent] : state.agents.filter((a) => a.id !== agent.id)
    })
  }
  if (destination === 'terminal') await service.switchMode('one', 'one', 'chat')
  await service.get('one')
  const tmp = join(dir, 'history', 'one.json.tmp')
  mkdirSync(tmp)
  await expect(service.switchMode('one', 'one', destination)).rejects.toThrow()
  rmSync(tmp, { recursive: true })
  fail = true
  await expect(service.switchMode('one', 'one', destination)).rejects.toThrow('state rename')
  service.close()
  service = create()
  await service.restore()
  expect(service.workerTabs().some((t) => t.agentId === 'one')).toBe(destination === 'terminal')
  expect(state.agents.some((a) => a.id === 'one')).toBe(destination === 'chat')
  fail = false
  await service.switchMode('one', 'one', destination)
  expect(service.workerTabs().some((t) => t.agentId === 'one')).toBe(destination === 'chat')
})

it.each(['chat', 'terminal'] as const)(
  'recovers interrupted switches to %s on either side of the inventory commit',
  async (destination) => {
    const file = join(dir, 'history', 'one.json')
    let prepared = ''
    workers.transfer = async (agent, _scope, commit, threadId) => {
      commit({ threadId: threadId ?? 'original' }, (handoffId) => {
        prepared = readFileSync(file, 'utf8')
        state = {
          ...state,
          lastHandoffs: { one: handoffId },
          agents: threadId ? [...state.agents, agent] : state.agents.filter((a) => a.id !== agent.id)
        }
      })
    }
    if (destination === 'terminal') await service.switchMode('one', 'one', 'chat')
    const before = state
    await service.switchMode('one', 'one', destination)
    const after = state
    for (const snapshot of [before, after]) {
      service.close()
      writeFileSync(file, prepared)
      state = snapshot
      service = create()
      await service.restore()
      const terminal = state.agents.some((a) => a.id === 'one')
      const native = service.workerTabs().filter((t) => t.agentId === 'one')
      expect(native).toHaveLength(terminal ? 0 : 1)
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      expect(saved).not.toHaveProperty('handoff')
      if (!terminal) expect(saved.jobs[0].threadId).toBe('original')
    }
  }
)

it('does not resurrect a closed terminal when the final chat write failed', async () => {
  const tmp = join(dir, 'history', 'one.json.tmp')
  workers.transfer = async (agent, scope, commit, threadId) => {
    commit({ threadId: threadId ?? 'original' }, (handoffId) => {
      state.lastHandoffs = { [scope]: handoffId }
      state.agents = threadId ? [agent] : []
      if (threadId) mkdirSync(tmp)
    })
  }
  await service.switchMode('one', 'one', 'chat')
  await service.switchMode('one', 'one', 'terminal')
  expect((await service.get('one')).messages.at(-1)?.text).toContain('Could not save')
  rmSync(tmp, { recursive: true })
  state.agents = []
  service.close()
  service = create()
  await service.restore()
  expect(service.workerTabs()).toEqual([])
  expect((await service.get('one')).jobs[0].native).toBe(false)
})

it('uses the native owner after both project and global chats have tracked the same terminal', async () => {
  let replyAt = 0
  workers.describe = () => ({ state: 'idle', replyAt, reply: 'done' })
  for (const scope of ['one', 'all']) {
    const ready = pendingTurn()
    await service.send(scope, 'check', { summarize: false })
    await (await ready).call('vide_send', { agentId: 'one', prompt: 'check' })
    service.stop(scope)
    replyAt++
    await service.tick()
    expect((await service.get(scope)).jobs[0].status).toBe('finished')
  }
  workers.transfer = async (agent, scope, commit, threadId) => {
    commit({ threadId: threadId ?? 'original' }, (handoffId) => {
      state.lastHandoffs = { [scope]: handoffId }
      state.agents = threadId ? [agent] : []
    })
  }
  expect(await service.switchMode('one', 'one', 'chat')).toBe('one')
  expect(service.workerTabs().map((t) => t.scope)).toEqual(['one'])
  service.close()
  service = create()
  await service.restore()
  expect(await service.switchMode('one', 'one', 'terminal')).toBe('one')
  expect(service.workerTabs()).toEqual([])
  expect(await service.switchMode('one', 'one', 'chat')).toBe('one')
})

it('continues the same Codex thread on a worker card and back in the terminal', async () => {
  workers.transfer = vi.fn(async (agent, _scope, commit, id) => {
    commit({ threadId: 'original', task: 'previous task', reply: 'previous response' }, () => {
      state.agents = id ? [...state.agents, agent] : state.agents.filter((a) => a.id !== agent.id)
    })
  })
  await expect(service.switchMode('two', 'one', 'chat')).rejects.toThrow()
  expect(workers.transfer).not.toHaveBeenCalled()
  await service.switchMode('one', 'one', 'chat')
  const snap = await service.get('one')
  expect(snap.jobs[0]).toMatchObject({
    native: true,
    resumable: true,
    task: 'previous task',
    reply: 'previous response'
  })
  expect(snap.jobs[0]).not.toHaveProperty('threadId')
  await withWorkspace(state.workspaces[0].path, async () => {
    await expect(service.workerSend('one', 'one', 'during teardown')).rejects.toThrow('Workspace operation in progress')
    expect(run).not.toHaveBeenCalled()
  })
  const started = pendingTurn()
  await service.workerSend('one', 'one', 'continue')
  expect(service.busy('one')).toBe(true)
  const turn = await started
  expect(turn).toMatchObject({ worker: true, threadId: 'original', prompt: 'continue' })
  const file = join(dir, 'history', 'one.json')
  const before = readFileSync(file, 'utf8')
  turn.activity?.('Reading')
  turn.activity?.('Writing')
  expect(changed.mock.calls.at(-1)?.[0].activity).toEqual({ agentId: 'one', label: 'Writing' })
  expect(readFileSync(file, 'utf8')).toBe(before)
  await expect(service.switchMode('one', 'one', 'terminal')).rejects.toThrow()
  service.stop('one', 'one')
  await vi.waitFor(async () => expect((await service.get('one')).jobs[0].status).toBe('stopped'))
  await service.switchMode('one', 'one', 'terminal')
  expect(workers.transfer).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'one' }),
    'one',
    expect.any(Function),
    'original'
  )
  expect((await service.get('one')).jobs[0].native).toBe(false)
  expect(workers.send).not.toHaveBeenCalled()
})

it('cross-checks scoped workspaces, labels tentative matches and includes local navigation targets', async () => {
  const started = pendingTurn()
  const ref = { provider: 'tracker', id: 'APP-3', title: 'Fix the sidebar', url: 'https://tracker.test/APP-3' }
  state.workspaces[0].branch = 'feature/app-3'
  state.workspaces[1].references = [ref]
  await service.send('one', 'List issues')
  const turn = await started
  expect(turn.instructions).toContain('always cross-check vide_list')
  const query = () => turn.call('vide_list', { references: [ref] }) as Promise<{ workspaces: unknown[] }>
  expect((await query()).workspaces).toMatchObject([
    {
      workspaceLink: '#workspace/one',
      diffLink: '#diff/one',
      references: [],
      matches: [{ id: 'APP-3', match: 'possible' }],
      agents: [{ link: '#agent/one' }]
    }
  ])
  expect(state.workspaces[0].references).toBeUndefined()
  state.workspaces[0].references = [ref]
  expect((await query()).workspaces).toMatchObject([{ references: [ref], matches: [{ match: 'linked' }] }])
  service.stop('one')
})

it('links and unlinks scoped references directly and records the stored details', async () => {
  const started = pendingTurn()
  await service.send('one', 'Link the PR')
  const turn = await started
  const issue = { provider: 'tasks', id: 'APP-3', title: 'Sidebar', url: 'https://example.test/APP-3' }
  const pr = {
    provider: 'github',
    id: 'a/b#4',
    type: 'pr',
    title: 'Fix sidebar',
    url: 'https://example.test/a/b/pull/4'
  }
  state.workspaces[0].references = [issue]
  const args = { action: 'link', workspaceId: 'one', references: [pr, pr, issue] }
  await expect(turn.call('vide_link', { ...args, workspaceId: 'two' })).rejects.toThrow('unavailable')
  await expect(turn.call('vide_link', { ...args, action: 'delete' })).rejects.toThrow()
  await expect(turn.call('vide_link', { ...args, references: [] })).rejects.toThrow()
  expect((await service.get('one')).approvals).toHaveLength(0)
  expect(workers.saveReferences).not.toHaveBeenCalled()
  expect(await turn.call('vide_link', args)).toMatchObject({ changed: true, references: [issue, pr] })
  const link = (await service.get('one')).messages.at(-1)
  expect(link?.detail).toContain(pr.url)
  expect(link?.detail).not.toContain(issue.url)
  expect(await turn.call('vide_link', args)).toMatchObject({ changed: false })
  expect(await turn.call('vide_list', { references: [pr] })).toMatchObject({
    projects: [{ repository: null }],
    workspaces: [{ git: null, references: [issue, pr], matches: [{ match: 'linked' }] }]
  })
  await turn.call('vide_link', { ...args, action: 'unlink', references: [{ ...pr, title: 'Different title' }] })
  const snapshot = await service.get('one')
  expect(snapshot.approvals).toEqual([])
  expect(snapshot.messages.at(-1)?.detail).toContain(pr.title)
  expect(snapshot.messages.at(-1)?.detail).not.toContain('Different title')
  expect(state.workspaces[0].references).toEqual([issue])
  expect(workers.saveReferences).toHaveBeenCalledTimes(2)
  service.stop('one')
})

it.runIf(process.platform !== 'win32')(
  'keeps script approvals and logs in the requesting chat until a successful retry',
  async () => {
    const started = pendingTurn()
    await service.send('one', 'Start a task', { native: false })
    const { call } = await started
    mkdirSync(join(dir, '.vide'))
    writeFileSync(
      join(dir, '.vide/config.json'),
      JSON.stringify({
        scripts: {
          setup: 'if [ ! -e ready ]; then touch ready; echo private-output; exit 1; fi'
        }
      })
    )
    vi.mocked(workers.start).mockImplementationOnce(async (_req, _prompt, chat) => {
      const run = await prepareScript('setup', dir, 'fix', '/bin/sh', 'desktop', chat)
      await run(dir)
      return { workspace: state.workspaces[0], agent: state.agents[0] }
    })
    const task = call('vide_start', { projectId: 'one', kindId: 'codex', name: 'fix', prompt: 'fix it' })
    await vi.waitFor(() => expect(service.pending().one).toBe(1))
    const approval = (await service.get('one')).approvals[0]
    expect(approval.script).toBe('approve')
    await expect(service.decide('one', approval.id, true)).rejects.toThrow('Invalid response')
    await service.decide('one', approval.id, 'run')
    await vi.waitFor(() => expect(service.pending().one).toBe(1))
    const retry = (await service.get('one')).approvals[0]
    expect(retry.text).toContain('private-output')
    expect((await service.get('one')).jobs).toHaveLength(0)
    expect((await service.get('all')).approvals).toHaveLength(0)
    await service.decide('one', retry.id, 'retry')
    expect(JSON.stringify(await task)).not.toContain('private-output')
    const result = await service.get('one')
    expect(result.jobs).toHaveLength(1)
    expect(JSON.stringify(result.messages)).not.toContain('private-output')
    service.stop('one')
  }
)

it('shows task references and duplicate links before creating the workspace', async () => {
  const started = pendingTurn()
  const ref = { provider: 'tracker', id: 'APP-3', title: 'Fix the sidebar', url: 'https://tracker.test/APP-3' }
  state.workspaces[0].references = [ref]
  await service.send('one', 'Try an alternative', { native: false })
  const { call } = await started
  const req = { projectId: 'one', kindId: 'codex', name: 'app-3', prompt: 'Try a different fix', references: [ref] }
  await expect(call('vide_start', { ...req, references: [{ ...ref, url: 'file:///example' }] })).rejects.toThrow()
  await call('vide_start', req)
  const warning = (await service.get('one')).messages.find((m) => m.text.includes('Already linked to Main'))
  expect(warning?.detail).toContain(ref.url)
  expect(workers.start).toHaveBeenCalledWith(
    expect.objectContaining({ references: [ref] }),
    req.prompt + '\n\n' + ref.url,
    expect.objectContaining({ ask: expect.any(Function) })
  )
  service.stop('one')
})

it('passes only missing source links to a chat worker and preserves the request', async () => {
  const started = pendingTurn()
  const ref = { provider: 'linear', id: 'APP-3', title: 'Fix sidebar', url: 'https://linear.app/team/issue/APP-3' }
  const related = { ...ref, id: 'APP-30', url: ref.url + '0', title: 'Related issue' }
  const prompt = `Fix APP-3 like [APP-30](${related.url})`
  await service.send('one', prompt, { native: true })
  const { call } = await started
  const worker = pendingTurn()
  const req = { projectId: 'one', kindId: 'codex', name: 'fix', prompt, references: [ref, related] }
  await expect(call('vide_start', { ...req, prompt: 'x'.repeat(8000) })).rejects.toThrow('8000')
  await call('vide_start', req)
  expect((await worker).prompt).toBe(prompt + '\n\n' + ref.url)
  service.stop('one')
})

it('pages scoped terminal output from one snapshot and rejects stale or cross-agent cursors', async () => {
  const started = pendingTurn()
  await service.send('all', 'check the logs')
  const turn = await started
  expect(turn.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['vide_read', 'vide_terminal']))
  vi.mocked(workers.terminal).mockResolvedValueOnce({ lines: ['first', 'second', 'last'], clipped: true })
  const read = (agentId: string, before?: string, limit = 2) => turn.call('vide_terminal', { agentId, limit, before })
  await expect(read('one', undefined, 241)).rejects.toThrow('limit')
  const page = (await read('one')) as { nextBefore: string }
  expect(page).toMatchObject({ text: 'second\nlast', clipped: true })
  expect(page.nextBefore).toBeTruthy()
  await expect(read('two', page.nextBefore)).rejects.toThrow('expired')
  await expect(turn.call('vide_read', { agentId: 'one', before: page.nextBefore })).rejects.toThrow('expired')
  expect(await read('one', page.nextBefore)).toMatchObject({ text: 'first', nextBefore: undefined })
  await expect(read('one', page.nextBefore)).rejects.toThrow('expired')
  expect(workers.terminal).toHaveBeenCalledTimes(1)
  expect(workers.send).not.toHaveBeenCalled()
  expect(JSON.stringify((await service.get('all')).messages)).not.toContain('second')
})

it('only reads agents in scope and binds Codex pagination to the recorded thread', async () => {
  const started = pendingTurn()
  await service.send('one', 'What did the worker do?')
  const { call } = await started
  for (const name of ['vide_terminal', 'vide_read']) {
    await expect(call(name, { agentId: 'two' })).rejects.toThrow('unavailable')
    await expect(call(name, { agentId: 'unknown' })).rejects.toThrow('unavailable')
  }
  expect(workers.history).not.toHaveBeenCalled()
  expect(workers.terminal).not.toHaveBeenCalled()
  const events = ['request', 'output', 'answer'].map((text) => ({ kind: 'assistant', text }))
  vi.mocked(workers.history).mockResolvedValueOnce({ events: [...events], cursor: 'provider-cursor' })
  const page = (await call('vide_read', { agentId: 'one', threadId: 'untrusted', limit: 2 })) as { nextBefore: string }
  expect(page).toMatchObject({ events: events.slice(-2) })
  expect(workers.history).toHaveBeenCalledWith(state.agents[0], 'terminal-thread', undefined, expect.any(AbortSignal))
  expect(JSON.stringify(page)).not.toContain('provider-cursor')
  const older = (await call('vide_read', { agentId: 'one', before: page.nextBefore })) as { nextBefore: string }
  expect(older).toMatchObject({ events: [events[0]] })
  vi.mocked(workers.readTarget).mockReturnValueOnce({ native: false, threadId: 'new-thread' })
  await expect(call('vide_read', { agentId: 'one', before: older.nextBefore })).rejects.toThrow('expired')
  await call('vide_read', { agentId: 'one', before: older.nextBefore })
  expect(workers.history).toHaveBeenLastCalledWith(
    state.agents[0],
    'terminal-thread',
    'provider-cursor',
    expect.any(AbortSignal)
  )
  expect(workers.history).toHaveBeenCalledTimes(2)
})

it('restores saved worker cards and launch preferences and reads managed history across scopes', async () => {
  mkdirSync(join(dir, 'history'))
  const job = {
    agentId: 'managed',
    workspaceId: 'one',
    name: 'Main',
    kindId: 'codex',
    native: true,
    status: 'finished',
    threadId: 'managed-thread',
    group: 'g',
    started: 0,
    baseline: 0,
    summarize: false,
    settings: {},
    task: 'fix branch',
    reply: 'done'
  }
  writeFileSync(
    join(dir, 'history/one.json'),
    JSON.stringify({
      settings: { native: true, model: 'saved' },
      messages: [{ role: 'user', text: 'old request' }],
      jobs: [job]
    })
  )
  const snapshot = await service.get('one')
  expect(snapshot.messages[0].text).toBe('old request')
  expect(snapshot.jobs[0].task).toBe(job.task)
  expect(snapshot.settings).toMatchObject({ native: true, model: 'saved' })
  expect(snapshot.jobs[0].native).toBe(true)
  const long = 'a'.repeat(25000)
  vi.mocked(workers.history).mockImplementation(async () => ({ events: [{ kind: 'assistant', text: long }] }))
  for (const scope of ['one', 'all']) {
    const started = pendingTurn()
    await service.send(scope, 'what happened?')
    const turn = await started
    expect(turn.threadId).toBeUndefined()
    turn.started('coordinator-' + scope)
    await expect(turn.call('vide_terminal', { agentId: job.agentId })).rejects.toThrow('no terminal')
    const first = (await turn.call('vide_read', { agentId: job.agentId })) as {
      events: { text: string }[]
      nextBefore: string
    }
    expect(first.events[0].text).toHaveLength(24000)
    const second = (await turn.call('vide_read', { agentId: job.agentId, before: first.nextBefore })) as {
      events: { text: string }[]
    }
    expect(second.events[0].text + first.events[0].text).toBe(long)
    expect(workers.history).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: job.agentId, cwd: state.workspaces[0].path }),
      job.threadId,
      undefined,
      expect.any(AbortSignal)
    )
    expect(JSON.stringify(await service.get(scope))).not.toContain('a'.repeat(50))
    service.stop(scope)
  }
})

it('discards a terminal read if the agent goes away before the snapshot arrives', async () => {
  const started = pendingTurn()
  await service.send('one', 'read terminal')
  vi.mocked(workers.terminal).mockImplementationOnce(async () => {
    state.agents = []
    return { lines: ['old output'], clipped: false }
  })
  await expect((await started).call('vide_terminal', { agentId: 'one' })).rejects.toThrow('changed')
})

it('routes Claude history to its bound session and supports terminal output when the hook is missing', async () => {
  state.agents[0].kindId = 'claude'
  const started = pendingTurn()
  await service.send('one', 'what is Claude waiting for?')
  const { call } = await started
  vi.mocked(workers.readTarget).mockReturnValueOnce({ native: false })
  await expect(call('vide_read', { agentId: 'one' })).rejects.toThrow('vide_terminal')
  expect(workers.history).not.toHaveBeenCalled()
  await expect(call('vide_terminal', { agentId: 'one' })).resolves.toMatchObject({ text: 'test output' })
  const events = [{ kind: 'assistant', text: 'Please choose a branch' }]
  vi.mocked(workers.history).mockResolvedValueOnce({ events: [...events] })
  await expect(call('vide_read', { agentId: 'one', path: 'ignored' })).resolves.toMatchObject({
    source: 'claude',
    events
  })
  expect(workers.history).toHaveBeenCalledWith(state.agents[0], 'terminal-thread', undefined, expect.any(AbortSignal))
  expect(workers.send).not.toHaveBeenCalled()
})

it('opens a scoped worker tab with paged history and closes it on terminal handoff', async () => {
  workers.transfer = vi.fn(async (agent, _scope, commit, id) => {
    commit({ threadId: 'original', task: 'inspect plan', reply: 'ready' }, () => {
      state.agents = id ? [...state.agents, agent] : state.agents.filter((a) => a.id !== agent.id)
    })
  })
  await service.switchMode('one', 'one', 'chat')
  expect((await service.get('one')).messages.at(-1)).toMatchObject({ workerEvent: 'switched', agentId: 'one' })
  const tabs = service.workerTabs()
  expect(tabs).toEqual([
    expect.objectContaining({ scope: 'one', agentId: 'one', workspaceId: 'one', title: 'inspect plan', status: 'idle' })
  ])
  expect(tabs[0]).not.toHaveProperty('threadId')
  expect(changed.mock.calls.at(-1)?.[0].workers).toEqual(tabs)
  await expect(service.workerHistory('two', 'one')).rejects.toThrow()
  await expect(service.workerHistory('all', 'one')).rejects.toThrow()
  expect(workers.history).not.toHaveBeenCalled()
  vi.mocked(workers.history)
    .mockResolvedValueOnce({ events: [{ kind: 'assistant', text: 'ready' }], cursor: 'private' })
    .mockResolvedValueOnce({ events: [{ kind: 'command', text: 'npm test' }] })
  const page = await service.workerHistory('one', 'one')
  expect(page.events[0].text).toBe('ready')
  expect(page.nextBefore).toBeTruthy()
  expect(page.nextBefore).not.toBe('private')
  expect((await service.workerHistory('one', 'one', page.nextBefore)).events[0].kind).toBe('command')
  await expect(service.workerHistory('one', 'one', page.nextBefore)).rejects.toThrow()
  await service.switchMode('one', 'one', 'terminal')
  expect(service.workerTabs()).toEqual([])
  await expect(service.workerHistory('one', 'one')).rejects.toThrow()
  expect(workers.history).toHaveBeenCalledTimes(2)
})

it('protects registered workspaces when history lookup fails before opening a file', async () => {
  // A file in place of the directory makes existsSync return false just like EACCES.
  const path = join(dir, 'history')
  writeFileSync(path, 'preserve me')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await service.restore()
  } finally {
    log.mockRestore()
  }
  expect(service.mayHaveWorker('w', 'one')).toBe(true)
  await expect(service.get('all')).rejects.toThrow('Cannot read chat history')
  expect(readFileSync(path, 'utf8')).toBe('preserve me')
  rmSync(path)
  await service.get('all')
  await service.get('one')
  expect(service.mayHaveWorker('w', 'one')).toBe(false)
})

it('isolates malformed chat history without overwriting it', async () => {
  mkdirSync(join(dir, 'history'))
  const file = join(dir, 'history', 'one.json')
  const raw = JSON.stringify({ jobs: [], settings: {}, handoff: { id: 'invalid' } })
  writeFileSync(file, raw)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await service.restore()
  } finally {
    log.mockRestore()
  }
  expect(service.mayHaveWorker('w', 'one')).toBe(true)
  expect(service.mayHaveWorker('w', 'two')).toBe(false)
  await expect(service.get('one')).rejects.toThrow('Cannot read chat history for one')
  expect((await service.get('two')).messages).toEqual([])
  expect(readFileSync(file, 'utf8')).toBe(raw)
  writeFileSync(file, JSON.stringify({ jobs: [], messages: [], settings: {} }))
  await service.get('one')
  expect(service.mayHaveWorker('w', 'one')).toBe(false)
})

it('bounds snapshots without trimming live history on write failure', async () => {
  const { save } = await import('./chatHistory')
  const file = join(dir, 'history.json')
  const history = {
    messages: Array.from({ length: 151 }, () => ({ role: 'user' as const, text: 'hello' })),
    jobs: [],
    settings: {}
  }
  mkdirSync(file + '.tmp')
  expect(() => save({ file, history })).toThrow()
  expect(history.messages).toHaveLength(151)
  rmSync(file + '.tmp', { recursive: true })
  save({ file, history })
  expect(JSON.parse(readFileSync(file, 'utf8')).messages).toHaveLength(150)
})
