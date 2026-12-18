import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { decodePtyFrame } from '../shared/ptyFrame'
import { DESKTOP, registerClient, unregisterClient } from './clients'
import { request } from './litemux'
import {
  attachPty,
  detachAll,
  monitorTerminalExits,
  nativeBinary,
  sessionName,
  spawnPty,
  viewPty,
  writePty
} from './pty'
import { runtimeStateFile } from './runtime'
import { configureRemote, openRemoteClient } from './web'

const mock = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir, getAppPath: () => process.cwd(), isPackaged: false } }))

it.runIf(process.platform !== 'win32' && existsSync(nativeBinary('litemux'))).each([undefined, 'browser'])(
  'answers terminal queries before the remote tab opens (viewer %s)',
  async (deviceId) => {
    const cwd = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide-remote-'))))
    const info = runtimeStateFile(join(cwd, 'litemux'))
    const id = randomUUID()
    const shell = join(cwd, 'test-agent')
    // Ask for the cursor position after spawn completes. The agent cannot
    // draw its first screen until it receives the six-byte ESC[1;1R reply.
    writeFileSync(
      shell,
      `#!/bin/sh
stty raw -echo
while [ ! -f start ]; do sleep 0.01; done
printf '\\033[6n'
dd bs=1 count=6 of=reply 2>/dev/null
printf 'ready'
touch drawn
exec /bin/cat
`,
      { mode: 0o755 }
    )
    let local = '',
      remote = ''
    registerClient(DESKTOP, (ch, payload) => {
      if (ch === 'pty:data') local += (payload as { data: string }).data
    })
    configureRemote({
      blocked: new Set(),
      invoke: (ch, _, client) =>
        ch === 'terminal:spawn' ? spawnPty(client, id, shell, '', cwd, 'shell') : attachPty(client, id, 'shell'),
      send: (_, __, client) => viewPty(client, id)
    })
    const peer = openRemoteClient((msg) => {
      if (msg instanceof Uint8Array) remote += new TextDecoder().decode(decodePtyFrame(msg)!.data)
    }, deviceId)
    try {
      await peer.receive({ t: 'invoke', id: 1, ch: 'terminal:spawn' })
      writeFileSync(join(cwd, 'start'), '')
      await vi.waitFor(() => expect(existsSync(join(cwd, 'drawn'))).toBe(true), { timeout: 3000 })
      await attachPty(DESKTOP, id, 'shell')
      await peer.receive({ t: 'send', ch: 'pty:view', arg: { agentId: id } })
      await peer.receive({ t: 'invoke', id: 2, ch: 'terminal:attach' })
      await vi.waitFor(() => {
        expect(local).toContain('ready')
        expect(remote).toContain('ready')
      })
    } finally {
      peer.close()
      unregisterClient(DESKTOP)
      detachAll()
      await request(info, { op: 'kill', name: sessionName(id) }).catch(() => {})
      await vi.waitFor(() => expect(existsSync(info)).toBe(false))
      rmSync(cwd, { recursive: true, force: true })
    }
  },
  20000
)

it.runIf(process.platform !== 'win32' && existsSync(nativeBinary('litemux')))(
  'cleans up a naturally exited last shell while litemux shuts down',
  async () => {
    const cwd = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide-exit-'))))
    const info = runtimeStateFile(join(cwd, 'litemux'))
    const id = randomUUID()
    const shell = join(cwd, 'test-shell')
    writeFileSync(shell, '#!/bin/sh\nread line\nexit 0\n', { mode: 0o755 })
    const { updateState, loadState } = await import('./state')
    const { forgetExitedMain } = await import('./services/terminals')
    updateState((s) => ({
      ...s,
      projects: [{ id: 'p', name: 'project', rootPath: cwd, createdAt: 0 }],
      workspaces: [{ id: 'w', projectId: 'p', kind: 'main', name: 'Main', path: cwd, createdAt: 0 }],
      agents: [{ id, cwd, kindId: 'shell', workspaceId: 'w' }]
    }))
    monitorTerminalExits(forgetExitedMain)
    const cleanup = new Promise<void>((resolve) => {
      registerClient(DESKTOP, (channel) => {
        if (channel === 'state:changed') resolve()
      })
    })
    try {
      await spawnPty(DESKTOP, id, shell, '', cwd, 'shell')
      writePty(DESKTOP, id, 'done\r')
      await cleanup
      expect(loadState().agents).toEqual([])
    } finally {
      unregisterClient(DESKTOP)
      detachAll()
      if (existsSync(info)) await request(info, { op: 'kill', name: sessionName(id) }).catch(() => {})
      await vi.waitFor(() => expect(existsSync(info)).toBe(false))
      rmSync(cwd, { recursive: true, force: true })
    }
  }
)
