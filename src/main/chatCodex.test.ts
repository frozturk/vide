import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { spawn, type ChildProcess } from 'child_process'
import { expect, it, vi } from 'vitest'
import { readCodexHistory, readConversation, runCodex } from './chatCodex'
import type { ChatTurn } from './chatProvider'

vi.mock('child_process', () => ({ spawn: vi.fn() }))

function fakeServer() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess)
  const packets: { id?: number; method?: string; params?: unknown; result?: unknown }[] = []
  child.stdin.on('data', (data) => packets.push(JSON.parse(data.toString())))
  const fromServer = (data: object) => child.stdout.write(JSON.stringify(data) + '\n')
  const controller = new AbortController()
  return { child, controller, packets, fromServer }
}

function start(threadId?: string, options: Partial<ChatTurn> = {}, config: object = {}) {
  const { child, controller, packets, fromServer } = fakeServer()
  const turn: ChatTurn = {
    cwd: '/example',
    prompt: 'Hello',
    tools: [],
    instructions: 'Example',
    signal: controller.signal,
    threadId,
    call: vi.fn(async () => ({ projects: [] })),
    started: vi.fn(),
    message: vi.fn(),
    mcp: true,
    ...options
  }
  const done = runCodex(turn)
  fromServer({ id: 1, result: {} })
  if (!turn.worker) fromServer({ id: 0, result: { config } })
  return { child, controller, packets, fromServer, turn, done }
}

it('reads one recorded turn page in chronological order without resuming or forwarding private item fields', async () => {
  const { controller, packets, fromServer } = fakeServer()
  const cwd = process.cwd()
  const page = readCodexHistory(cwd, 'thread', 'prior', controller.signal)
  fromServer({ id: 1, result: {} })
  expect(packets.at(-1)).toMatchObject({ method: 'thread/read', params: { threadId: 'thread', includeTurns: false } })
  fromServer({ id: 2, result: { thread: { id: 'thread', cwd } } })
  expect(packets.at(-1)).toMatchObject({
    method: 'thread/turns/list',
    params: { threadId: 'thread', cursor: 'prior', sortDirection: 'desc', itemsView: 'full' }
  })
  fromServer({
    id: 3,
    result: {
      nextCursor: 'older',
      data: [
        { status: 'inProgress', items: [{ type: 'agentMessage', text: 'following up' }] },
        {
          status: 'completed',
          items: [
            {
              type: 'userMessage',
              content: [
                { type: 'text', text: 'run tests' },
                { type: 'image', url: 'omitted' }
              ]
            },
            { type: 'reasoning', text: 'omitted' },
            {
              type: 'commandExecution',
              command: 'npm test',
              status: 'completed',
              exitCode: 0,
              aggregatedOutput: 'tests passed'
            },
            { type: 'fileChange', changes: [{ path: 'example.ts', diff: 'omitted' }], status: 'completed' },
            {
              type: 'mcpToolCall',
              server: 'demo',
              tool: 'read',
              arguments: { internal: 'omitted' },
              result: { content: [{ type: 'text', text: 'success' }] }
            }
          ]
        }
      ]
    }
  })
  expect(await page).toEqual({
    cursor: 'older',
    events: [
      { kind: 'turn', text: 'completed' },
      { kind: 'user', text: 'run tests' },
      { kind: 'command', text: 'npm test\ncompleted\nexit 0\ntests passed' },
      { kind: 'files', text: 'completed\nexample.ts' },
      { kind: 'mcp', text: 'demo · read\nsuccess' },
      { kind: 'turn', text: 'inProgress' },
      { kind: 'assistant', text: 'following up' }
    ]
  })
  expect(packets.map((p) => p.method)).toEqual(['initialize', 'initialized', 'thread/read', 'thread/turns/list'])
})

it('rejects mismatched worker checkouts and stops canceled history lookups', async () => {
  const server = fakeServer()
  const page = readCodexHistory(process.cwd(), 'thread', undefined, server.controller.signal)
  server.fromServer({ id: 1, result: {} })
  server.fromServer({ id: 2, result: { thread: { id: 'thread', cwd: '..' } } })
  await expect(page).rejects.toThrow('checkout')
  expect(server.packets.at(-1)?.method).toBe('thread/read')
  const retry = fakeServer()
  const pending = readCodexHistory(process.cwd(), 'thread', undefined, retry.controller.signal)
  retry.controller.abort()
  await expect(pending).rejects.toThrow('Stopped')
  expect(retry.child.kill).toHaveBeenCalledOnce()
})

