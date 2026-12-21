import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserDownloads } from './browser-downloads'

const mocks = vi.hoisted(() => ({ dir: '', show: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.dir },
  shell: { showItemInFolder: mocks.show }
}))

let downloads: BrowserDownloads
const notify = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.dir = mkdtempSync(join(tmpdir(), 'vide-downloads-'))
  downloads = new BrowserDownloads(notify)
})
afterEach(() => {
  downloads.stop()
  vi.useRealTimers()
  rmSync(mocks.dir, { recursive: true, force: true })
})

function start(workspaceId = 'a', tabId = 'tab', name = 'report.pdf') {
  const events = new EventEmitter()
  const item = Object.assign(events, {
    getFilename: () => name,
    getTotalBytes: () => 100,
    getReceivedBytes: () => 50,
    setSavePath: vi.fn(),
    cancel: vi.fn(() => events.emit('done', {}, 'cancelled'))
  })
  downloads.start(workspaceId, tabId, item as unknown as Electron.DownloadItem)
  return item
}

it('keeps names in Downloads and reserves duplicates across tabs and workspaces', () => {
  writeFileSync(join(mocks.dir, 'report.pdf'), 'existing')
  const first = start('a', 'one', '../report.pdf')
  const second = start('b', 'two', '..\\report.pdf')
  expect(first.setSavePath).toHaveBeenCalledWith(join(mocks.dir, 'report (1).pdf'))
  expect(second.setSavePath).toHaveBeenCalledWith(join(mocks.dir, 'report (2).pdf'))
  expect(downloads.list('a', 'two')).toEqual([])
  expect(downloads.list('a')).toHaveLength(1)
})

it('publishes progress, scopes actions and only clears finished entries', async () => {
  const item = start()
  const [row] = downloads.list('a')
  item.emit('updated', {}, 'progressing')
  vi.advanceTimersByTime(100)
  expect(notify).toHaveBeenCalledWith('a', [expect.objectContaining({ receivedBytes: 50 })])
  await expect(downloads.action('b', 'cancel', row.id)).rejects.toThrow('not found')
  await downloads.action('a', 'clear')
  expect(downloads.list('a')).toHaveLength(1)
  await downloads.action('a', 'cancel', row.id)
  expect(item.cancel).toHaveBeenCalledOnce()
  expect(row.state).toBe('cancelled')
  await downloads.action('a', 'clear')
  expect(downloads.list('a')).toEqual([])
})

it('restores completed files, marks unfinished transfers interrupted and leaves files on disk', async () => {
  const item = start()
  const [row] = downloads.list('a')
  writeFileSync(row.savePath, 'data')
  item.emit('done', {}, 'completed')
  start()
  downloads.stop()
  downloads = new BrowserDownloads(notify)
  expect(downloads.list('a').map((r) => r.state)).toEqual(['interrupted', 'completed'])
  await downloads.action('a', 'show', row.id)
  expect(mocks.show).toHaveBeenCalledWith(row.savePath)
  await downloads.action('a', 'clear')
  expect(existsSync(row.savePath)).toBe(true)
})
