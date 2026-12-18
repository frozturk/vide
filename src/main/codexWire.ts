import { z } from 'zod'

const text = z.string()
const record = z.record(text, z.unknown())
const error = z.object({ message: text.optional() }).nullish()
export const rpc = z.object({
  id: z.union([text, z.number()]).nullish(),
  method: text.optional(),
  params: record.nullish(),
  result: record.nullish(),
  error
})
export type Rpc = z.infer<typeof rpc>
export type Fields = z.infer<typeof record>
export const thread = z.object({ id: text.min(1) })
export const checkout = thread.extend({ cwd: text })
export const config = z.object({
  approvals_reviewer: text.nullish(),
  approval_policy: z.union([text, record]).nullish(),
  mcp_servers: record.nullish()
})
export const models = z.array(
  z.object({
    model: text,
    displayName: text,
    hidden: z.boolean().optional(),
    supportedReasoningEfforts: z.array(z.object({ reasoningEffort: text }))
  })
)
const blocks = z.array(z.object({ type: text, text: text.optional() }))
const turn = z.object({ status: text, error, items: z.unknown().array() })
export const conversation = thread.extend({ turns: turn.array() })
export const history = z.object({ data: turn.array(), nextCursor: text.nullish() })
export const item = z.discriminatedUnion('type', [
  z.object({ type: z.literal('userMessage'), content: blocks }),
  z.object({ type: z.literal('agentMessage'), text }),
  z.object({ type: z.literal('plan'), text }),
  z.object({
    type: z.literal('commandExecution'),
    command: text,
    status: text,
    exitCode: z.number().nullish(),
    aggregatedOutput: text.nullish()
  }),
  z.object({ type: z.literal('fileChange'), status: text, changes: z.array(z.object({ path: text })) }),
  z.object({
    type: z.literal('mcpToolCall'),
    server: text,
    tool: text,
    status: text.optional(),
    error,
    result: z.object({ content: blocks.optional() }).nullish()
  }),
  z.object({ type: z.literal('dynamicToolCall'), tool: text, status: text.optional(), contentItems: blocks.nullish() }),
  z.object({ type: z.literal('functionCallOutput'), name: text.optional(), output: z.union([text, blocks]) }),
  z.object({ type: z.literal('webSearch'), query: text })
])
export const confirmation = z.object({
  mode: z.literal('form'),
  serverName: text,
  _meta: z.object({
    codex_approval_kind: z.literal('mcp_tool_call'),
    tool_name: text,
    tool_params: z.unknown().optional()
  }),
  requestedSchema: z.object({ properties: z.strictObject({}) })
})
export const questions = z.array(
  z.object({
    id: text,
    question: text.optional(),
    isSecret: z.boolean().optional(),
    options: z.array(z.object({ label: text, description: text.optional() })).nullish()
  })
)
export const command = z.object({
  command: text.min(1),
  reason: text.nullish(),
  cwd: text.nullish(),
  additionalPermissions: z.null().optional(),
  networkApprovalContext: z.null().optional(),
  // Structured alternatives can accompany a one-time acceptance. The
  // request handler only ever selects the exact string 'accept' or 'decline'.
  availableDecisions: z.union([text, record]).array().nullish()
})
export const completed = thread.extend({ status: text, error })
export const started = z.object({ type: text, server: text.optional(), tool: text.optional() })
export const message = z.object({ type: z.literal('agentMessage'), id: text, text })
