import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AgentKind, Config } from '../shared/types'
import { codex, claude } from './agentCommands'
import { defaultShell } from './platform'

const defaults: Config = {
  agentKinds: [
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
  ],
  ...(process.platform === 'win32' ? { shell: defaultShell() } : {})
}

let current: Config | null = null

export function configPath(): string {
  return join(app.getPath('userData'), 'config.json')
}

export function getConfig(): Config {
  if (!current) current = load()
  return current
}

export function reloadConfig(): Config {
  current = load()
  return current
}

export function saveConfig(config: Config): void {
  const path = configPath()
  writeFileSync(path + '.tmp', JSON.stringify(config, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
  current = config
}

function mergeKinds(defaults: AgentKind[], saved: AgentKind[]): AgentKind[] {
  const result = [...saved]
  for (const d of defaults) {
    if (!result.some((k) => k.id === d.id)) {
      result.push(d)
    }
  }
  return result
}

function load(): Config {
  const file = configPath()
  if (!existsSync(file)) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(defaults, null, 2), 'utf8')
    return defaults
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return {
      shell: parsed.shell ?? defaults.shell,
      relayUrl: parsed.relayUrl,
      hideClaudeInputBox: parsed.hideClaudeInputBox,
      agentKinds: mergeKinds(defaults.agentKinds, parsed.agentKinds ?? [])
    }
  } catch (err) {
    console.error('config parse failed, using defaults', err)
    return defaults
  }
}
