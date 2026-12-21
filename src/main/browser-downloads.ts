import { app, shell } from 'electron'
import { randomUUID } from 'crypto'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { basename, extname, join } from 'path'
import { browserDownload } from '../shared/contracts'
import type { BrowserDownload, DownloadAction } from '../shared/types'
import { runtimeStateFile } from './runtime'

function safeFilename(input: string): string {
  const name = basename(input.replaceAll('\\', '/'))
    .replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return 'download'
  // Leave room for duplicate suffixes and Chromium's temporary extension.
  if (Buffer.byteLength(name) <= 220) return name
  const ext = extname(name)
  return Array.from(basename(name, ext)).slice(0, 45).join('') + (Buffer.byteLength(ext) <= 40 ? ext : '')
}

export class BrowserDownloads {
  private readonly file = join(app.getPath('userData'), runtimeStateFile('browser-downloads'))
  private readonly dir = app.getPath('downloads')
  private rows: BrowserDownload[] = []
  private active = new Map<string, Electron.DownloadItem>()
  private timer?: ReturnType<typeof setTimeout>
  private dirty = new Set<string>()

  constructor(private notify: (workspaceId: string, items: BrowserDownload[]) => void) {
    try {
      const rows = browserDownload.array().parse(JSON.parse(readFileSync(this.file, 'utf8')))
      this.rows = rows.filter((row) => row.savePath === join(this.dir, row.filename))
      for (const row of this.rows) if (row.state === 'progressing') row.state = 'interrupted'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('[browser] download history unavailable', error)
    }
  }

  list(workspaceId: string, tabId?: string): BrowserDownload[] {
    return this.rows.filter((row) => row.workspaceId === workspaceId && (tabId === undefined || row.tabId === tabId))
  }

  private changed(workspaceId: string, persist = true): void {
    // Progress is live only. Persist starts and final states, never signed URLs or cookies.
    if (persist) {
      let finished = 0
      this.rows = this.rows.filter(
        (row) => row.workspaceId !== workspaceId || this.active.has(row.id) || ++finished <= 200
      )
      try {
        writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
        renameSync(this.file + '.tmp', this.file)
      } catch (error) {
        console.error('[browser] download history save failed', error)
      }
    }
    this.dirty.add(workspaceId)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      for (const id of this.dirty) this.notify(id, this.list(id))
      this.dirty.clear()
    }, 100)
  }

  private destination(input: string): string {
    const name = safeFilename(input)
    const ext = extname(name)
    const stem = basename(name, ext)
    // Electron may not have created a file yet for another in-flight transfer.
    const reserved = new Set(
      this.rows.filter((row) => this.active.has(row.id)).map((row) => row.filename.normalize().toLowerCase())
    )
    for (let n = 0; ; n++) {
      const filename = n ? stem + ' (' + n + ')' + ext : name
      const path = join(this.dir, filename)
      if (!reserved.has(filename.normalize().toLowerCase()) && !lstatSync(path, { throwIfNoEntry: false })) return path
    }
  }

  start(workspaceId: string, tabId: string, item: Electron.DownloadItem): void {
    const savePath = this.destination(item.getFilename())
    item.setSavePath(savePath)
    const row: BrowserDownload = {
      id: randomUUID(),
      workspaceId,
      tabId,
      savePath,
      filename: basename(savePath),
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      startedAt: Date.now()
    }
    this.active.set(row.id, item)
    this.rows.unshift(row)
    this.changed(workspaceId)
    const progress = (): void => {
      row.receivedBytes = item.getReceivedBytes()
      row.totalBytes = item.getTotalBytes()
    }
    item.on('updated', () => {
      if (!this.active.has(row.id)) return
      progress()
      this.changed(workspaceId, false)
    })
    item.once('done', (_event, state) => {
      if (!this.active.delete(row.id)) return
      progress()
      row.state = state
      this.changed(workspaceId)
    })
  }

  async action(workspaceId: string, action: DownloadAction, id?: string): Promise<void> {
    if (action === 'clear') {
      this.rows = this.rows.filter((row) => row.workspaceId !== workspaceId || this.active.has(row.id))
      this.changed(workspaceId)
      return
    }
    const row = this.list(workspaceId).find((row) => row.id === id)
    if (!row) throw new Error('Download not found in workspace')
    if (action === 'cancel') {
      this.active.get(row.id)?.cancel()
      return
    }
    if (row.state !== 'completed' || !lstatSync(row.savePath, { throwIfNoEntry: false })?.isFile())
      throw new Error('Downloaded file is unavailable')
    if (action === 'show') shell.showItemInFolder(row.savePath)
    else {
      const error = await shell.openPath(row.savePath)
      if (error) throw new Error(error)
    }
  }

  removeWorkspace(workspaceId: string): void {
    const rows = this.list(workspaceId)
    if (!rows.length) return
    for (const row of rows) {
      const item = this.active.get(row.id)
      this.active.delete(row.id)
      item?.cancel()
    }
    this.rows = this.rows.filter((row) => row.workspaceId !== workspaceId)
    this.changed(workspaceId)
  }

  stop(): void {
    clearTimeout(this.timer)
    const items = [...this.active.values()]
    this.active.clear()
    for (const item of items) item.cancel()
  }
}
