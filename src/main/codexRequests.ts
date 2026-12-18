import type { ChatTurn } from './chatProvider'
import * as wire from './codexWire'

// Provider prompts are scoped to one live request. The caller cancels
// the controller on server resolution, completion or shutdown.
function answerPrompt(
  turn: ChatTurn,
  method: string,
  params: wire.Fields,
  controller: AbortController,
  respond: (result: object) => void
): void {
  if (method === 'mcpServer/elicitation/request') {
    const decide = (ok: boolean) => respond({ action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: null })
    const parsed = wire.confirmation.safeParse(params)
    if (!turn.mcp || !turn.approve || !parsed.success) return decide(false)
    const { serverName, _meta: meta } = parsed.data
    const title = 'Allow ' + serverName + ' · ' + meta.tool_name + ' once?'
    const detail = JSON.stringify(meta.tool_params ?? {}, null, 2)
    void turn.approve(title, detail, controller.signal).then(decide, () => decide(false))
  } else if (method === 'item/tool/requestUserInput') {
    void (async () => {
      const answers: Record<string, { answers: string[] }> = Object.create(null)
      for (const q of wire.questions.parse(params.questions)) {
        if (!turn.ask || !q.question || q.isSecret || controller.signal.aborted) break
        const answer = await turn.ask({ question: q.question, options: q.options ?? [] }, controller.signal)
        if (answer) answers[q.id] = { answers: [answer] }
      }
      respond({ answers })
    })().catch(() => respond({ answers: {} }))
  } else {
    const parsed = wire.command.safeParse(params)
    if (
      method !== 'item/commandExecution/requestApproval' ||
      !turn.worker ||
      !turn.approve ||
      !parsed.success ||
      (parsed.data.availableDecisions && !parsed.data.availableDecisions.includes('accept'))
    )
      return respond({ decision: 'decline' })
    const { reason, cwd, command } = parsed.data
    const detail = [reason, cwd, command].filter(Boolean).join('\n')
    void turn.approve('Allow this command once?', detail, controller.signal).then(
      (ok) => respond({ decision: ok ? 'accept' : 'decline' }),
      () => respond({ decision: 'decline' })
    )
  }
}

type Requests = Map<number | string, AbortController>

interface RequestContext {
  turn: ChatTurn
  requests: Requests
  send: (packet: object) => void
  threadId?: string
  turnId?: string
}
interface Request {
  id: string | number
  method: string
  params: wire.Fields
}
export function handleRequest(
  { turn, requests, send, threadId, turnId }: RequestContext,
  { id, method, params }: Request
) {
  const active = threadId && turnId && params.threadId === threadId && params.turnId === turnId
  if (
    active &&
    [
      'item/tool/requestUserInput',
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'mcpServer/elicitation/request'
    ].includes(method)
  ) {
    const controller = new AbortController()
    requests.set(id, controller)
    const respond = (result: object) => {
      if (requests.delete(id) && !controller.signal.aborted) send({ id, result })
    }
    answerPrompt(turn, method, params, controller, respond)
    return
  }
  if (method !== 'item/tool/call' || typeof params.tool !== 'string' || !active) {
    send({ id, error: { code: -32601, message: 'Unsupported chat request' } })
    return
  }
  const respond = (success: boolean, text: string): void =>
    send({ id, result: { success, contentItems: [{ type: 'inputText', text }] } })
  void turn.call(params.tool, params.arguments).then(
    (data) => respond(true, JSON.stringify(data)),
    (err) => respond(false, String(err))
  )
  return
}

export function notifyTurn(turn: ChatTurn, requests: Requests, method: string, params: wire.Fields) {
  if (
    method === 'serverRequest/resolved' &&
    (typeof params.requestId === 'number' || typeof params.requestId === 'string')
  ) {
    requests.get(params.requestId)?.abort()
    requests.delete(params.requestId)
  }
  if (turn.mcp && method === 'mcpServer/startupStatus/updated' && typeof params.name === 'string') {
    if (params.status === 'failed')
      turn.mcpStatus?.(params.name, params.failureReason === 'reauthenticationRequired' ? 'sign-in' : 'unavailable')
    if (params.status === 'ready') turn.mcpStatus?.(params.name)
  }
  if (method === 'item/started') {
    const item = wire.started.parse(params.item)
    if (turn.mcp && item.type === 'mcpToolCall' && item.server && item.tool) turn.mcpActivity?.(item.server, item.tool)
    const labels: Record<string, string> = {
      commandExecution: 'Running command',
      fileChange: 'Editing files',
      reasoning: 'Thinking',
      agentMessage: 'Replying'
    }
    if (Object.hasOwn(labels, item.type)) turn.activity?.(labels[item.type])
  }
  if (method === 'item/agentMessage/delta' && typeof params.itemId === 'string' && typeof params.delta === 'string')
    turn.message(params.itemId, params.delta, true)
  if (method === 'item/completed') {
    const item = wire.message.safeParse(params.item)
    if (item.success) turn.message(item.data.id, item.data.text, false)
  }
}
