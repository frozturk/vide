import { expect, it } from 'vitest'
import { chatRows } from './chatRows'

const notice = (text: string) => ({ role: 'notice' as const, text })

it('collapses consecutive calls in saved chats and counts repeated tools in order', () => {
  const calls = ['list_issues', 'get_issue', 'get_issue', 'get_issue', 'list_comments', 'list_comments', 'list_comments']
    .map((tool) => notice('linear · ' + tool))
  expect(chatRows(calls)).toEqual([{
    role: 'calls', server: 'linear', count: 7,
    tools: [{ name: 'list_issues', count: 1 }, { name: 'get_issue', count: 3 }, { name: 'list_comments', count: 3 }]
  }])
  expect(calls).toHaveLength(7)
})

it('keeps messages, decisions, failures and workspace actions outside groups', () => {
  const call = notice('linear · get_issue')
  const boundaries = [
    { role: 'assistant' as const, text: call.text }, { role: 'user' as const, text: call.text },
    notice('Codex · Yes'), notice('Approved · Update'), notice('Declined · Save'),
    notice('linear · MCP connection failed'), { ...call, retry: true }, { ...call, workspaceId: 'w' }
  ]
  for (const boundary of boundaries) {
    const rows = chatRows([call, boundary, call])
    expect(rows).toHaveLength(3)
    expect(rows[1]).toBe(boundary)
  }
  expect(chatRows([call, notice('github · list_issues'), call])).toHaveLength(3)
})
