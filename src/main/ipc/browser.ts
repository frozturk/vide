import type { Handlers } from '../../shared/channels'
import { getBrowser } from '../browser'

export function browserHandlers() {
  return {
    'browser:snapshot': () => getBrowser().snapshot(),
    'browser:downloads': (p) => getBrowser().downloads.list(p.workspaceId),
    'browser:download': (p) => getBrowser().downloads.action(p.workspaceId, p.action, p.id),
    'browser:open': (p) => getBrowser().open(p.workspaceId, p.url),
    'browser:select': (p) => getBrowser().select(p.workspaceId, p.tabId),
    'browser:close': (p) => getBrowser().close(p.workspaceId, p.tabId),
    'browser:command': (p) => getBrowser().command(p.workspaceId, p.tabId, p.action, p.value),
    'browser:layout': (layout) => getBrowser().setLayout(layout)
  } satisfies Partial<Handlers>
}
