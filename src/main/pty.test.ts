import { beforeEach, describe, expect, it, vi } from 'vitest'

const resizes: [number, number][] = []
const attached: { emit: (data: string) => void; killed: boolean }[] = []

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getAppPath: () => '/tmp', isPackaged: false } }))
vi.mock('./litemux', () => ({
  ensureServer: vi.fn(async () => {}),
  request: vi.fn(async () => ({})),
  listSessions: vi.fn(async () => []),
  attach: vi.fn(async () => {
    const conn = { emit: (_: string) => {}, killed: false }
    attached.push(conn)
    return {
      write: () => {},
      resize: (cols: number, rows: number) => resizes.push([cols, rows]),
      kill: () => {
        conn.killed = true
      },
      onData: (listener: (data: string) => void) => {
        conn.emit = listener
      },
      onExit: () => {}
    }
  })
}))

const {
  attachPty,
  killPty,
  detachAll,
  detachClient,
  liveCount,
  resizePty,
  sessionName,
  smallestSize,
  spawnPty,
  startTitlePoller,
  viewPty,
  writePty
} = await import('./pty')
const { registerClient, unregisterClient } = await import('./clients')
const { listSessions, request } = await import('./litemux')

it('preserves Codex waiting status across polling, reattachment and menu keys', async () => {
  const session = {
    name: sessionName('question', 'codex', '/tmp'),
    pid: 1,
    title: '⚡ Working',
    reply: '',
    replyAt: 0,
    state: 'busy:request_user_input'
  }
  const received: string[] = []
  vi.useFakeTimers()
  vi.mocked(listSessions).mockResolvedValue([session])
  registerClient('status-test', (ch, payload) => {
    if (ch === 'pty:state') received.push((payload as { state: string }).state)
  })
  try {
    await spawnPty('status-test', 'question', '/bin/sh', '', '/tmp', 'codex')
    const save = vi.fn()
    startTitlePoller(save)
    await vi.advanceTimersByTimeAsync(1000)
    expect(received).toEqual(['waiting'])
    expect(save).toHaveBeenCalledWith(new Map([['question', 'Working']]))
    detachClient('status-test')
    await attachPty('status-test', 'question', 'codex', '/tmp')
    writePty('status-test', 'question', '\r')
    writePty('status-test', 'question', '\x1b')
    expect(received).toEqual(['waiting', 'waiting'])
    session.state = 'busy'
    await vi.advanceTimersByTimeAsync(1000)
    session.state = 'idle'
    await vi.advanceTimersByTimeAsync(1000)
    expect(received.slice(2)).toEqual(['busy', 'idle'])
  } finally {
    detachAll()
    unregisterClient('status-test')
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

  it('sizes each terminal to the clients viewing it', async () => {
    await spawnPty('desktop', 'a', '/bin/sh', '', '/tmp', 'shell')
    await spawnPty('phone', 'a', '/bin/sh', '', '/tmp', 'shell')
    viewPty('desktop', 'a')
    resizePty('desktop', 'a', 120, 40)
    resizePty('phone', 'a', 45, 30)
    expect(resizes.at(-1)).toEqual([120, 40])
    viewPty('phone', 'a')
    expect(resizes.at(-1)).toEqual([45, 30])
    viewPty('phone', null)
    expect(resizes.at(-1)).toEqual([120, 40])
    viewPty('phone', 'a')
    detachClient('phone')
    expect(resizes.at(-1)).toEqual([120, 40])
  })

  it('leaves the size alone when nobody is viewing', async () => {
    await spawnPty('phone', 'a', '/bin/sh', '', '/tmp', 'shell')
    resizePty('phone', 'a', 45, 30)
    expect(resizes).toEqual([])
  })

  it('withholds output from web clients until they view the terminal, then redraws', async () => {
    const received: string[] = []
    registerClient('web-1', (ch, payload) => ch === 'pty:data' && received.push((payload as { data: string }).data))
    await spawnPty('web-1', 'a', '/bin/sh', '', '/tmp', 'shell')
    attached[0].emit('hidden output')
    expect(received).toEqual([])
    viewPty('web-1', 'a')
    await vi.waitFor(() => expect(attached[0]?.killed).toBe(true))
    expect(attached).toHaveLength(2)
    attached[1].emit('\x1bc snapshot')
    expect(received).toEqual(['\x1bc snapshot'])
  })

  it('replays a quiet terminal into a new renderer without replacing the host or a cached view', async () => {
    const received: string[] = []
    registerClient('remote', (ch, payload) => {
      if (ch === 'pty:data') received.push((payload as { data: string }).data)
    })
    try {
      await spawnPty('desktop', 'a', '/bin/sh', '', '/tmp', 'shell')
      viewPty('remote', 'a', true)
      await spawnPty('remote', 'a', '/bin/sh', '', '/tmp', 'shell')
      resizePty('remote', 'a', 100, 25)
      viewPty('remote', null)
      viewPty('remote', 'a')
      expect(attached).toHaveLength(2)
      viewPty('remote', null)
      viewPty('remote', 'a', true)
      await vi.waitFor(() => expect(attached[1].killed).toBe(true))
      expect(attached[0].killed).toBe(false)
      attached[1].emit('old')
      attached[2].emit('\x1bc snapshot')
      expect(received).toEqual(['\x1bc snapshot'])
      expect(liveCount()).toBe(1)
    } finally {
      unregisterClient('remote')
    }
  })

  it('drops a pending replay if the remote client has disconnected', async () => {
    await spawnPty('remote', 'a', '/bin/sh', '', '/tmp', 'shell')
    viewPty('remote', 'a', true)
    detachClient('remote')
    await vi.waitFor(() => expect(attached[1].killed).toBe(true))
    expect(liveCount()).toBe(0)
  })

  it('always streams to the desktop', async () => {
    const received: string[] = []
    registerClient('desktop', (ch, payload) => ch === 'pty:data' && received.push((payload as { data: string }).data))
    await spawnPty('desktop', 'a', '/bin/sh', '', '/tmp', 'shell')
    attached[0].emit('live')
    expect(received).toEqual(['live'])
  })
})

it('uses the full session name to close an unattached terminal', async () => {
  const agent = { id: 'unseen-id', kindId: 'shell', cwd: '/tmp/task' }
  await killPty(agent)
  expect(request).toHaveBeenLastCalledWith(expect.any(String), {
    op: 'kill',
    name: sessionName(agent.id, agent.kindId, agent.cwd)
  })
})

it('propagates a failed session lookup instead of forgetting the terminal', async () => {
  vi.mocked(listSessions).mockRejectedValueOnce(new Error('timeout'))
  await expect(attachPty('desktop', 'a', 'shell', '/tmp')).rejects.toThrow('timeout')
})
