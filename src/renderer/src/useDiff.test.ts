import { afterEach, expect, it, vi } from 'vitest'
import type { DiffResult } from '../../shared/types'
import { watchDiff } from './useDiff'

const query = { cwd: '/project/.vide/worktrees/task', ref: null, allChanges: true, fullFile: false }
afterEach(() => {
  vi.useRealTimers()
})

it('ignores a late result when switching commits and stops polling after cleanup', async () => {
  vi.useFakeTimers()
  const publish = vi.fn()
  let finish!: (result: DiffResult) => void
  const diffGet = vi.fn(
    () =>
      new Promise<DiffResult>((resolve) => {
        finish = resolve
      })
  )
  const api = { diffGet, diffStatusHash: vi.fn(async () => 'hash') }
  const stop = watchDiff(api, query, publish)
  await vi.advanceTimersByTimeAsync(5000)
  expect(diffGet).toHaveBeenCalledExactlyOnceWith(query.cwd, undefined, false, true)
  stop()
  finish({ kind: 'no-repo' })
  await vi.advanceTimersByTimeAsync(5000)
  expect(publish).not.toHaveBeenCalled()
  expect(api.diffStatusHash).toHaveBeenCalledTimes(1)
})

it('only reloads a working diff when its status changes', async () => {
  vi.useFakeTimers()
  const diffGet = vi.fn(async () => ({ kind: 'no-repo' as const }))
  const diffStatusHash = vi.fn(async () => 'first')
  const stop = watchDiff({ diffGet, diffStatusHash }, query, vi.fn())
  await vi.advanceTimersByTimeAsync(2500)
  expect(diffGet).toHaveBeenCalledTimes(1)
  diffStatusHash.mockResolvedValue('second')
  await vi.advanceTimersByTimeAsync(2000)
  expect(diffGet).toHaveBeenCalledTimes(2)
  stop()
})

it('restores the same diff after the connection drops during polling', async () => {
  vi.useFakeTimers()
  const result = { kind: 'ok' as const, base: 'HEAD', basis: 'head' as const, files: [], truncated: 0 }
  const publish = vi.fn()
  const diffGet = vi.fn(async () => result)
  const diffStatusHash = vi.fn(async () => 'unchanged')
  const stop = watchDiff({ diffGet, diffStatusHash }, query, publish)
  await vi.advanceTimersByTimeAsync(0)
  expect(publish).toHaveBeenLastCalledWith(result)
  diffStatusHash.mockRejectedValueOnce(new Error('offline'))
  diffGet.mockRejectedValueOnce(new Error('offline'))
  await vi.advanceTimersByTimeAsync(2000)
  expect(publish).toHaveBeenLastCalledWith({ kind: 'error', message: 'offline' })
  await vi.advanceTimersByTimeAsync(2000)
  expect(publish).toHaveBeenLastCalledWith(result)
  stop()
})
