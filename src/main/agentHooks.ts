import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import type { AgentStatus } from '../shared/types'

type HookValue = 'idle' | 'busy' | 'waiting' | 'tool' | 'reply'
type HookEvent = { event: string; matcher?: string; value: HookValue }

const COMMON_EVENTS: HookEvent[] = [
  { event: 'UserPromptSubmit', value: 'busy' },
  { event: 'PreToolUse', value: 'tool' },
  { event: 'PostToolUse', value: 'busy' },
  { event: 'PermissionRequest', value: 'waiting' },
  { event: 'Stop', value: 'reply' }
]

export const CODEX_EVENTS: HookEvent[] = [
  // Codex also fires SessionStart after compaction, even in the middle of a turn.
  { event: 'SessionStart', matcher: '^(startup|resume|clear|fork)$', value: 'idle' },
  ...COMMON_EVENTS,
  // A denied or cancelled tool can skip PostToolUse before the model resumes.
  { event: 'PreModelRequest', value: 'busy' },
  { event: 'Interrupt', value: 'idle' }
]

const CLAUDE_EVENTS: HookEvent[] = [
  { event: 'SessionStart', value: 'idle' },
  ...COMMON_EVENTS,
  { event: 'StopFailure', value: 'idle' },
  {
    event: 'Notification',
    matcher: 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input',
    value: 'waiting'
  }
]

export function stateAfterInput(raw: string | undefined, data: string, kindId?: string): string | null {
  if (!raw) return null
  if (raw === 'waiting' && data.includes('\r')) return 'busy'
  // Escape can just close a Codex menu. Interrupt reports actual cancellations.
  if (kindId !== 'codex' && data === '\x1b' && (raw === 'waiting' || raw.startsWith('busy'))) return 'idle'
  return null
}

export function parseState(raw: string, kindId?: string): { state: AgentStatus; activity: string | null } | null {
  // Only the synchronous tool waits for an answer. Its PostToolUse resumes work.
  if (kindId === 'codex' && raw === 'busy:request_user_input') return { state: 'waiting', activity: null }
  if (raw === 'idle' || raw === 'waiting') return { state: raw, activity: null }
  if (raw === 'busy') return { state: 'busy', activity: 'Thinking' }
  if (raw.startsWith('busy:')) return { state: 'busy', activity: raw.slice(5) || 'Thinking' }
  return null
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

type Agent = 'claude' | 'codex'
type Hook = { type: 'command'; command: string; args?: string[]; commandWindows?: string }

function commandHook(bin: string, args: string[], agent: Agent): Hook {
  if (agent === 'claude') return { type: 'command', command: bin, args }
  return {
    type: 'command',
    command: `${shellQuote(bin)} ${args.join(' ')}`,
    commandWindows: `& '${bin.replace(/'/g, "''")}' ${args.join(' ')}`
  }
}

export function hookEntry(bin: string, value: HookValue, agent: Agent): Hook {
  return commandHook(bin, ['hook', value], agent)
}

export type Reply = { text: string; at: number }

export function replyText(message: string): string | null {
  const text = message
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(#+|>|[-*] )\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text.slice(0, 280) : null
}

type HookCommand = { command?: string; args?: string[] }
type HookGroup = { matcher?: string; hooks?: HookCommand[] }
type HookConfig = { hooks?: Record<string, HookGroup[]> } & Record<string, unknown>

function isVideCommand({ command = '', args }: HookCommand): boolean {
  // Claude stores argv separately. Codex stores the quoted executable and
  // arguments together. Match the complete invocation, not a path suffix.
  if (!args) {
    const invocation = command.match(/^'((?:[^']|'\\'')+)' (.+)$/)
    if (!invocation) return false
    command = invocation[1]
    args = invocation[2].split(' ')
  }
  if (/(^|[\\/])litemux(\.exe)?$/.test(command))
    return args.length === 2 && args[0] === 'hook' && /^(idle|busy|waiting|tool|reply)$/.test(args[1])
  return /(^|[\\/])vide-session-hook(\.exe)?$/.test(command) && args.length === 1 && /^(codex|claude)$/.test(args[0])
}

export function mergeHooks(
  config: HookConfig,
  events: HookEvent[],
  bin: string,
  agent: Agent,
  sessionBin?: string
): HookConfig {
  const hooks: Record<string, HookGroup[]> = {}
  for (const [event, groups] of Object.entries(config.hooks ?? {})) {
    const kept = groups.flatMap((group) => {
      if (!group.hooks?.length) return [group]
      const remaining = group.hooks.filter((h) => !isVideCommand(h))
      return remaining.length ? [{ ...group, hooks: remaining }] : []
    })
    if (kept.length) hooks[event] = kept
  }
  for (const { event, matcher, value } of events) {
    const commands = [hookEntry(bin, value, agent)]
    if (sessionBin && (event === 'SessionStart' || event === 'UserPromptSubmit')) {
      commands.push(commandHook(sessionBin, [agent], agent))
    }
    const group = { ...(matcher ? { matcher } : {}), hooks: commands }
    hooks[event] = [...(hooks[event] ?? []), group]
  }
  return { ...config, hooks }
}

function installInto(file: string, events: HookEvent[], bin: string, agent: Agent, sessionBin: string): void {
  if (!existsSync(dirname(file))) return
  let config: HookConfig = {}
  let before = ''
  if (existsSync(file)) {
    before = readFileSync(file, 'utf8')
    try {
      config = before.trim() ? JSON.parse(before) : {}
    } catch {
      console.error('[vide/hooks] not valid JSON, leaving untouched:', file)
      return
    }
  }
  const after = JSON.stringify(mergeHooks(config, events, bin, agent, sessionBin), null, 2) + '\n'
  if (after === before) return
  const tmp = `${file}.vide-tmp`
  writeFileSync(tmp, after, 'utf8')
  renameSync(tmp, file)
}

export function installAgentHooks(bin: string, sessionBin: string): void {
  const home = homedir()
  for (const [file, events, agent] of [
    [join(home, '.claude', 'settings.json'), CLAUDE_EVENTS, 'claude'],
    [join(home, '.codex', 'hooks.json'), CODEX_EVENTS, 'codex']
  ] as const) {
    try {
      installInto(file, events, bin, agent, sessionBin)
    } catch (err) {
      console.error('[vide/hooks] install failed:', file, err)
    }
  }
}
