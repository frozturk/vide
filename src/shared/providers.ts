import type { AgentKind } from './types'
export const codex = { id: 'codex', command: 'codex --no-daemon', resume: 'resume' }
export const claude = { id: 'claude', command: 'claude', resume: '--resume' }

export function defaultProviders(): AgentKind[] {
  return [
    {
      id: claude.id,
      name: 'Claude Code',
      command: claude.command,
      color: '#d97757'
    },
    {
      id: codex.id,
      name: 'Codex CLI',
      command: codex.command,
      color: '#4a9eff'
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      color: '#f97316'
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      command: 'agy',
      color: '#3186ff'
    },
    {
      id: 'freehand',
      name: 'FreeHand',
      command: 'freehand',
      color: '#d43dd0'
    },
    {
      id: 'shell',
      name: 'Shell',
      command: '',
      color: '#8b8b8b'
    }
  ]
}
