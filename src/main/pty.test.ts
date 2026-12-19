import { tmpdir } from 'os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const resizes: [number, number][] = []
const attached: {
  lost: () => void
  emit: (data: string) => void
  exit: (event: { exitCode: number }) => void
  detached: boolean
}[] = []

vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), getAppPath: () => '/tmp', isPackaged: false } }))
vi.mock('./litemux', () => ({
  ensureServer: vi.fn(async () => {}),
  request: vi.fn(async () => ({})),
  listSessions: vi.fn(async () => []),
  attach: vi.fn(async () => {
    const conn = { lost: () => {}, emit: (_: string) => {}, exit: (_: { exitCode: number }) => {}, detached: false }
    attached.push(conn)
    return {
      write: () => {},
      resize: (cols: number, rows: number) => resizes.push([cols, rows]),
      detach: () => {
        conn.detached = true
      },
      onData: (listener: (data: string) => void) => {
        conn.emit = listener
      },
      onDisconnect: (listener: () => void) => {
        conn.lost = listener
      },
      onExit: (listener: typeof conn.exit) => {
        conn.exit = listener
      }
    }
  })
}))

const {
  attachPty,
  describeWorker,
  killPty,
  detachAll,
  detachClient,
  liveCount,
  resizePty,
  inspectSessions,
  sessionName,
  smallestSize,
  spawnPty,
  startTitlePoller,
  syncPtyMetadata,
  markInterrupted,
  viewPty,
  writePty
} = await import('./pty')
const { registerClient, unregisterClient } = await import('./clients')
const { attach, ensureServer, listSessions, request } = await import('./litemux')

it.each(['./', process.cwd() + '/package.json', process.cwd() + '/missing-' + crypto.randomUUID()])(
  'refuses invalid terminal directories before starting litemux (%s)',
  async (cwd) => {
    vi.mocked(request).mockClear()
    vi.mocked(ensureServer).mockClear()
    await expect(spawnPty('desktop', 'invalid', '/bin/sh', '', cwd, 'shell')).rejects.toThrow('Workspace directory')
    expect(ensureServer).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  }
)

it('replays a failed resume without a live attachment until closed', async () => {
  const send = vi.fn()
  registerClient('web-replay', send)
  try {
    markInterrupted('failed')
    send.mockClear()
    syncPtyMetadata('web-replay')
    expect(send).toHaveBeenCalledWith('pty:exit', { agentId: 'failed', exitCode: -1, resumable: true })
    await killPty({ id: 'failed', kindId: 'codex', cwd: '/tmp' })
    send.mockClear()
    syncPtyMetadata('web-replay')
    expect(send).not.toHaveBeenCalled()
  } finally {
    unregisterClient('web-replay')
  }
})

it('preserves Codex waiting status across polling, reattachment and menu keys', async () => {
  const session = {
    name: sessionName('question'),
    pid: 1,
    title: '⚡ Working',
    reply: '',
    replyAt: 0,
    state: 'busy:request_user_input'
  }
  const received: string[] = []
  vi.useFakeTimers()
  vi.mocked(listSessions).mockResolvedValue([session])
  registerClient('desktop', (ch, payload) => {
    if (ch === 'pty:state') received.push((payload as { state: string }).state)
  })
  try {
    await spawnPty('desktop', 'question', '/bin/sh', '', process.cwd(), 'codex')
    const save = vi.fn()
    startTitlePoller(save)
    await vi.advanceTimersByTimeAsync(1000)
    expect(received).toEqual(['waiting'])
    expect(save).toHaveBeenCalledWith(new Map([['question', 'Working']]))
    const viewer = vi.fn()
    registerClient('web-phone', viewer)
    syncPtyMetadata('web-phone')
    expect(viewer).toHaveBeenCalledWith('pty:title', { agentId: 'question', title: 'Working' })
    expect(viewer).toHaveBeenCalledWith('pty:state', { agentId: 'question', state: 'waiting', activity: null })
    expect(attached).toHaveLength(1)
    detachClient('desktop')
    await attachPty('desktop', 'question', 'codex')
    writePty('desktop', 'question', '\r')
    writePty('desktop', 'question', '\x1b')
    expect(received).toEqual(['waiting', 'waiting'])
    session.state = 'busy'
    await vi.advanceTimersByTimeAsync(1000)
    expect(viewer).toHaveBeenLastCalledWith('pty:state', expect.objectContaining({ state: 'busy' }))
    session.state = 'idle'
    session.title = 'Updated'
    session.reply = 'Done'
    session.replyAt = 123
    await vi.advanceTimersByTimeAsync(1000)
    expect(received.slice(2)).toEqual(['busy', 'idle'])
    expect(viewer).toHaveBeenCalledWith('pty:title', { agentId: 'question', title: 'Updated' })
    expect(viewer).toHaveBeenCalledWith('pty:state', { agentId: 'question', state: 'idle', activity: null })
    expect(viewer).toHaveBeenCalledWith('pty:reply', { agentId: 'question', text: 'Done', at: 123 })
    attached.at(-1)!.emit('private screen bytes')
    expect(viewer).not.toHaveBeenCalledWith('pty:data', expect.anything())
    viewer.mockClear()
    syncPtyMetadata('web-phone')
    expect(viewer).toHaveBeenCalledWith('pty:reply', { agentId: 'question', text: 'Done', at: 123 })

    session.reply = '```ts\nconst two = 2\n```'
    session.replyAt = 456
    await vi.advanceTimersByTimeAsync(1000)
    expect(describeWorker({ id: 'question', kindId: 'codex', workspaceId: 'main', cwd: '/tmp' })).toMatchObject({
      state: 'idle',
      reply: '',
      replyAt: 456
    })
    expect(viewer).toHaveBeenCalledWith('pty:reply', { agentId: 'question', text: '', at: 456 })

    viewPty('web-phone', 'question')
    await attachPty('web-phone', 'question', 'codex')
    await vi.advanceTimersByTimeAsync(950)
    attached.at(-1)!.lost()
    viewer.mockClear()
    session.state = 'waiting'
    await vi.advanceTimersByTimeAsync(50)
    expect(received.at(-1)).toBe('waiting')
    writePty('desktop', 'question', '\r')
    expect(received.at(-1)).toBe('busy')
    expect(viewer).not.toHaveBeenCalledWith('pty:state', expect.anything())
    await vi.advanceTimersByTimeAsync(50)
    expect(viewer).toHaveBeenCalledWith('pty:state', expect.objectContaining({ state: 'busy' }))
  } finally {
    detachAll()
    unregisterClient('desktop')
    unregisterClient('web-phone')
    vi.mocked(listSessions).mockReset()
    vi.useRealTimers()
  }
})

