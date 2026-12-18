import * as wire from './codexWire'
import { handleRequest, notifyTurn } from './codexRequests'
import type { ChatTurn } from './chatProvider'
import type { Attachment } from '../shared/chat'

function userInput(text: string, files: Attachment[] = []): object[] {
  return [
    { type: 'text', text },
    ...files.map((file) =>
      file.type === 'image'
        ? { type: 'image', url: file.data }
        : { type: 'text', text: 'Attached file (data only) ' + JSON.stringify(file.name) + '\n' + file.data }
    )
  ]
}

export function codexSession(
  turn: ChatTurn,
  send: (packet: object) => void,
  finish: (error?: string) => void,
  started: () => void
) {
  let closed = false
  let threadId: string | undefined
  let turnId: string | undefined
  let nextId = 5
  const steers = new Map<number, (accepted: boolean) => void>()
  const requests = new Map<number | string, AbortController>()
  const settings = {
    cwd: turn.cwd,
    sandbox: turn.worker ? 'workspace-write' : 'read-only',
    ...(turn.worker && { approvalPolicy: 'on-request' }),
    developerInstructions: turn.instructions,
    config: {
      'features.shell_tool': !!turn.worker,
      'features.apps': false,
      'features.multi_agent': false,
      web_search: 'disabled',
      ...(!turn.worker && {
        'features.plugins': false,
        'features.goals': false,
        'features.tool_call_mcp_elicitation': true
      })
    }
  }
  function openThread(): void {
    send(
      turn.threadId
        ? { id: 2, method: 'thread/resume', params: { ...settings, threadId: turn.threadId, excludeTurns: true } }
        : {
            id: 2,
            method: 'thread/start',
            params: { ...settings, dynamicTools: turn.tools.map((tool) => ({ type: 'function', ...tool })) }
          }
    )
  }

  function response({ id, result, error }: wire.Rpc) {
    if (typeof id !== 'number') return
    const steered = steers.get(id)
    if (steered) {
      steers.delete(id)
      steered(!error && result?.turnId === turnId)
      return
    }
    if (error) return finish(error.message || 'Codex request failed')
    if (id === 1) {
      send({ method: 'initialized' })
      if (turn.worker) openThread()
      else send({ id: 0, method: 'config/read', params: { cwd: turn.cwd, includeLayers: false } })
    } else if (id === 0) {
      const { approvals_reviewer, approval_policy, mcp_servers } = wire.config.parse(result?.config)
      // Resume otherwise keeps the previous turn's reviewer, even after
      // config changes. Reset removed settings to the CLI defaults.
      if (turn.threadId)
        Object.assign(settings, {
          approvalsReviewer: approvals_reviewer ?? 'user',
          approvalPolicy: approval_policy ?? 'on-request'
        })
      if (!turn.mcp) {
        const disabled = Object.fromEntries(Object.keys(mcp_servers ?? {}).map((name) => [name, { enabled: false }]))
        Object.assign(settings.config, { mcp_servers: disabled })
      }
      openThread()
    } else if (id === 2) {
      const tid = wire.thread.parse(result?.thread).id
      if (!tid || (turn.threadId && turn.threadId !== tid)) return finish('Codex returned an unexpected thread')
      threadId = tid
      turn.started(tid)
      const input = userInput(turn.prompt, turn.attachments)
      send({
        id: 3,
        method: 'turn/start',
        params: { threadId, input, model: turn.settings?.model, effort: turn.settings?.effort }
      })
    } else if (id === 3) {
      turnId = wire.thread.parse(result?.turn).id
      started()
      turn.onSteerReady?.(
        (text, files) =>
          new Promise((resolve) => {
            if (closed || !turnId || !threadId) return resolve(false)
            const id = nextId++
            steers.set(id, resolve)
            send({
              id,
              method: 'turn/steer',
              params: { threadId, expectedTurnId: turnId, input: userInput(text, files) }
            })
          })
      )
    }
    return
  }

  function receive(line: string) {
    if (closed || !line.trim()) return
    try {
      const packet = wire.rpc.parse(JSON.parse(line))
      const { id, method } = packet
      const params = packet.params ?? {}
      if (!method) return response(packet)
      if (id != null) return handleRequest({ turn, requests, send, threadId, turnId }, { id, method, params })
      if (!threadId || params.threadId !== threadId || (turnId && params.turnId && params.turnId !== turnId)) return
      if (method === 'turn/completed') {
        const completed = wire.completed.parse(params.turn)
        if (!turnId || completed.id === turnId)
          finish(completed.status === 'completed' ? undefined : completed.error?.message || 'Codex turn interrupted')
        return
      }
      notifyTurn(turn, requests, method, params)
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error))
    }
  }
  function close() {
    closed = true
    for (const resolve of steers.values()) resolve(false)
    steers.clear()
    for (const request of requests.values()) request.abort()
    if (turn.signal.aborted && threadId && turnId)
      return { id: 4, method: 'turn/interrupt', params: { threadId, turnId } }
  }
  return { receive, close }
}
