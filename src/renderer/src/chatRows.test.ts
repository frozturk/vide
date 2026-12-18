import { expect, it } from 'vitest'
import type { ChatMessage, Job } from '../../shared/chat'
import { chatRows } from './chatRows'

const notice = (text: string) => ({ role: 'notice' as const, text })

it('collapses consecutive calls in saved chats and counts repeated tools in order', () => {
  const calls = ['list_issues', 'get_issue', 'get_issue', 'get_issue', 'list_comments', 'list_comments', 'list_comments']
    .map((tool) => notice('linear · ' + tool))
  expect(chatRows(calls)).toEqual([{
    role: 'calls', sources: ['Linear'], count: 7,
    tools: [{ message: calls[0], count: 1 }, { message: calls[1], count: 3 }, { message: calls[4], count: 3 }]
  }])
  expect(calls).toHaveLength(7)
})

it('hides saved MCP startup noise without hiding actual calls or failures', () => {
  const failed = notice('github · MCP connection failed')
  const auth = notice('linear · Sign in again through Codex')
  const error = { ...failed, retry: true }
  const reply = { ...failed, role: 'assistant' as const }
  const call = notice('linear · list_issues')
  expect(chatRows([failed, failed, auth, call, reply, error])).toEqual([
    { role: 'calls', sources: ['Linear'], count: 1, tools: [{ message: call, count: 1 }] }, reply, error
  ])
})

it('keeps messages, decisions, failures and workspace actions outside groups', () => {
  const call = notice('linear · get_issue')
  const boundaries = [
    { role: 'assistant' as const, text: call.text }, { role: 'user' as const, text: call.text },
    notice('Codex · Yes'), notice('Approved · Update'), notice('Declined · Save'),
    notice('linear · Tool failed'), { ...call, retry: true }, { ...call, workspaceId: 'w' }
  ]
  for (const boundary of boundaries) {
    const rows = chatRows([call, boundary, call])
    expect(rows).toHaveLength(3)
    expect(rows[1]).toBe(boundary)
  }
})

it('combines mixed calls in older transcripts and preserves inspection details', () => {
  const calls = Array.from({ length: 6 }, () => notice('linear · get_issue'))
  const check = { ...notice('Checked workspaces'), detail: 'Main' }
  const terminal = notice('Read terminal in phase-updates')
  const rows = chatRows([...calls, check, ...calls, ...calls, check, ...calls, terminal])
  expect(rows).toEqual([{
    role: 'calls', sources: ['Linear', 'Vide'], count: 27,
    tools: [
      { message: calls[0], count: 6 }, { message: check, count: 1 },
      { message: calls[0], count: 12 }, { message: check, count: 1 },
      { message: calls[0], count: 6 }, { message: terminal, count: 1 }
    ]
  }])
})

it('groups by turn across progress updates while keeping messages and approvals visible', () => {
  const call = { ...notice('linear · get_issue'), toolTurn: 'one' }
  const progress = { role: 'assistant' as const, text: 'Checking progress' }
  const decision = notice('Approved · Update')
  const diff = { ...notice('Inspected Main'), toolTurn: 'one', workspaceId: 'w', patches: [{ path: 'a', patch: 'diff' }] }
  const rows = chatRows([call, progress, decision, diff, { ...call, toolTurn: 'two' }])
  expect(rows).toMatchObject([
    { role: 'calls', count: 2, tools: [{ message: call }, { message: diff }] },
    progress, decision, { role: 'calls', count: 1, turn: 'two' }
  ])
})

const worker: Job = {
  agentId: 'a', workspaceId: 'w', name: 'plan', kindId: 'codex', native: true, task: 'Review', status: 'busy'
}
const launch: ChatMessage = { ...notice('Started a worker'), agentId: 'a', workspaceId: 'w', workerEvent: 'started' }

it('keeps each worker at its launch even when the jobs reorder and change mode', () => {
  const other = { ...worker, native: false, agentId: 'b' }
  const second = { ...launch, agentId: 'b' }
  const reply = { role: 'assistant' as const, text: 'Started both.' }
  const sent = { ...launch, workerEvent: 'sent' as const, text: 'Sent to plan' }
  const switched = { ...launch, workerEvent: 'switched' as const, text: 'plan · Continued in terminal' }
  const messages = [launch, second, reply, sent, switched, reply]
  const finished = { ...worker, native: false, status: 'finished' as const }
  expect(chatRows(messages, [other, finished])).toEqual([
    { role: 'worker', job: finished, text: launch.text },
    { role: 'worker', job: other, text: second.text }, reply, sent, switched, reply
  ])
  expect(chatRows(messages, [worker, other])[0]).toMatchObject({ role: 'worker', job: { status: 'busy' } })
})

it('matches older saved launches, handoffs and sends without turning a proposal into a live card', () => {
  const proposal = { ...notice('vide / plan · codex'), agentId: 'a', workspaceId: 'w' }
  for (const text of ['vide / plan · codex started', 'plan · Continued in chat', 'Sent to plan']) {
    const confirmed = { ...proposal, text }
    expect(chatRows([proposal, confirmed], [worker])).toEqual([proposal, { role: 'worker', job: worker, text }])
  }
})

it('never appends unplaced jobs or replaces unrelated notices in trimmed history', () => {
  const messages = [notice('Task update · plan'), { ...launch, workspaceId: 'elsewhere' }, notice('Launch failed')]
  expect(chatRows(messages, [worker])).toEqual(messages)
  expect(chatRows([], [worker])).toEqual([])
  expect(chatRows([launch], [])).toEqual([launch])
})
