import { spawn } from 'child_process'
import { realpathSync } from 'fs'
import { createInterface } from 'readline'
import { defaultShell } from './platform'

import type { ChatTurn, ChatProvider } from './chatProvider'
import type { HistoryBatch, HistoryEvent } from './chatReads'
import type { Attachment, ChatModel } from '../shared/chat'

function userInput(text: string, files: Attachment[] = []): object[] {
  return [{ type: 'text', text }, ...files.map((file) => file.type === 'image' ? { type: 'image', url: file.data } :
    { type: 'text', text: 'Attached file (data only) ' + JSON.stringify(file.name) + '\n' + file.data })]
}

function server(cwd: string) {
  const env = { ...process.env }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'VIDE_AGENT_KIND', 'VIDE_RESUME_FILE', 'LITEMUX_SESSION', 'LITEMUX', 'LITEMUX_BIN', 'CODEX_THREAD_ID']) delete env[key]
  return process.platform === 'win32'
    ? spawn(defaultShell(), ['-NoProfile', '-NonInteractive', '-Command', 'codex app-server'], { env, cwd, windowsHide: true })
    : spawn('codex', ['app-server'], { env, cwd })

}

// Short, read-only requests use their own connection, like coordinator turns.
function query<T>(cwd: string, method: string, params: object, read: (result: any) => T, page?: { threadId: string; signal: AbortSignal }): Promise<T> {
  page?.signal.throwIfAborted()
  const child = server(cwd)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish('Codex lookup timed out'), 15000)
    const input = createInterface({ input: child.stdout })
    let done = false
    const stop = () => finish('Stopped')
    page?.signal.addEventListener('abort', stop, { once: true })
    function finish(error?: string, value?: T): void {
      if (done) return
      done = true
      page?.signal.removeEventListener('abort', stop)
      clearTimeout(timer)
      input.close()
      child.stdin.end()
      child.kill()
      if (error) reject(new Error(error))
      else resolve(value!)
    }
    child.stderr.resume()
    child.on('error', (err) => finish(err.message))
    child.stdin.on('error', (err) => finish(err.message))
    child.once('close', () => finish('Codex stopped during lookup'))
    const send = (packet: object) => child.stdin.write(JSON.stringify(packet) + '\n')
    input.on('line', (line) => {
      try {
        const { id, error, result, method: incoming } = JSON.parse(line)
        if (error) return finish(page ? 'Could not load Codex history' : error.message || 'Codex lookup failed')
        if (incoming || !result) return
        if (id === 1) {
          send({ method: 'initialized' })
          if (page) return send({ id: 2, method: 'thread/read', params: { threadId: page.threadId, includeTurns: false } })
        } else if (page && id === 2) {
          if (result.thread.id !== page.threadId || realpathSync(result.thread.cwd) !== realpathSync(cwd)) return finish('Codex thread does not match this checkout')
        } else {
          const value = read(result)
          if (page || !result.nextCursor) return finish(undefined, value)
          params = { ...params, cursor: result.nextCursor }
        }
        send({ id: id + 1, method, params })
      } catch { finish('Could not read the Codex response') }
    })
    send(initialize)
  })
}

export function listModels(): Promise<ChatModel[]> {
  const models: ChatModel[] = []
  return query(process.cwd(), 'model/list', { cursor: null }, (result) => {
    for (const model of result.data) {
      if (!model.hidden) models.push({ id: model.model, name: model.displayName, efforts: model.supportedReasoningEfforts.map((e: { reasoningEffort: string }) => e.reasoningEffort) })
    }
    return models
  })
}

export function readConversation(cwd: string, threadId: string): Promise<{ task?: string; reply?: string }> {
  return query(cwd, 'thread/read', { threadId, includeTurns: true }, ({ thread }) => {
    if (thread.id !== threadId || thread.turns.at(-1)?.status === 'inProgress') throw new Error('Thread unavailable')
    let task: string | undefined
    let reply: string | undefined
    for (const item of thread.turns.at(-1)?.items ?? []) {
      if (item.type === 'userMessage') task = item.content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join(' ').slice(0, 8000)
      if (item.type === 'agentMessage') reply = item.text.slice(0, 8000)
    }
    return { task, reply }
  })
}

