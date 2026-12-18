import { beforeEach, expect, it, vi } from 'vitest'

const app = vi.hoisted(() => ({
  requestSingleInstanceLock: vi.fn(),
  quit: vi.fn(),
  whenReady: vi.fn(() => new Promise<void>(() => {})),
  on: vi.fn()
}))
vi.mock('electron', () => ({ app }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})

it('quits a duplicate launch before startup or session cleanup', async () => {
  app.requestSingleInstanceLock.mockReturnValue(false)
  await import('./index')
  expect(app.quit).toHaveBeenCalledOnce()
  expect(app.whenReady).not.toHaveBeenCalled()
  expect(app.on).not.toHaveBeenCalled()
})

it('starts the instance holding the lock and listens for later launches', async () => {
  app.requestSingleInstanceLock.mockReturnValue(true)
  await import('./index')
  expect(app.quit).not.toHaveBeenCalled()
  expect(app.whenReady).toHaveBeenCalledOnce()
  expect(app.on).toHaveBeenCalledWith('second-instance', expect.any(Function))
})