describe('pty sizing', () => {
  beforeEach(() => {
    detachAll()
    resizes.length = 0
    attached.length = 0
  })

  it('takes the smallest box across sizes', () => {
    expect(
      smallestSize([
        { cols: 120, rows: 30 },
        { cols: 45, rows: 40 }
      ])
    ).toEqual({ cols: 45, rows: 30 })
    expect(smallestSize([])).toBeNull()
  })

  async function openPhone() {
    viewPty('phone', 'a')
    await attachPty('phone', 'a', 'shell')
  }

  it('sizes each terminal to the clients viewing it', async () => {
    await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
    viewPty('desktop', 'a')
    resizePty('desktop', 'a', 120, 40)
    expect(resizes.at(-1)).toEqual([120, 40])
    await openPhone()
    resizePty('phone', 'a', 45, 30)
    expect(resizes.at(-1)).toEqual([45, 30])
    viewPty('phone', null)
    expect(resizes.at(-1)).toEqual([120, 40])
    await openPhone()
    resizePty('phone', 'a', 45, 30)
    detachClient('phone')
    expect(resizes.at(-1)).toEqual([120, 40])
  })

  it('leaves the size alone when nobody is viewing', async () => {
    await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
    resizePty('desktop', 'a', 45, 30)
    expect(resizes).toEqual([])
  })

  it('only subscribes a remote terminal while visible and replays when reopened', async () => {
    const received: string[] = []
    registerClient('phone', (ch, payload) => {
      if (ch === 'pty:data') received.push((payload as { data: string }).data)
    })
    try {
      await spawnPty('phone', 'a', '/bin/sh', '', process.cwd(), 'shell')
      expect(attached).toHaveLength(0)
      await openPhone()
      attached[0].emit('live')
      viewPty('phone', null)
      expect(attached[0].detached).toBe(true)
      attached[0].emit('old')
      await openPhone()
      attached[1].emit('\x1bc snapshot')
      expect(received).toEqual(['live', '\x1bc snapshot'])
    } finally {
      unregisterClient('phone')
    }
  })

  it('keeps desktop attachment loss out of a sidebar-only viewer snapshot', async () => {
    const viewer = vi.fn()
    registerClient('phone', viewer)
    try {
      await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
      attached[0].lost()
      syncPtyMetadata('phone')
      expect(viewer).toHaveBeenCalledExactlyOnceWith('pty:state', { agentId: 'a', state: 'idle', activity: null })
    } finally {
      detachAll()
      unregisterClient('phone')
    }
  })

  it('does not report a lost connection when metadata sync overlaps the initial attach', async () => {
    const send = vi.fn()
    registerClient('phone', send)
    try {
      const opening = openPhone()
      syncPtyMetadata('phone')
      expect(send).not.toHaveBeenCalledWith('pty:state', expect.anything())
      await opening
      expect(send).toHaveBeenLastCalledWith('pty:state', { agentId: 'a', state: 'idle', activity: null })
    } finally {
      detachAll()
      unregisterClient('phone')
    }
  })

  it('replays the viewer connection status when switching tabs during backoff', async () => {
    const send = vi.fn()
    registerClient('phone', send)
    try {
      await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
      await openPhone()
      attached.at(-1)!.lost()
      syncPtyMetadata('phone')
      expect(send).toHaveBeenLastCalledWith('pty:state', expect.objectContaining({ state: 'disconnected' }))
      viewPty('phone', null)
      expect(send).toHaveBeenLastCalledWith('pty:state', { agentId: 'a', state: 'idle', activity: null })
      send.mockClear()
      await openPhone()
      expect(send).toHaveBeenLastCalledWith('pty:state', expect.objectContaining({ state: 'idle' }))
    } finally {
      detachAll()
      unregisterClient('phone')
    }
  })

  it('does not attach a remote terminal after disconnect', async () => {
    const pending = openPhone()
    detachClient('phone')
    await pending
    expect(liveCount()).toBe(0)
  })

  it.each([0, 150])('honors a clean viewer exit during desktop recovery after %i ms', async (delay) => {
    const id = crypto.randomUUID()
    const { rememberConversation, conversationId, forgetConversation } = await import('./resume')
    const { litemuxInfo } = await import('./terminalSessions')
    const info = litemuxInfo()
    const desktop = vi.fn()
    vi.useFakeTimers()
    registerClient('desktop', desktop)
    try {
      vi.mocked(listSessions).mockReset().mockResolvedValue([])
      await spawnPty('desktop', id, '/bin/sh', '', process.cwd(), 'codex')
      rememberConversation(info, id, crypto.randomUUID())
      viewPty('phone', id)
      await attachPty('phone', id, 'codex')
      attached[0].lost()
      await vi.advanceTimersByTimeAsync(delay)
      expect(desktop).not.toHaveBeenCalledWith('pty:exit', expect.anything())
      attached[1].exit({ exitCode: 0 })
      await vi.advanceTimersByTimeAsync(6000)
      expect(desktop.mock.calls.filter(([ch]) => ch === 'pty:exit')).toEqual([
        ['pty:exit', { agentId: id, exitCode: 0, resumable: false }]
      ])
      expect(conversationId(info, id)).toBeNull()
      expect(liveCount()).toBe(0)
    } finally {
      forgetConversation(info, id)
      detachAll()
      unregisterClient('desktop')
      vi.useRealTimers()
    }
  })

  it('reports the host exit once and restores it for a viewer without reopening the shell', async () => {
    const viewer = vi.fn()
    registerClient('phone', viewer)
    try {
      await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
      await openPhone()
      viewer.mockClear()
      attached[0].exit({ exitCode: 0 })
      attached[1].exit({ exitCode: 0 })
      expect(viewer).toHaveBeenCalledExactlyOnceWith('pty:exit', { agentId: 'a', exitCode: 0, resumable: false })
      viewer.mockClear()
      viewPty('phone', null)
      syncPtyMetadata('phone')
      expect(viewer).toHaveBeenCalledExactlyOnceWith('pty:exit', { agentId: 'a', exitCode: 0, resumable: false })
      expect(liveCount()).toBe(0)
    } finally {
      unregisterClient('phone')
    }
  })

  it('always streams to the desktop', async () => {
    const received: string[] = []
    registerClient('desktop', (ch, payload) => ch === 'pty:data' && received.push((payload as { data: string }).data))
    await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
    attached[0].emit('live')
    expect(received).toEqual(['live'])
  })
})