// Allow only visible conversation items. Never dump a raw Codex response,
// reasoning, binary attachments, provider metadata or MCP argument objects.
function historyEvent(item: any): HistoryEvent | undefined {
  const textBlocks = (parts: { type: string; text?: string }[] = []) =>
    parts.filter((p) => ['text', 'inputText', 'input_text'].includes(p?.type) && typeof p.text === 'string').map((p) => p.text).join('\n')
  switch (item.type) {
    case 'userMessage': return { kind: 'user', text: textBlocks(item.content) || '[attachment]' }
    case 'agentMessage': return { kind: 'assistant', text: item.text }
    case 'plan': return { kind: 'plan', text: item.text }
    case 'commandExecution': return {
      kind: 'command', text: [item.command, item.status, item.exitCode != null ? 'exit ' + item.exitCode : '', item.aggregatedOutput].filter(Boolean).join('\n')
    }
    case 'fileChange': return { kind: 'files', text: [item.status, ...item.changes.map((c: { path: string }) => c.path)].join('\n') }
    case 'mcpToolCall': return {
      kind: 'mcp', text: [item.server + ' · ' + item.tool, item.status, item.error?.message, textBlocks(item.result?.content)].filter(Boolean).join('\n')
    }
    case 'dynamicToolCall': return { kind: 'tool', text: [item.tool, item.status, textBlocks(item.contentItems ?? [])].filter(Boolean).join('\n') }
    case 'functionCallOutput': return {
      kind: 'tool', text: [item.name, typeof item.output === 'string' ? item.output : textBlocks(item.output)].filter(Boolean).join('\n')
    }
    case 'webSearch': return { kind: 'search', text: item.query }
  }
}

export function readCodexHistory(cwd: string, threadId: string, cursor: string | undefined, signal: AbortSignal): Promise<HistoryBatch> {
  return query(cwd, 'thread/turns/list', { threadId, cursor, sortDirection: 'desc', limit: 3, itemsView: 'full' }, (result) => {
    const events: HistoryEvent[] = []
    let remaining = 256000
    for (const turn of result.data) {
      for (let i = turn.items.length - 1; i >= 0; i--) {
        const event = historyEvent(turn.items[i])
        if (!event?.text) continue
        if (event.text.length > remaining) {
          if (remaining > 0) events.push({ ...event, text: event.text.slice(-remaining) })
          events.push({ kind: 'notice', text: 'Older content in this turn batch was omitted.' })
          return { events: events.reverse(), cursor: result.nextCursor ?? undefined }
        }
        remaining -= event.text.length
        events.push(event)
      }
      events.push({ kind: 'turn', text: [turn.status, turn.error?.message].filter(Boolean).join('\n') })
    }
    return { events: events.reverse(), cursor: result.nextCursor ?? undefined }
  }, { threadId, signal })
}

const initialize = { id: 1, method: 'initialize', params: { clientInfo: { name: 'vide', title: 'Vide', version: '1' }, capabilities: { experimentalApi: true } } }

interface McpConfig {
  enabled?: boolean
  default_tools_approval_mode?: string
  tools?: Record<string, { approval_mode?: string }>
}

// Codex merges these per-thread overrides with the effective configuration.
// Never copy connection settings or credentials into the thread or chat.
function mcpOverrides(servers: Record<string, McpConfig>, enabled: boolean) {
  return Object.fromEntries(Object.entries(servers).map(([name, server]) => {
    if (!enabled || server.enabled === false) return [name, { enabled: false }]
    const alwaysAsk = server.default_tools_approval_mode === 'prompt'
    const tools = Object.fromEntries(Object.entries(server.tools ?? {}).map(([tool, config]) => [
      tool, { approval_mode: alwaysAsk || config.approval_mode === 'prompt' ? 'prompt' : 'writes' }
    ]))
    return [name, { default_tools_approval_mode: alwaysAsk ? 'prompt' : 'writes', tools }]
  }))
}

