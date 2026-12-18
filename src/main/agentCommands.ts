import type { AgentKind } from '../shared/types'
import { defaultShell, shellArgv } from './platform'

import { codex, claude } from '../shared/providers'
export { codex, claude } from '../shared/providers'
const builtins = [codex, claude]

type Command = Pick<AgentKind, 'id' | 'command'>
function builtin(kind: Command) {
  return builtins.find((b) => b.id === kind.id && b.command === kind.command.trim())
}
export function acceptsPrompt(kind: Command) {
  return !!builtin(kind)
}
export function resumePrefix(kind: Command) {
  const agent = builtin(kind)
  return agent ? agent.command + ' ' + agent.resume : null
}

// Pass task text as a single argument, outside the shell command.
export function taskLaunch(command: string, prompt: string, platform = process.platform) {
  if (!builtins.some((b) => b.command === command)) throw new Error('Unsupported worker command')
  if (platform === 'win32')
    return {
      argv: shellArgv(defaultShell(platform), command + ' -- $env:VIDE_INITIAL_TASK'),
      env: { VIDE_INITIAL_TASK: prompt }
    }
  return { argv: [...command.split(' '), '--', prompt], env: {} }
}
