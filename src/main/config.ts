import { app } from 'electron'
import { mkdirSync } from 'fs'
import { dirname, join } from 'path'
import type { Config } from '../shared/types'
import { config as schema } from '../shared/contracts'
import { defaultProviders } from '../shared/providers'
import { defaultShell } from './platform'
import { readConfigFile, replaceConfigFile } from './configFile'

let current: { config: Config; path: string; raw: string } | undefined

export function configPath(): string {
  return join(app.getPath('userData'), 'config.json')
}

export function getConfig(): Config {
  return current?.config ?? reloadConfig()
}

export function reloadConfig(): Config {
  const { path, raw } = readConfigFile(configPath())
  if (raw === undefined) {
    mkdirSync(dirname(path), { recursive: true })
    return persist(path, {
      agentKinds: defaultProviders(),
      ...(process.platform === 'win32' ? { shell: defaultShell() } : {})
    })
  }
  try {
    const config = schema.parse(JSON.parse(raw))
    current = { config, path, raw }
    return config
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid configuration'
    throw new Error('Cannot load ' + path + '. Fix the configuration before reloading. ' + reason)
  }
}

export function saveConfig(config: Config): void {
  const { path, raw } = readConfigFile(configPath())
  if (raw !== current?.raw || (current && path !== current.path))
    throw new Error('Settings changed on disk. Reload config and reopen Settings before saving.')
  persist(path, config)
}

function persist(path: string, input: Config): Config {
  const config = schema.parse(input)
  const raw = JSON.stringify(config, null, 2)
  replaceConfigFile(path, raw)
  current = { config, path, raw }
  return config
}