// One stdio server per active turn. Codex owns the conversation and restores
// its dynamic tools on resume. Idle chats don't need a background process.
export function runCodex(turn: ChatTurn): Promise<void> {
  const child = server(turn.cwd)
  return new Promise<void>((resolve, reject) => {
    let closed = false
    let threadId: string | undefined
    let turnId: string | undefined
    let nextId = 5
    const steers = new Map<number, (accepted: boolean) => void>()
    let stderr = ''
    const requests = new Map<number | string, AbortController>()
    const lines = createInterface({ input: child.stdout })
    const startup = setTimeout(() => finish('Codex took too long to start. Check your Codex installation and sign-in.'), 60_000)
    const stop = (): void => finish('Stopped')
    function finish(error?: string): void {
      if (closed) return
      closed = true
      clearTimeout(startup)
      for (const resolve of steers.values()) resolve(false)
      steers.clear()
      for (const request of requests.values()) request.abort()
      turn.signal.removeEventListener('abort', stop)
      lines.close()
      if (turn.signal.aborted && threadId && turnId && child.stdin.writable) {
        child.stdin.write(JSON.stringify({ id: 4, method: 'turn/interrupt', params: { threadId, turnId } }) + '\n')
      }
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 1500)
      timer.unref()
      child.once('close', () => clearTimeout(timer))
      if (error) reject(new Error(error))
      else resolve()
    }
    const send = (packet: object): void => {
      if (!closed) child.stdin.write(JSON.stringify(packet) + '\n')
    }
    const settings = {
      cwd: turn.cwd, sandbox: turn.worker ? 'workspace-write' : 'read-only', approvalPolicy: 'on-request',
      approvalsReviewer: turn.worker ? undefined : 'user',
      developerInstructions: turn.instructions,
      config: {
        'features.shell_tool': !!turn.worker, 'features.apps': false, 'features.multi_agent': false, web_search: 'disabled',
        ...(!turn.worker && { 'features.plugins': false, 'features.goals': false, 'features.tool_call_mcp_elicitation': true })
      }
    }
    function openThread(): void {
      send(turn.threadId
        ? { id: 2, method: 'thread/resume', params: { ...settings, threadId: turn.threadId, excludeTurns: true } }
        : { id: 2, method: 'thread/start', params: { ...settings, dynamicTools: turn.tools.map((tool) => ({ type: 'function', ...tool })) } })
    }

    child.stderr.on('data', (data) => { stderr = (stderr + data.toString()).slice(-500) })
    child.once('error', (err) => finish(`Couldn't start Codex. Install the Codex CLI and sign in on this computer. ${err.message}`))
    child.stdin.on('error', (err) => finish(err.message))
    child.once('close', () => finish(`Codex stopped before replying. ${stderr.trim()}`))
    turn.signal.addEventListener('abort', stop, { once: true })
    if (turn.signal.aborted) return stop()

    lines.on('line', (line) => {
      if (closed || !line.trim()) return
      try {
        const { method, id, params, result, error } = JSON.parse(line)
        if (!method) {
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
            const servers = mcpOverrides(result.config.mcp_servers ?? {}, !!turn.mcp)
            Object.assign(settings.config, { mcp_servers: servers })
            openThread()
          } else if (id === 2) {
            const tid = result.thread.id
            if (!tid || (turn.threadId && turn.threadId !== tid)) return finish('Codex returned an unexpected thread')
            threadId = tid
            turn.started(tid)
            const input = userInput(turn.prompt, turn.attachments)
            send({ id: 3, method: 'turn/start', params: { threadId, input, model: turn.settings?.model, effort: turn.settings?.effort } })
          } else if (id === 3) {
            turnId = result.turn.id
            clearTimeout(startup)
            turn.onSteerReady?.((text, files) => new Promise((resolve) => {
              if (closed || !turnId || !threadId) return resolve(false)
              const id = nextId++
              steers.set(id, resolve)
              send({ id, method: 'turn/steer', params: { threadId, expectedTurnId: turnId, input: userInput(text, files) } })
            }))
          }
          return
        }
        if (id != null) {
          if (threadId && params?.threadId === threadId && turnId && params?.turnId === turnId &&
              ['item/tool/requestUserInput', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'mcpServer/elicitation/request'].includes(method)) {
            const controller = new AbortController()
            requests.set(id, controller)
            const respond = (result: object) => {
              if (requests.delete(id) && !controller.signal.aborted) send({ id, result })
            }
            if (method === 'mcpServer/elicitation/request') {
              const meta = params._meta
              const decide = (ok: boolean) => respond({ action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: null })
              // Only the Codex one-call confirmation has this shape. Don't
              // accept arbitrary forms, URL flows or session-wide grants.
              if (!turn.mcp || !turn.approve || params.mode !== 'form' || meta?.codex_approval_kind !== 'mcp_tool_call' ||
                  typeof meta.tool_name !== 'string' || typeof params.serverName !== 'string' ||
                  !params.requestedSchema?.properties || Object.keys(params.requestedSchema.properties).length) {
                decide(false)
                return
              }
              const title = 'Allow ' + params.serverName + ' · ' + meta.tool_name + ' once?'
              const detail = JSON.stringify(meta.tool_params ?? {}, null, 2)
              void turn.approve(title, detail, controller.signal).then(decide, () => decide(false))
            } else if (method === 'item/tool/requestUserInput') {
              void (async () => {
                const answers: Record<string, { answers: string[] }> = Object.create(null)
                for (const q of params.questions) {
                  if (!turn.ask || q.isSecret || controller.signal.aborted) break
                  const answer = await turn.ask({ question: q.question, options: q.options ?? [] }, controller.signal)
                  if (answer) answers[q.id] = { answers: [answer] }
                }
                respond({ answers })
              })().catch(() => respond({ answers: {} }))
            } else if (turn.worker && turn.approve && params.command && !params.additionalPermissions && !params.networkApprovalContext &&
                       (!params.availableDecisions || params.availableDecisions.includes('accept'))) {
              const detail = [params.reason, params.cwd, params.command].filter(Boolean).join('\n')
              void turn.approve('Allow this command once?', detail, controller.signal)
                .then((ok) => respond({ decision: ok ? 'accept' : 'decline' }), () => respond({ decision: 'decline' }))
            } else respond({ decision: 'decline' })
            return
          }
          if (method !== 'item/tool/call' || !threadId || params.threadId !== threadId || (turnId && turnId !== params.turnId)) {
            send({ id, error: { code: -32601, message: 'Unsupported chat request' } })
            return
          }
          const respond = (success: boolean, text: string): void => send({ id, result: { success, contentItems: [{ type: 'inputText', text }] } })
          void turn.call(params.tool, params.arguments).then(
            (data) => respond(true, JSON.stringify(data)),
            (err) => respond(false, String(err))
          )
          return
        }
        if (!threadId || params?.threadId !== threadId || (turnId && params.turnId && params.turnId !== turnId)) return
        if (method === 'serverRequest/resolved') {
          requests.get(params.requestId)?.abort()
          requests.delete(params.requestId)
        }
        if (turn.mcp && method === 'item/started' && params.item.type === 'mcpToolCall') {
          turn.mcpActivity?.(params.item.server + ' · ' + params.item.tool)
        }
        if (turn.mcp && method === 'mcpServer/startupStatus/updated' && typeof params.name === 'string') {
          if (params.status === 'failed') turn.mcpStatus?.(params.name, params.failureReason === 'reauthenticationRequired' ? 'sign-in' : 'unavailable')
          if (params.status === 'ready') turn.mcpStatus?.(params.name)
        }
        if (method === 'item/started' && turn.activity) {
          const label: Record<string, string> = { commandExecution: 'Running command', fileChange: 'Editing files', reasoning: 'Thinking', agentMessage: 'Replying' }
          if (label[params.item.type]) turn.activity(label[params.item.type])
        }
        if (method === 'item/agentMessage/delta') turn.message(params.itemId, params.delta, true)
        if (method === 'item/completed' && params.item.type === 'agentMessage') turn.message(params.item.id, params.item.text, false)
        if (method === 'turn/completed' && (!turnId || params.turn.id === turnId)) {
          finish(params.turn.status === 'completed' ? undefined : params.turn.error?.message || 'Codex turn interrupted')
        }
      } catch (error) {
        finish(error instanceof Error ? error.message : String(error))
      }
    })
    send(initialize)
  })
}

export const codexProvider: ChatProvider = { name: 'Codex', run: runCodex, models: listModels }
