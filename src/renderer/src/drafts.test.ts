import { it, expect, vi } from 'vitest'
import { draftStore, reconcileDrafts } from './drafts'
it('reports only draft presence until the last message or attachment clears', () => {
  const drafts = vi.fn()
  vi.stubGlobal('window', { machines: { drafts } })
  try {
    const chat = draftStore('chat'),
      worker = draftStore('worker')
    chat.set('all', 'private')
    worker.set('a', 'task')
    chat.setFiles('all', [{ type: 'text', name: 'file', data: 'body' }])
    worker.set('a', '')
    chat.set('all', '')
    expect(drafts.mock.calls).toEqual([[true]])
    chat.setFiles('all', [])
    expect(drafts.mock.calls).toEqual([[true], [false]])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('drops unreachable drafts without clearing the All projects composer', () => {
  const drafts = vi.fn()
  vi.stubGlobal('window', { machines: { drafts } })
  try {
    const chat = draftStore('chat'),
      worker = draftStore('worker')
    worker.set('job', 'task')
    chat.setFiles('project', [{ type: 'text', name: 'file', data: 'body' }])
    chat.set('all', 'still here')
    const empty = () => ({ projects: [], workspaces: [], workerTabs: [] })
    reconcileDrafts(empty(), empty())
    expect(chat.files('project')).toEqual([])
    expect(worker.get('job')).toBe('')
    expect(chat.get('all')).toBe('still here')
    expect(drafts.mock.calls).toEqual([[true]])
    chat.set('all', '')
    expect(drafts.mock.calls).toEqual([[true], [false]])
  } finally {
    vi.unstubAllGlobals()
  }
})
