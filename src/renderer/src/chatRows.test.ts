import { expect, it } from 'vitest'
import type { ChatMessage, Job } from '../../shared/chat'
import { chatRows } from './chatRows'

const notice = (text: string) => ({ role: 'notice' as const, text })

it('collapses consecutive calls in saved chats and counts repeated tools in order', () => {
  const calls = [
    'list_issues',
    'get_issue',
    'get_issue',
    'get_issue',
    'list_comments',
    'list_comments',
    'list_comments'
  ].map((tool) => ({ ...notice('linear · ' + tool), toolTurn: 'one', toolSource: 'linear' }))
  expect(chatRows(calls)).toEqual([
    {
      role: 'calls',
      turn: 'one',
      sources: ['Linear'],
      count: 7,
      tools: [
        { message: calls[0], count: 1 },
        { message: calls[1], count: 3 },
        { message: calls[4], count: 3 }
      ]
    }
  ])
  expect(calls).toHaveLength(7)
})

it('leaves unmarked notices alone regardless of wording', () => {
  const messages = [notice('linear · get_issue'), notice('Read terminal in main'), notice('Approved · Update')]
  expect(chatRows(messages)).toEqual(messages)
})

it('groups by turn across progress updates while keeping messages and approvals visible', () => {
  const call = { ...notice('linear · get_issue'), toolTurn: 'one' }
  const progress = { role: 'assistant' as const, text: 'Checking progress' }
  const decision = notice('Approved · Update')
  const diff = {
    ...notice('Inspected Main'),
    toolTurn: 'one',
    workspaceId: 'w',
    patches: [{ path: 'a', patch: 'diff' }]
  }
  const rows = chatRows([call, progress, decision, diff, { ...call, toolTurn: 'two' }])
  expect(rows).toMatchObject([
    { role: 'calls', count: 2, tools: [{ message: call }, { message: diff }] },
    progress,
    decision,
    { role: 'calls', count: 1, turn: 'two' }
  ])
})

const worker: Job = {
  agentId: 'a',
  workspaceId: 'w',
  name: 'plan',
  kindId: 'codex',
  native: true,
  task: 'Review',
  status: 'busy'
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
    { role: 'worker', job: other, text: second.text },
    reply,
    sent,
    switched,
    reply
  ])
  expect(chatRows(messages, [worker, other])[0]).toMatchObject({ role: 'worker', job: { status: 'busy' } })
})

it('requires a worker event before placing a live card', () => {
  const message = { ...notice('Sent to plan'), agentId: 'a', workspaceId: 'w' }
  expect(chatRows([message], [worker])).toEqual([message])
})

it('never appends unplaced jobs or replaces unrelated notices in trimmed history', () => {
  const messages = [notice('Task update · plan'), { ...launch, workspaceId: 'elsewhere' }, notice('Launch failed')]
  expect(chatRows(messages, [worker])).toEqual(messages)
  expect(chatRows([], [worker])).toEqual([])
  expect(chatRows([launch], [])).toEqual([launch])
})
