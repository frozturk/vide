import type { Handlers } from '../../shared/channels'
import { isDeepStrictEqual } from 'util'
import { clipboard, dialog, shell, type BrowserWindow } from 'electron'
import type { Config } from '../../shared/types'
import { DESKTOP } from '../clients'
import { localFileUrl } from '../browser-policy'
import { configPath, getConfig, reloadConfig, saveConfig } from '../config'
import { enrollDesktop, leaveRelay, webInfo } from '../enrollment'
import { openFileInIde, openInIde } from '../ide'
import { killLocalServer, listLocalServers } from '../ports'

export function configFor(config: Config, clientId: string): Config {
  const { agentKinds, shell, hideClaudeInputBox } = config
  return { agentKinds, shell, hideClaudeInputBox, ...(clientId === DESKTOP ? { relayUrl: config.relayUrl } : {}) }
}

export function desktopHandlers(win: BrowserWindow) {
  return {
    'config:get': (_, clientId) => configFor(getConfig(), clientId),
    'config:reload': (_, clientId) => configFor(reloadConfig(), clientId),
    'config:save': ({ config, expected }, clientId) => {
      const current = getConfig()
      if (!isDeepStrictEqual(configFor(current, clientId), configFor(expected, clientId)))
        throw new Error('Settings changed elsewhere. Reopen Settings to review the latest values before saving.')
      saveConfig({ ...configFor(config, clientId), relayUrl: current.relayUrl })
      return configFor(getConfig(), clientId)
    },
    'config:open': async () => {
      await shell.openPath(configPath())
    },
    'ports:list': () => listLocalServers(),
    'ports:kill': (p) => killLocalServer(p.pid, p.force),
    'open:ide': (p) => openInIde(p.path),
    'open:ideFile': (p) => openFileInIde(p.url, p.location),
    'open:external': (p) => shell.openExternal(p.url),
    'files:urls': (p) => Promise.all(p.paths.slice(0, 20).map((path) => localFileUrl(p.cwd, path))),
    'dialog:pickDirectory': async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    'clipboard:readText': () => clipboard.readText(),
    'web:info': () => webInfo(),
    'web:enroll': (p) => enrollDesktop(p.url),
    'web:leave': () => leaveRelay()
  } satisfies Partial<Handlers>
}
