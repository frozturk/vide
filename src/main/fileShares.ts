import { randomUUID } from 'crypto'
import { constants, type BigIntStats } from 'fs'
import { open, realpath, stat } from 'fs/promises'
import { basename, isAbsolute } from 'path'
import { sharedFileName } from '../shared/contracts'
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, MAX_SHARES, type FileOffer } from '../shared/fileShares'
import { broadcastTo, post } from './clients'

const LIFETIME = 30 * 60 * 1000

interface SharedFile {
  agentId: string
  offer: FileOffer
  path: string
  stats: BigIntStats
  version: string
  timer: NodeJS.Timeout
}

function sameVersion(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

export class FileShares {
  private files = new Map<string, SharedFile>()

  constructor(private views: ReadonlyMap<string, string | null>) {}

  private list(agentId: string) {
    const files = Array.from(this.files.values())
      .filter((file) => file.agentId === agentId && file.offer.expiresAt > Date.now())
      .map((file) => file.offer)
      .reverse()
    return { agentId, files }
  }

  sync(client: string, agentId: string) {
    const list = this.list(agentId)
    if (list.files.length) post(client, 'shares:changed', list)
  }

  private notify(agentId: string) {
    broadcastTo('shares:changed', this.list(agentId), (client) => this.views.get(client) === agentId)
  }

  async add(agentId: string, source: string) {
    if (typeof source !== 'string' || !isAbsolute(source)) throw new Error('Expected an absolute file path')
    const name = sharedFileName.parse(basename(source))
    const path = await realpath(source)
    const stats = await stat(path, { bigint: true })
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) throw new Error('Expected a regular file up to 8 MiB')
    // Re-sharing a path renews its offer rather than adding a duplicate.
    for (const [id, file] of this.files) {
      if (file.agentId === agentId && file.path === path) {
        clearTimeout(file.timer)
        this.files.delete(id)
      }
    }
    if (this.files.size >= MAX_SHARES)
      throw new Error('Sharing limit reached. Run vide unshare or wait for files to expire.')
    const id = randomUUID()
    const offer = { id, name, size: Number(stats.size), expiresAt: Date.now() + LIFETIME }
    const timer = setTimeout(() => {
      this.files.delete(id)
      this.notify(agentId)
    }, LIFETIME).unref()
    this.files.set(id, { agentId, offer, path, stats, version: randomUUID(), timer })
    this.notify(agentId)
  }

  clear(agentId: string) {
    const before = this.files.size
    for (const [id, file] of this.files) {
      if (file.agentId !== agentId) continue
      clearTimeout(file.timer)
      this.files.delete(id)
    }
    if (before !== this.files.size) this.notify(agentId)
  }

  private available(client: string, id: string) {
    const file = this.files.get(id)
    if (!file || this.views.get(client) !== file.agentId || file.offer.expiresAt <= Date.now())
      throw new Error('This file is no longer shared')
    return file
  }

  async read(client: string, id: string, offset: number) {
    const file = this.available(client, id)
    if (offset < 0 || offset % FILE_CHUNK_BYTES !== 0) throw new Error('Invalid file offset')
    try {
      // Allow normal edits and atomic saves, but never follow a replacement
      // symlink. Verify the opened file before and after each bounded read.
      if ((await realpath(file.path)) !== file.path) throw new Error()
      const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stats = await handle.stat({ bigint: true })
        const size = Number(stats.size)
        if (!stats.isFile() || size > MAX_FILE_BYTES || offset > size) throw new Error()
        const chunk = Buffer.alloc(Math.min(FILE_CHUNK_BYTES, size - offset))
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
        if (bytesRead !== chunk.length || !sameVersion(stats, await handle.stat({ bigint: true }))) throw new Error()
        this.available(client, id)
        if (!sameVersion(file.stats, stats)) {
          file.stats = stats
          file.version = randomUUID()
          file.offer.size = size
          this.notify(file.agentId)
        }
        return { data: chunk.toString('base64'), size, version: file.version }
      } finally {
        await handle.close()
      }
    } catch {
      // Filesystem errors can contain private host paths.
      throw new Error('File changed or unavailable. Open it again.')
    }
  }
}
