import type { Handlers } from '../../shared/channels'
import { getBrowser } from '../browser'

export function browserHandlers() {
  return {
    'browser:snapshot': () => getBrowser().snapshot(),
    'browser:open': (p) => getBrowser().open(p.workspaceId, p.url),
    'browser:select': (p) => getBrowser().select(p.workspaceId, p.tabId),
    'browser:close': (p) => getBrowser().close(p.workspaceId, p.tabId),
    'browser:command': (p) => getBrowser().command(p.workspaceId, p.tabId, p.action, p.value),
    'browser:layout': (p) => {
      if (!(['x', 'y', 'width', 'height'] as const).every((key) => Number.isFinite(p[key]))) throw new Error('Invalid browser bounds')
      getBrowser().setLayout(p)
    }
  } satisfies Partial<Handlers>
}
