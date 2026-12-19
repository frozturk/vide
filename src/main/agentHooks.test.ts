import { execFileSync } from 'child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  CODEX_EVENTS,
  hookEntry,
  installAgentHooks,
  mergeHooks,
  parseState,
  replyText,
  stateAfterInput
} from './agentHooks'

const events = [
  { event: 'Stop', value: 'idle' as const },
  { event: 'Notification', matcher: 'permission_prompt', value: 'waiting' as const }
]

describe('agent hooks', () => {
  it.skipIf(process.platform === 'win32')(
    'installs hooks through linked user settings without replacing the links',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'vide-linked-hooks-'))
      try {
        const files = ['.claude/settings.json', '.codex/hooks.json']
        for (const file of files) {
          const [dir, name] = file.split('/')
          mkdirSync(join(home, dir))
          writeFileSync(join(home, name), '{"custom":true}')
          symlinkSync('../' + name, join(home, file))
        }
        installAgentHooks('/bin/litemux', '/bin/vide-session-hook', home)
        for (const file of files) {
          expect(lstatSync(join(home, file)).isSymbolicLink()).toBe(true)
          const saved = JSON.parse(readFileSync(join(home, file), 'utf8'))
          expect(saved.custom).toBe(true)
          expect(saved.hooks.Stop).toHaveLength(1)
        }
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  )

  it('replaces the old Codex idle hook without resetting a turn during compaction', () => {
    const old = mergeHooks({}, [{ event: 'SessionStart', value: 'idle' }], '/old/litemux', 'codex')
    const updated = mergeHooks(old, CODEX_EVENTS, '/bin/litemux', 'codex')
    const starts = updated.hooks!.SessionStart
    expect(starts).toHaveLength(1)
    const matcher = new RegExp(starts[0].matcher!)
    for (const source of ['startup', 'resume', 'clear', 'fork']) expect(source).toMatch(matcher)
    expect('compact').not.toMatch(matcher)
    expect(mergeHooks(updated, CODEX_EVENTS, '/bin/litemux', 'codex')).toEqual(updated)
  })

  it('keeps blocking Codex questions waiting until the tool returns', () => {
    const question = 'busy:request_user_input'
    expect(parseState(question, 'codex')).toEqual({ state: 'waiting', activity: null })
    expect(stateAfterInput(question, '\r', 'codex')).toBeNull()
    expect(parseState('busy:request_user_input_async', 'codex')?.state).toBe('busy')
    expect(parseState(question, 'claude')?.state).toBe('busy')
    expect(CODEX_EVENTS).toContainEqual({ event: 'PostToolUse', value: 'busy' })
  })

  it('uses Codex turn events when a menu closes or a denied tool skips PostToolUse', () => {
    for (const raw of ['busy', 'busy:Bash', 'busy:request_user_input', 'waiting']) {
      expect(stateAfterInput(raw, '\x1b', 'codex')).toBeNull()
    }
    expect(CODEX_EVENTS).toContainEqual({ event: 'Interrupt', value: 'idle' })
    expect(CODEX_EVENTS).toContainEqual({ event: 'PreModelRequest', value: 'busy' })
    expect(CODEX_EVENTS.some(({ event }) => event === 'PostModelRequest')).toBe(false)
  })

  it('adds vide hooks next to user hooks and keeps other settings', () => {
    const user = { type: 'command', command: 'say done' }
    const merged = mergeHooks({ model: 'opus', hooks: { Stop: [{ hooks: [user] }] } }, events, '/bin/litemux', 'claude')
    expect(merged.model).toBe('opus')
    expect(merged.hooks!.Stop).toEqual([{ hooks: [user] }, { hooks: [hookEntry('/bin/litemux', 'idle', 'claude')] }])
    expect(merged.hooks!.Notification[0].matcher).toBe('permission_prompt')
  })

  it.each(['codex', 'claude'] as const)(
    'preserves personal commands and matcher metadata in a mixed %s group',
    (agent) => {
      const old = mergeHooks({}, CODEX_EVENTS, "/Fr's Vide/litemux", agent, "/Fr's Vide/vide-session-hook")
      const personal = [
        { command: 'say ready' },
        { command: 'my-litemux', args: ['hook', 'idle'] },
        { command: "echo '/path/litemux' hook reply" }
      ]
      const group = old.hooks!.SessionStart[0]
      group.hooks!.push(...personal)
      const mixed = { ...group, custom: 'keep' }
      old.hooks!.SessionStart = [mixed]
      const refresh = (config: typeof old) =>
        mergeHooks(config, CODEX_EVENTS, '/new/litemux', agent, '/new/vide-session-hook')
      const result = refresh(old)
      expect(result.hooks!.SessionStart).toHaveLength(2)
      expect(result.hooks!.SessionStart[0]).toEqual({ ...mixed, hooks: personal })
      expect(JSON.stringify(result)).not.toContain("Fr's Vide")
      expect(refresh(result)).toEqual(result)
    }
  )

  it('replaces its own previous entries instead of duplicating them', () => {
    const once = mergeHooks({}, events, '/old/litemux', 'codex')
    const twice = mergeHooks(once, events, '/new/litemux', 'codex')
    expect(twice.hooks!.Stop).toHaveLength(1)
    expect(JSON.stringify(twice)).not.toContain('/old/litemux')
    expect(mergeHooks(twice, events, '/new/litemux', 'codex')).toEqual(twice)
    expect(
      mergeHooks(mergeHooks({}, events, '/old/litemux', 'claude'), events, '/new/litemux', 'claude').hooks!.Stop
    ).toHaveLength(1)
  })

  it('runs litemux without a shell for Claude and through PowerShell on Windows for Codex', () => {
    expect(hookEntry('C:\\Program Files\\Vide\\litemux.exe', 'tool', 'claude')).toEqual({
      type: 'command',
      command: 'C:\\Program Files\\Vide\\litemux.exe',
      args: ['hook', 'tool']
    })
    expect(hookEntry("/Apps/Fr's Vide/litemux", 'reply', 'codex')).toEqual({
      type: 'command',
      command: "'/Apps/Fr'\\''s Vide/litemux' hook reply",
      commandWindows: "& '/Apps/Fr''s Vide/litemux' hook reply"
    })
  })

  it.skipIf(process.platform === 'win32')('passes the event payload to litemux on stdin', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vide hook-'))
    const fake = join(dir, 'litemux')
    writeFileSync(fake, `#!/bin/sh\n{ echo "$@"; cat; } > '${join(dir, 'args')}'\n`, { mode: 0o755 })
    execFileSync('/bin/sh', ['-c', hookEntry(fake, 'tool', 'codex').command], { input: '{"tool_name":"Edit"}' })
    expect(readFileSync(join(dir, 'args'), 'utf8')).toBe('hook tool\n{"tool_name":"Edit"}')
    rmSync(dir, { recursive: true, force: true })
  })

  it('flattens the last reply into one line of plain text', () => {
    expect(replyText('## Summary\n\n- Fixed **login** in `auth_flow.ts`\n```ts\ncode()\n```\nDone.')).toBe(
      'Summary Fixed login in auth_flow.ts Done.'
    )
    expect(replyText('  ')).toBeNull()
  })

  it('updates the state from what the user types', () => {
    expect(stateAfterInput('waiting', '\r')).toBe('busy')
    expect(stateAfterInput('waiting', '\x1b')).toBe('idle')
    expect(stateAfterInput('busy:Bash', '\x1b')).toBe('idle')
    expect(stateAfterInput('waiting', '\x1b[A')).toBeNull()
    expect(stateAfterInput('idle', '\x1b')).toBeNull()
    expect(stateAfterInput('busy', 'x')).toBeNull()
  })

  it('reads the state and activity', () => {
    expect(parseState('busy:Edit')).toEqual({ state: 'busy', activity: 'Edit' })
    expect(parseState('busy')).toEqual({ state: 'busy', activity: 'Thinking' })
    expect(parseState('waiting')).toEqual({ state: 'waiting', activity: null })
    expect(parseState('')).toBeNull()
    expect(parseState('bogus')).toBeNull()
  })
})
