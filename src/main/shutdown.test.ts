import { it, expect } from 'vitest'
import { quitWarning } from './shutdown'
const idle = { turns: 0, workers: 0, approvals: 0, queued: 0 }
it('quits silently when only terminals survive', () => {
  expect(quitWarning(idle, false, 0)).toBeUndefined()
  expect(quitWarning(idle, false, 3)).toBeUndefined()
})
it('warns once about work, decisions and unsent content', () => {
  for (const key of Object.keys(idle)) expect(quitWarning({ ...idle, [key]: 1 }, false, 0)).toBeTruthy()
  expect(quitWarning(idle, true, 0)).toContain('Unsent')
  const message = quitWarning({ turns: 1, workers: 2, approvals: 1, queued: 1 }, true, 2)
  for (const word of ['interrupt', 'approvals', 'Unsent', 'background']) expect(message).toContain(word)
})
