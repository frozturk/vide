import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { broadcast } from './clients'
import { samePath } from './services/workspaceAccess'
import type { RecentDir } from '../shared/types'

function recentPath(): string {
  return join(app.getPath('userData'), 'recent.json')
}

export function loadRecent(): RecentDir[] {
  const file = recentPath()
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed)
      ? parsed.filter(
          (d: RecentDir) =>
            typeof d?.path === 'string' && Number.isFinite(d.lastUsed) && !/[\\/]\.vide[\\/]worktrees[\\/]/.test(d.path)
        )
      : []
  } catch {
    return []
  }
}

export function recordRecent(path: string): void {
  try {
    const file = recentPath()
    const dirs = [{ path, lastUsed: Date.now() }, ...loadRecent().filter((d) => !samePath(d.path, path))].slice(0, 12)
    writeFileSync(file + '.tmp', JSON.stringify(dirs, null, 2), { mode: 0o600 })
    renameSync(file + '.tmp', file)
    broadcast('recent:changed', dirs)
  } catch (err) {
    console.error('recent save failed', err)
  }
}