it('routes tool calls and streamed messages only for the active turn', async () => {
  const { packets, fromServer, done, turn } = start()
  expect(packets.map((p) => p.method)).toEqual(['initialize', 'initialized', 'config/read', 'thread/start'])
  expect(packets[2].params).toMatchObject({ cwd: '/example', includeLayers: false })
  expect(packets[3].params).toMatchObject({ cwd: '/example', sandbox: 'read-only', dynamicTools: [] })
  fromServer({ id: 2, result: { thread: { id: 'thread' } } })
  expect(turn.started).toHaveBeenCalledWith('thread')
  expect(packets.at(-1)).toMatchObject({
    method: 'turn/start',
    params: { threadId: 'thread', input: [{ type: 'text', text: 'Hello' }] }
  })
  fromServer({ id: 3, result: { turn: { id: 'turn' } } })
  const params = { threadId: 'thread', turnId: 'turn', tool: 'vide_list', arguments: {} }
  fromServer({ method: 'item/tool/call', id: 6, params: { ...params, threadId: 'other' } })
  fromServer({ method: 'item/tool/call', id: 7, params })
  await Promise.resolve()
  expect(turn.call).toHaveBeenCalledTimes(1)
  expect(packets.at(-1)).toMatchObject({ id: 7, result: { success: true } })
  fromServer({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'm', delta: 'Hi' } })
  fromServer({ method: 'item/completed', params: { ...params, item: { type: 'agentMessage', id: 'm', text: 'Hi!' } } })
  fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } })
  await done
  expect(vi.mocked(turn.message).mock.calls).toEqual([
    ['m', 'Hi', true],
    ['m', 'Hi!', false]
  ])
})

it('resumes the saved thread and interrupts only its active turn', async () => {
  const { packets, fromServer, done, controller } = start('saved')
  expect(packets.at(-1)).toMatchObject({ method: 'thread/resume', params: { threadId: 'saved' } })
  fromServer({ id: 2, result: { thread: { id: 'saved' } } })
  fromServer({ id: 3, result: { turn: { id: 'running' } } })
  controller.abort()
  await expect(done).rejects.toThrow('Stopped')
  expect(packets.at(-1)).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'saved', turnId: 'running' } })
})

it('surfaces startup failures without silently switching conversations', async () => {
  const { fromServer, done, turn } = start('saved')
  fromServer({ id: 2, error: { message: 'Thread unavailable' } })
  await expect(done).rejects.toThrow('Thread unavailable')
  expect(turn.started).not.toHaveBeenCalled()
})

it('passes non-secret questions through the provider and sends the selected answer to Codex', async () => {
  const { packets, fromServer, done, turn } = start()
  turn.ask = vi.fn(async () => 'Both')
  fromServer({ id: 2, result: { thread: { id: 'thread' } } })
  fromServer({ id: 3, result: { turn: { id: 'turn' } } })
  const params = {
    threadId: 'thread',
    turnId: 'turn',
    questions: [{ id: 'q', question: 'Which view?', options: [{ label: 'Both' }] }]
  }
  fromServer({ method: 'item/tool/requestUserInput', id: 8, params })
  await vi.waitFor(() =>
    expect(packets.at(-1)).toMatchObject({ id: 8, result: { answers: { q: { answers: ['Both'] } } } })
  )
  fromServer({
    method: 'item/tool/requestUserInput',
    id: 9,
    params: { ...params, questions: [{ id: 'secret', isSecret: true }] }
  })
  expect(turn.ask).toHaveBeenCalledTimes(1)
  expect(packets.at(-1)).toMatchObject({ id: 9, result: { answers: {} } })
  fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } })
  await done
})

it('binds steering to a specific turn and leaves the turn alive on rejection', async () => {
  const { turn, packets, fromServer, done } = start()
  let steer!: Parameters<NonNullable<ChatTurn['onSteerReady']>>[0]
  turn.onSteerReady = (fn) => {
    steer = fn
  }
  fromServer({ id: 2, result: { thread: { id: 'thread' } } })
  fromServer({ id: 3, result: { turn: { id: 'active' } } })
  const first = steer('update', [])
  expect(packets.at(-1)).toMatchObject({
    method: 'turn/steer',
    params: { threadId: 'thread', expectedTurnId: 'active', input: [{ type: 'text', text: 'update' }] }
  })
  fromServer({ id: packets.at(-1)?.id, result: { turnId: 'active' } })
  expect(await first).toBe(true)
  const second = steer('late', [])
  fromServer({ id: packets.at(-1)?.id, error: { message: 'Turn changed' } })
  expect(await second).toBe(false)
  fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'active', status: 'completed' } } })
  await done
})

