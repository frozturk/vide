import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { chatDrafts as chat, agentDrafts as worker, reconcileDrafts } from './drafts'

const drafts = vi.fn()
const file = { type: 'text' as const, name: 'file', data: 'body' }
const empty = { projects: [], workspaces: [], agents: [], workerTabs: [] }
const workspace = { id: 'w', projectId: 'p', kind: 'worktree' as const, name: 'Task', path: '/task', createdAt: 1 }
const tab = { agentId: 'job', workspaceId: 'w', kindId: 'codex', title: 'Task', scope: 'all', status: 'idle' as const }
const agent = { id: 'job', workspaceId: 'w', kindId: 'codex', cwd: '/task' }
beforeEach(() => {
  drafts.mockClear()
  vi.stubGlobal('window', { machines: { drafts } })
})
afterEach(() => {
  reconcileDrafts(empty)
  chat.clear('all')
  vi.unstubAllGlobals()
})

it('reports only draft presence until the last message or attachment clears', () => {
  chat.set('all', 'private')
  worker.set('job', 'task')
  chat.addFiles('all', [file])
  worker.clear('job')
  chat.set('all', '')
  expect(drafts.mock.calls).toEqual([[true]])
  chat.removeFile('all', file)
  expect(drafts.mock.calls).toEqual([[true], [false]])
})

it('drops unreachable drafts without clearing the All projects composer', () => {
  worker.set('job', 'task')
  chat.addFiles('project', [file])
  chat.set('all', 'still here')
  reconcileDrafts(empty)
  expect(chat.get('project').files).toEqual([])
  expect(worker.get('job').text).toBe('')
  expect(chat.get('all').text).toBe('still here')
  expect(drafts.mock.calls).toEqual([[true]])
})

it('tracks compact terminal drafts by agent until sent or closed', () => {
  const other = { ...agent, id: 'shell' }
  worker.set(agent.id, 'first')
  worker.set(other.id, 'second')
  reconcileDrafts({ ...empty, agents: [agent, other] })
  expect(worker.get(agent.id).text).toBe('first')
  worker.sent(agent.id, worker.get(agent.id))
  expect(worker.get(other.id).text).toBe('second')
  expect(drafts.mock.calls).toEqual([[true]])
  reconcileDrafts({ ...empty, agents: [agent] })
  expect(worker.get(other.id).text).toBe('')
  expect(drafts.mock.calls).toEqual([[true], [false]])
})

it('retains the same worker draft and quit warning through both directions of a handoff', () => {
  const workspaceState = { ...empty, workspaces: [workspace] }
  const native = { ...workspaceState, workerTabs: [tab] }
  worker.set('job', 'follow up')
  reconcileDrafts(native)
  reconcileDrafts({ ...workspaceState, agents: [agent] })
  reconcileDrafts(native)
  expect(worker.get('job').text).toBe('follow up')
  expect(drafts.mock.calls).toEqual([[true]])
  reconcileDrafts(workspaceState)
  expect(worker.get('job').text).toBe('')
  expect(drafts.mock.calls).toEqual([[true], [false]])
})

it('removes only submitted files even after the composer remounts or a file is re-added', () => {
  chat.set('all', 'first')
  chat.addFiles('all', [file])
  const submitted = chat.get('all')
  const replacement = { ...file }
  chat.removeFile('all', file)
  chat.addFiles('all', [replacement])
  chat.set('all', 'second')
  chat.sent('all', submitted)
  expect(chat.get('all')).toMatchObject({ text: 'second', files: [replacement] })
  expect(drafts.mock.calls).toEqual([[true]])
})

it('preserves new attachments when a previous send finishes', () => {
  chat.set('all', 'first')
  chat.addFiles('all', [file])
  const submitted = chat.get('all')
  const next = { ...file, name: 'next' }
  chat.addFiles('all', [next])
  chat.sent('all', submitted)
  expect(chat.get('all')).toMatchObject({ text: '', files: [next] })
  expect(drafts.mock.calls).toEqual([[true]])
})

it('keeps identical text entered again while a submission is pending', () => {
  chat.set('all', 'continue')
  const submitted = chat.get('all')
  chat.set('all', '')
  chat.set('all', 'continue')
  chat.sent('all', submitted)
  expect(chat.get('all').text).toBe('continue')
  expect(drafts.mock.calls).toEqual([[true], [false], [true]])
})
