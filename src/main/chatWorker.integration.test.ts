import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { request } from './litemux'
import { attachPty, detachAll, nativeBinary, sendWorkerMessage, sessionName, spawnPty } from './pty'
import { runtimeStateFile } from './runtime'

const mock = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir, getAppPath: () => process.cwd(), isPackaged: false } }))

it.runIf(process.platform !== 'win32' && existsSync(nativeBinary('litemux')))(
  'launches a chat worker with a literal task and follows up only while idle',
  async () => {
    const dir = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide worker-'))))
    const info = runtimeStateFile(join(dir, 'litemux'))
    const agent = { id: randomUUID(), kindId: 'codex', cwd: dir, workspaceId: 'w' }
    const name = sessionName(agent.id, agent.kindId, dir)
    const prompt = "Check 'sidebar' with spaces\nand $HOME"
    writeFileSync(
      join(dir, 'codex'),
      `#!/bin/sh
printf '%s' "$3" > prompt
printf '%s' '${randomUUID()}' > "$VIDE_RESUME_FILE"
exec /bin/cat > followup
`,
      { mode: 0o755 }
    )
    vi.stubEnv('PATH', dir + ':/usr/bin:/bin')
    try {
      await spawnPty('desktop', agent.id, '/bin/sh', 'codex --no-daemon', dir, 'codex', prompt)
      await vi.waitFor(() => expect(readFileSync(join(dir, 'prompt'), 'utf8')).toBe(prompt))
      expect(await attachPty('desktop', agent.id, 'codex', dir)).toBe(true)
      await request(info, { op: 'state', name, value: 'waiting' })
      await expect(sendWorkerMessage(agent, 'hello')).rejects.toThrow('No idle')
      await request(info, { op: 'state', name, value: 'idle' })
      await sendWorkerMessage(agent, 'hello')
      await vi.waitFor(() => expect(readFileSync(join(dir, 'followup'), 'utf8')).toContain('hello'))
    } finally {
      vi.unstubAllEnvs()
      detachAll()
      await request(info, { op: 'kill', name }).catch(() => {})
      await vi.waitFor(() => expect(existsSync(info)).toBe(false))
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20000
)

it.runIf(process.platform !== 'win32' && existsSync(nativeBinary('litemux')))(
  'checks terminal idleness again after reading history and resumes the same Codex ID',
  async () => {
    const { takeIdleCodex, resumeCodexPty } = await import('./pty')
    const dir = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide-switch-'))))
    const info = runtimeStateFile(join(dir, 'litemux'))
    const agent = { id: randomUUID(), kindId: 'codex', cwd: dir, workspaceId: 'w' }
    const name = sessionName(agent.id, agent.kindId, dir)
    const threadId = randomUUID()
    writeFileSync(
      join(dir, 'codex'),
      `#!/bin/sh
printf '%s' "$*" > command
printf '%s' '${threadId}' > "$VIDE_RESUME_FILE"
exec /bin/cat
`,
      { mode: 0o755 }
    )
    vi.stubEnv('PATH', dir + ':/usr/bin:/bin')
    try {
      await spawnPty('desktop', agent.id, '/bin/sh', 'codex --no-daemon', dir, 'codex')
      await vi.waitFor(() => expect(readFileSync(join(dir, 'command'), 'utf8')).toBe('--no-daemon'))
      await request(info, { op: 'state', name, value: 'idle' })
      await expect(
        takeIdleCodex(agent, async () => {
          await request(info, { op: 'state', name, value: 'busy' })
          return {}
        })
      ).rejects.toThrow('busy')
      await request(info, { op: 'state', name, value: 'idle' })
      const preview = await takeIdleCodex(agent, async () => ({ task: 'previous' }))
      expect(preview).toEqual({ task: 'previous', threadId })
      await vi.waitFor(() => expect(existsSync(info)).toBe(false))
      await resumeCodexPty(agent, preview.threadId, '/bin/sh')
      await vi.waitFor(() => expect(readFileSync(join(dir, 'command'), 'utf8')).toBe('--no-daemon resume ' + threadId))
    } finally {
      vi.unstubAllEnvs()
      detachAll()
      await request(info, { op: 'kill', name }).catch(() => {})
      await vi.waitFor(() => expect(existsSync(info)).toBe(false))
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20000
)
