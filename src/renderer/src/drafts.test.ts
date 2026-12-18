import { it, expect, vi } from 'vitest'
import { draftStore } from './drafts'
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
