import { randomUUID } from 'crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'

// Replace the target of a linked configuration, preserving the link itself.
// Resolving a dangling link must fail instead of treating it as a new profile.
export function readConfigFile(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry?.isSymbolicLink()) path = realpathSync(path)
  return { path, raw: entry ? readFileSync(path, 'utf8') : undefined }
}

export function replaceConfigFile(path: string, raw: string): void {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, raw, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(tmp, { force: true })
    throw error
  }
}
