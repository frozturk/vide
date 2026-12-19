import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CODEX_EVENTS, mergeHooks } from './agentHooks'
import { claudeTranscriptHint, forgetConversation, resumeCommand, resumeEnv } from './resume'

const binary = resolve(
  'session-hook/target/release',
  process.platform === 'win32' ? 'vide-session-hook.exe' : 'vide-session-hook'
)
const codex = { id: 'codex', command: 'codex --no-daemon' }
const claude = { id: 'claude', command: 'claude' }
const tab = randomUUID()
let dir: string
let info: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vide resume-'))
  info = join(dir, 'litemux.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it.each([codex, claude])('installs $id capture alongside existing status hooks exactly once', (kind) => {
  const agent = kind.id as 'codex' | 'claude'
  const hooks = mergeHooks({}, CODEX_EVENTS, '/old/litemux', agent, '/old/vide-session-hook')
  const next = mergeHooks(hooks, CODEX_EVENTS, '/new/litemux', agent, '/new/vide-session-hook')
  expect(JSON.stringify(next)).not.toContain('/old/')
  expect(mergeHooks(next, CODEX_EVENTS, '/new/litemux', agent, '/new/vide-session-hook')).toEqual(next)
  for (const [event, groups] of Object.entries(next.hooks!)) {
    expect(groups).toHaveLength(1)
    expect(groups[0].hooks).toHaveLength(['SessionStart', 'UserPromptSubmit'].includes(event) ? 2 : 1)
  }
  expect(next.hooks!.SessionStart[0].hooks![1]).toEqual(
    agent === 'claude'
      ? { type: 'command', command: '/new/vide-session-hook', args: ['claude'] }
      : {
          type: 'command',
          command: "'/new/vide-session-hook' codex",
          commandWindows: "& '/new/vide-session-hook' codex"
        }
  )
})

it('only resumes exact, validated IDs in the matching runtime and never replays custom commands', () => {
  const path = resumeEnv(info, tab, 'codex', 'codex --no-daemon').VIDE_RESUME_FILE
  expect(resumeCommand(info, tab, codex)).toBeNull()
  for (const invalid of ['--last', randomUUID() + '; echo hi', 'a'.repeat(36)]) {
    writeFileSync(path, invalid)
    expect(resumeCommand(info, tab, codex)).toBeNull()
  }
  const id = randomUUID()
  writeFileSync(path, id)
  expect(resumeCommand(info, tab, codex)).toBe(`codex --no-daemon resume ${id}`)
  expect(resumeCommand(info, '../bad', codex)).toBeNull()
  expect(resumeCommand(info + '.dev', tab, codex)).toBeNull()
  for (const kind of [
    { id: 'shell', command: '' },
    { id: 'custom', command: 'claude' },
    { ...codex, command: 'codex --no-daemon && echo done' }
  ]) {
    expect(resumeEnv(info, tab, kind.id, kind.command)).toEqual({})
    expect(resumeCommand(info, tab, kind)).toBeNull()
  }
  forgetConversation(info, tab)
  expect(existsSync(path)).toBe(false)
})

it.runIf(existsSync(binary))('records just the latest conversation ID and ignores unrelated hooks', () => {
  const env = { ...process.env, LITEMUX_SESSION: 'vide-claude-test', ...resumeEnv(info, tab, 'claude', 'claude') }
  const record = (kind: string, id: string) => {
    // An unrelated hook exits before reading stdin. A pipe can race that exit and report EPIPE.
    const file = join(dir, 'input.json')
    writeFileSync(file, JSON.stringify({ session_id: id, prompt: 'private' }))
    const input = openSync(file, 'r')
    try {
      execFileSync(binary, [kind], { env, stdio: [input, 'pipe', 'pipe'] })
    } finally {
      closeSync(input)
    }
  }
  record('codex', randomUUID())
  expect(resumeCommand(info, tab, claude)).toBeNull()
  record('claude', randomUUID())
  const updated = randomUUID()
  record('claude', updated)
  record('claude', 'bad input')
  record('claude', 'a'.repeat(36))
  expect(readFileSync(resumeEnv(info, tab, 'claude', 'claude').VIDE_RESUME_FILE, 'utf8')).toBe(updated)
  expect(resumeCommand(info, tab, claude)).toBe(`claude --resume ${updated}`)
})

it.runIf(existsSync(binary))(
  'captures only a Claude transcript location alongside the existing resume ID and clears both',
  () => {
    const id = randomUUID()
    const path = join(dir, 'transcript files', id + '.jsonl')
    for (const kind of [codex, claude]) {
      const capture = resumeEnv(info, tab, kind.id, kind.command)
      const env = { ...process.env, LITEMUX_SESSION: 'vide-test', ...capture }
      execFileSync(binary, [kind.id], {
        env,
        input: JSON.stringify({ session_id: id, transcript_path: path, prompt: 'private' })
      })
      expect(readFileSync(capture.VIDE_RESUME_FILE, 'utf8')).toBe(id)
      expect(claudeTranscriptHint(info, tab)).toBe(kind.id === 'claude' ? path : undefined)
      forgetConversation(info, tab)
      expect(claudeTranscriptHint(info, tab)).toBeUndefined()
      expect(resumeCommand(info, tab, kind)).toBeNull()
    }
  }
)