it('uses full UUIDs, refusing old live sessions before cleanup', async () => {
  const one = sessionName('abcdef01-0000-4000-8000-000000000001')
  const two = sessionName('abcdef02-0000-4000-8000-000000000001')
  expect(one).not.toBe(two)
  const session = { pid: 1, title: '', reply: '', replyAt: 0, state: 'idle' }
  vi.mocked(listSessions)
    .mockReset()
    .mockResolvedValueOnce([
      { ...session, name: one },
      { ...session, name: two }
    ])
    .mockResolvedValueOnce([{ ...session, name: 'vide-shell-dir-abcdef' }])
  expect(await inspectSessions()).toEqual(new Set([one, two]))
  await expect(inspectSessions()).rejects.toThrow('previous version')
})

it('recovers EOF without an exit or kill and cancels recovery on detach', async () => {
  detachAll()
  const send = vi.fn()
  registerClient('desktop', send)
  vi.useFakeTimers()
  try {
    vi.mocked(request).mockClear()
    vi.mocked(listSessions)
      .mockReset()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue([{ name: sessionName('a'), pid: 1, title: '', reply: '', replyAt: 0, state: 'idle' }])
    await spawnPty('desktop', 'a', '/bin/sh', '', process.cwd(), 'shell')
    attached.at(-1)!.lost()
    expect(send).toHaveBeenCalledWith('pty:state', expect.objectContaining({ state: 'disconnected' }))
    await vi.advanceTimersByTimeAsync(350)
    attached.at(-1)!.emit('again')
    expect(send).toHaveBeenCalledWith('pty:data', { agentId: 'a', data: 'again' })
    expect(send).not.toHaveBeenCalledWith('pty:exit', expect.anything())
    expect(request).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ op: 'kill' }))
    attached.at(-1)!.lost()
    detachAll()
    await vi.advanceTimersByTimeAsync(5000)
    expect(listSessions).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    unregisterClient('desktop')
    detachAll()
  }
})