it.each([undefined, 'thread'])(
  'inherits Codex approval settings and handles manual MCP requests on thread %s',
  async (threadId) => {
    const approve = vi.fn(async () => true)
    const mcpActivity = vi.fn()
    const { packets, fromServer, done } = start(
      threadId,
      { approve, mcpActivity },
      {
        approvals_reviewer: 'auto_review',
        approval_policy: 'on-request',
        mcp_servers: { demo: { command: '/local/example', tools: { update: { approval_mode: 'approve' } } } }
      }
    )
    expect(packets.at(-1)?.method).toBe(threadId ? 'thread/resume' : 'thread/start')
    const settings = packets.at(-1)?.params
    expect(settings).toMatchObject({
      sandbox: 'read-only',
      config: { 'features.shell_tool': false, 'features.apps': false }
    })
    if (threadId) expect(settings).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' })
    else {
      expect(settings).not.toHaveProperty('approvalPolicy')
      expect(settings).not.toHaveProperty('approvalsReviewer')
    }
    expect(JSON.stringify(packets)).not.toContain('/local/example')
    expect(settings).not.toHaveProperty('config.mcp_servers')
    fromServer({ id: 2, result: { thread: { id: 'thread' } } })
    fromServer({ id: 3, result: { turn: { id: 'turn' } } })
    const params = {
      threadId: 'thread',
      turnId: 'turn',
      serverName: 'demo',
      mode: 'form',
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'update', tool_params: { title: 'Example' } }
    }
    const method = 'mcpServer/elicitation/request'
    fromServer({
      method: 'item/started',
      params: { threadId: 'thread', turnId: 'turn', item: { type: 'mcpToolCall', server: 'demo', tool: 'update' } }
    })
    expect(mcpActivity).toHaveBeenCalledWith('demo', 'update')
    fromServer({ method, id: 9, params: { ...params, turnId: 'stale' } })
    fromServer({ method, id: 10, params: { ...params, mode: 'url' } })
    expect(packets.at(-1)).toMatchObject({ id: 10, result: { action: 'decline' } })
    expect(approve).not.toHaveBeenCalled()
    fromServer({ method, id: 11, params })
    await vi.waitFor(() =>
      expect(packets.at(-1)).toMatchObject({ id: 11, result: { action: 'accept', content: {}, _meta: null } })
    )
    expect(approve).toHaveBeenCalledWith(
      expect.stringContaining('demo · update'),
      expect.stringContaining('Example'),
      expect.any(AbortSignal)
    )
    approve.mockResolvedValueOnce(false)
    fromServer({ method, id: 12, params })
    await vi.waitFor(() =>
      expect(packets.at(-1)).toMatchObject({ id: 12, result: { action: 'decline', content: null } })
    )
    fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } })
    await done
  }
)

it('routes startup failures and recovery separately from MCP calls without exposing server errors', async () => {
  const mcpActivity = vi.fn()
  const mcpStatus = vi.fn()
  const { fromServer, done } = start(undefined, { mcpActivity, mcpStatus })
  fromServer({ id: 2, result: { thread: { id: 'thread' } } })
  const method = 'mcpServer/startupStatus/updated'
  const params = { threadId: 'thread', name: 'demo', status: 'failed', error: 'private connection details' }
  fromServer({ method, params: { ...params, threadId: 'unrelated' } })
  fromServer({ method, params })
  fromServer({ method, params: { ...params, failureReason: 'reauthenticationRequired' } })
  fromServer({ method, params: { ...params, status: 'ready' } })
  expect(mcpStatus.mock.calls).toEqual([['demo', 'unavailable'], ['demo', 'sign-in'], ['demo']])
  expect(mcpActivity).not.toHaveBeenCalled()
  fromServer({ id: 3, result: { turn: { id: 'turn' } } })
  fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } })
  await done
})

