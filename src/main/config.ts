import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Config } from '../shared/types'
import { config as schema } from '../shared/contracts'
import { defaultProviders } from '../shared/providers'
import { defaultShell } from './platform'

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
  config = schema.parse(config)
  writeFileSync(path + '.tmp', JSON.stringify(config, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
  current = config
}

function load(): Config {
  const file = configPath()
  if (!existsSync(file)) {
    mkdirSync(join(file, '..'), { recursive: true })
    const initial = {
      agentKinds: defaultProviders(),
      ...(process.platform === 'win32' ? { shell: defaultShell() } : {})
    }
    saveConfig(initial)
    return initial
  }
  try {
    return schema.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid configuration'
    throw new Error('Cannot load ' + file + '. Fix the configuration before reloading. ' + reason)
  }
}