it('confirms that the server exited after losing the last terminal and stops retrying', async () => {
  detachAll()
  vi.useFakeTimers()
  const send = vi.fn()
  registerClient('desktop', send)
  try {
    vi.mocked(listSessions)
      .mockReset()
      .mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }))
    await spawnPty('desktop', 'last', '/bin/sh', '', process.cwd(), 'shell')
    attached.at(-1)!.lost()
    await vi.advanceTimersByTimeAsync(150)
    expect(send).not.toHaveBeenCalledWith('pty:exit', expect.anything())
    await vi.advanceTimersByTimeAsync(6000)
    expect(send).toHaveBeenCalledWith('pty:exit', expect.objectContaining({ agentId: 'last', exitCode: -1 }))
    expect(listSessions).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    detachAll()
    unregisterClient('desktop')
  }
})

it('rejects submissions across a changed attachment', async () => {
  const { TerminalAttachment } = await import('./terminalAttachment')
  const conn = new TerminalAttachment('info', 'name', { data: vi.fn(), exit: vi.fn(), connected: vi.fn() })
  vi.useFakeTimers()
  try {
    vi.mocked(listSessions)
      .mockReset()
      .mockResolvedValue([{ name: 'name', pid: 1, title: '', reply: '', replyAt: 0, state: 'idle' }])
    await conn.connect()
    const submit = conn.writer()
    submit('paste')
    attached.at(-1)!.lost()
    expect(() => submit('paste')).toThrow('disconnected')
    await vi.advanceTimersByTimeAsync(200)
    expect(conn.connected).toBe(true)
    expect(() => submit('enter')).toThrow('disconnected')
  } finally {
    conn.detach()
    vi.useRealTimers()
  }
})

it('uses the full session name to close an unattached terminal', async () => {
  const agent = { id: 'unseen-id', kindId: 'shell', cwd: '/tmp/task' }
  await killPty(agent)
  expect(request).toHaveBeenLastCalledWith(expect.any(String), {
    op: 'kill',
    name: sessionName(agent.id)
  })
})

it('attaches dozens of tabs with one inventory read and retains tabs after a timeout', async () => {
  detachAll()
  const names = Array.from({ length: 48 }, () => crypto.randomUUID())
  vi.mocked(listSessions)
    .mockReset()
    .mockResolvedValue(
      names.map((id) => ({ name: sessionName(id), pid: 1, title: '', reply: '', replyAt: 0, state: 'idle' }))
    )
  const inventory = await inspectSessions()
  expect(inventory.size).toBe(names.length)
  await Promise.all(names.map((id) => attachPty('desktop', id, 'shell')))
  expect(listSessions).toHaveBeenCalledOnce()
  vi.mocked(attach)
    .mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'SESSION_MISSING' }))
    .mockRejectedValueOnce(new Error('timeout'))
  expect(await attachPty('desktop', 'missing', 'shell')).toBe(false)
  expect(await attachPty('desktop', 'retry', 'shell')).toBe(true)
  detachAll()
})

it('reconciles a closed litemux connection only when the session is gone', async () => {
  const agent = { id: 'exit-id', kindId: 'shell', cwd: '/tmp/task' }
  const reset = Object.assign(new Error('closed'), { code: 'ECONNRESET' })
  vi.mocked(request).mockRejectedValueOnce(reset)
  vi.mocked(listSessions).mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }))
  await expect(killPty(agent)).resolves.toBeUndefined()
  vi.mocked(request).mockRejectedValueOnce(reset)
  vi.mocked(listSessions).mockResolvedValueOnce([
    {
      name: sessionName(agent.id),
      pid: 1,
      title: '',
      reply: '',
      replyAt: 0,
      state: ''
    }
  ])
  await expect(killPty(agent)).rejects.toThrow('closed')
  vi.mocked(request).mockRejectedValueOnce(new Error('timeout'))
  await expect(killPty(agent)).rejects.toThrow('timeout')
})
