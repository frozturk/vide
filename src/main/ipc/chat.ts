import type { Handlers } from '../../shared/channels'
import { broadcast } from '../clients'
import { chat } from '../chatRuntime'
import { decideScript } from '../lifecycle'

export function chatHandlers() {
  return {
    'script:decide': (p, clientId) => decideScript(clientId, p.id, p.value),
    'chat:models': () => chat().provider.models(),
    'chat:pending': () => chat().pending(),
    'chat:workerHistory': (p) => chat().workerHistory(p.scope, p.agentId, p.before),
    'chat:get': (p) => chat().get(p.scope),
    'chat:send': (p) => chat().send(p.scope, p.text, p.settings, p.attachments, p.mode),
    'chat:queue': (p) => chat().queueAction(p.scope, p.id, p.action),
    'chat:switch': (p) => chat().switchMode(p.scope, p.agentId, p.destination),
    'chat:workerSend': (p) => chat().workerSend(p.scope, p.agentId, p.text),
    'chat:stop': (p) => chat().stop(p.scope, p.agentId),
    'chat:reset': async (p) => {
      await chat().reset(p.scope)
      broadcast('state:changed', null)
    },
    'chat:decide': (p) => chat().decide(p.scope, p.id, p.allow)
  } satisfies Partial<Handlers>
}
