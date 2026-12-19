import { randomUUID } from 'crypto'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import type { PersistedState } from '../shared/types'
import { listSessions, request } from './litemux'
import {
  attachPty,
  detachAll,
  killPty,
  nativeBinary,
  readClaudeTerminal,
  resumeConversations,
  sessionName,
  spawnPty,
  terminalReadTarget
} from './pty'
import { conversationId, resumeEnv } from './resume'
import { runtimeStateFile } from './runtime'

const mock = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir, getAppPath: () => process.cwd(), isPackaged: false } }))

it.runIf(existsSync(nativeBinary('session-hook')))(
  'reads the Claude history selected by the real session hook',
  async () => {
    const dir = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide-claude-hook-'))))
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
    try {
      const info = runtimeStateFile(join(dir, 'litemux'))
      const agent = { id: randomUUID(), cwd: dir, kindId: 'claude', workspaceId: 'w' }
      const sessionId = randomUUID()
      const project = join(dir, 'projects', 'custom')
      mkdirSync(project, { recursive: true })
      const path = join(project, sessionId + '.jsonl')
      writeFileSync(
        path,
        JSON.stringify({ type: 'assistant', cwd: dir, sessionId, message: { role: 'assistant', content: 'Ready' } })
      )
      execFileSync(nativeBinary('session-hook'), ['claude'], {
        env: { ...process.env, LITEMUX_SESSION: 'test', ...resumeEnv(info, agent.id, 'claude', 'claude') },
        input: JSON.stringify({ session_id: sessionId, transcript_path: path })
      })
      const target = terminalReadTarget(agent)
      expect(target.threadId).toBe(sessionId)
      const batch = await readClaudeTerminal(agent, target.threadId!, undefined, new AbortController().signal)
      expect(batch.events).toEqual([{ kind: 'assistant', text: 'Ready' }])
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

const available =
  process.platform !== 'win32' && existsSync(nativeBinary('litemux')) && existsSync(nativeBinary('session-hook'))
it.runIf(available)(
  'reattaches live sessions and cold-starts distinct conversations in their original tabs',
  async () => {
    const dir = (mock.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide cold-start-'))))
    const info = runtimeStateFile(join(dir, 'litemux'))
    const shell = join(dir, 'shell')
    const log = join(dir, 'launches')
    const kind = { id: 'codex', name: 'Codex', command: 'codex --no-daemon', color: '' }
    const tabs = [randomUUID(), randomUUID()].map((id) => ({ id, kindId: 'codex', cwd: dir, workspaceId: 'w' }))
    const saved: PersistedState = {
      version: 2,
      projects: [{ id: 'p', name: 'Test', rootPath: dir, createdAt: 0 }],
      workspaces: [{ id: 'w', projectId: 'p', name: 'Main', path: dir, kind: 'main', createdAt: 0 }],
      agents: tabs
    }
    const ids = tabs.map(() => randomUUID())
    const names = tabs.map((tab) => sessionName(tab.id))
    const wait = { timeout: 5000 }
    // An isolated shell stands in for Codex. Exercise the real litemux process,
    // hook, storage and shell arguments without using an account or shell profile.
    writeFileSync(
      shell,
      `#!/bin/sh
echo "$LITEMUX_SESSION $2" >> launches
if [ "$2" = "codex --no-daemon" ]; then
  "./vide-session-hook" codex < "$LITEMUX_SESSION.json"
fi
exec /bin/cat
`,
      { mode: 0o755 }
    )
    const stop = async () => {
      detachAll()
      for (const name of names) await request(info, { op: 'kill', name }).catch(() => {})
      await vi.waitFor(() => expect(existsSync(info)).toBe(false), wait)
    }
    try {
      symlinkSync(nativeBinary('session-hook'), join(dir, 'vide-session-hook'))
      for (const [i, tab] of tabs.entries()) {
        writeFileSync(join(dir, names[i] + '.json'), JSON.stringify({ session_id: ids[i] }))
        await spawnPty('desktop', tab.id, shell, 'codex --no-daemon', dir, tab.kindId)
      }
      await vi.waitFor(() => expect(tabs.map((tab) => conversationId(info, tab.id))).toEqual(ids), wait)
      detachAll()
      const before = await listSessions(info)
      await resumeConversations(saved, [kind], shell)
      expect(await listSessions(info)).toEqual(before)
      await stop()
      await resumeConversations({ ...saved, agents: [{ ...tabs[0], cwd: join(dir, 'missing') }] }, [kind], shell)
      expect(existsSync(info)).toBe(false)
      expect(conversationId(info, tabs[0].id)).toBe(ids[0])
      execFileSync('git', ['init', '-q', dir])
      const damaged = join(dir, '.vide', 'worktrees', 'task')
      mkdirSync(damaged, { recursive: true })
      await resumeConversations(
        {
          ...saved,
          workspaces: [
            ...saved.workspaces,
            { id: 'task', projectId: 'p', kind: 'worktree', path: damaged, name: 'Task', createdAt: 0 }
          ],
          agents: [{ ...tabs[0], cwd: damaged, workspaceId: 'task' }]
        },
        [kind],
        shell
      )
      expect(existsSync(info)).toBe(false)
      expect(conversationId(info, tabs[0].id)).toBe(ids[0])
      await resumeConversations(saved, [kind], shell)
      await vi.waitFor(() => {
        const launches = readFileSync(log, 'utf8').trim().split('\n')
        expect(launches).toHaveLength(4)
        expect(launches.slice(2).sort()).toEqual(
          names.map((name, i) => `${name} codex --no-daemon resume ${ids[i]}`).sort()
        )
      }, wait)
      for (const tab of tabs) {
        expect(await attachPty('desktop', tab.id, tab.kindId)).toBe(true)
        await killPty(tab)
        expect(conversationId(info, tab.id)).toBeNull()
      }
    } finally {
      await stop()
      rmSync(dir, { recursive: true, force: true })
    }
  },
  30000
)