it('registers worker and link actions as direct tools and only serves the active turn', async () => {
  const tools = ['vide_start', 'vide_send', 'vide_link'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object' }
  }))
  const { packets, fromServer, done, turn } = start(undefined, { tools })
  expect(packets.at(-1)?.params).toMatchObject({ dynamicTools: tools })
  expect(packets.at(-1)?.params).not.toHaveProperty('config.mcp_servers')
  fromServer({ id: 2, result: { thread: { id: 'thread' } } })
  const params = { threadId: 'thread', turnId: 'turn', tool: 'vide_start', arguments: { name: 'fix' } }
  fromServer({ id: 6, method: 'item/tool/call', params })
  fromServer({ id: 3, result: { turn: { id: 'turn' } } })
  fromServer({ id: 7, method: 'item/tool/call', params: { ...params, turnId: 'old' } })
  expect(turn.call).not.toHaveBeenCalled()
  fromServer({ id: 8, method: 'item/tool/call', params })
  expect(turn.call).toHaveBeenCalledWith(params.tool, params.arguments)
  fromServer({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } })
  await done
})

it('disables configured servers for summaries and leaves worker settings alone', async () => {
  const servers = { demo: { command: '/local/example' }, strict: { default_tools_approval_mode: 'prompt' } }
  const summary = start('saved', { mcp: false }, { mcp_servers: servers })
  expect(summary.packets[2]).toMatchObject({ method: 'config/read', params: { cwd: '/example', includeLayers: false } })
  expect(JSON.stringify(summary.packets)).not.toContain('/local/example')
  expect(summary.packets.at(-1)?.params).toMatchObject({
    config: { mcp_servers: { demo: { enabled: false }, strict: { enabled: false } } }
  })
  summary.controller.abort()
  await expect(summary.done).rejects.toThrow('Stopped')
  const worker = start(undefined, { worker: true, mcp: undefined })
  expect(worker.packets.map((p) => p.method)).toEqual(['initialize', 'initialized', 'thread/start'])
  expect(worker.packets.at(-1)?.params).toMatchObject({
    sandbox: 'workspace-write',
    config: { 'features.shell_tool': true }
  })
  expect(worker.packets.at(-1)?.params).not.toHaveProperty('config.mcp_servers')
  worker.controller.abort()
  await expect(worker.done).rejects.toThrow('Stopped')
})

it('rejects a malformed thread response before starting a turn', async () => {
  const { fromServer, done, turn } = start()
  fromServer({ id: 2, result: { thread: { id: 123 } } })
  await expect(done).rejects.toThrow()
  expect(turn.started).not.toHaveBeenCalled()
})

it('declines malformed command prompts', async () => {
  const approve = vi.fn()
  const { fromServer, done, packets } = start(undefined, { worker: true, approve })
  fromServer({ id: 2, result: { thread: { id: 't' } } })
  fromServer({ id: 3, result: { turn: { id: 'a' } } })
  fromServer({
    method: 'item/commandExecution/requestApproval',
    id: 10,
    params: { threadId: 't', turnId: 'a', command: ['invalid'] }
  })
  expect(packets.at(-1)).toMatchObject({ id: 10, result: { decision: 'decline' } })
  expect(approve).not.toHaveBeenCalled()
  fromServer({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'a', status: 'completed' } } })
  await done
})

it('offers one-time approval alongside structured choices without accepting an amendment', async () => {
  const approve = vi.fn(async () => true)
  const { fromServer, done, packets } = start(undefined, { worker: true, approve })
  fromServer({ id: 2, result: { thread: { id: 't' } } })
  fromServer({ id: 3, result: { turn: { id: 'a' } } })
  const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['ls'] } }
  const request = (id: number, availableDecisions: unknown[]) =>
    fromServer({
      method: 'item/commandExecution/requestApproval',
      id,
      params: { threadId: 't', turnId: 'a', command: 'ls', availableDecisions }
    })
  request(10, [amendment, 'decline'])
  expect(packets.at(-1)).toMatchObject({ id: 10, result: { decision: 'decline' } })
  expect(approve).not.toHaveBeenCalled()
  request(11, ['accept', amendment, 'decline'])
  await vi.waitFor(() => expect(packets.at(-1)).toMatchObject({ id: 11, result: { decision: 'accept' } }))
  expect(approve).toHaveBeenCalledOnce()
  fromServer({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'a', status: 'completed' } } })
  await done
})

it('rejects a matching Codex ID from a different checkout before handoff', async () => {
  const { fromServer } = fakeServer()
  const handoff = readConversation(process.cwd(), 'thread')
  fromServer({ id: 1, result: {} })
  fromServer({ id: 2, result: { thread: { id: 'thread', cwd: process.cwd() + '/src', turns: [] } } })
  await expect(handoff).rejects.toThrow()
})
