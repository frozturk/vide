import { lstatSync } from 'fs'
import { resolve, sep } from 'path'

// Reserve a checkout across awaits (including lifecycle approvals). Other
// workspaces remain available, and no store transaction spans an await.
const reserved = new Set<string>()

function key(path: string) {
  const full = resolve(path)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

export function samePath(a: string, b: string): boolean {
  return key(a) === key(b)
}

export function withinCheckout(path: string, checkout: string): boolean {
  return samePath(path, checkout) || key(path).startsWith(key(checkout) + sep)
}

// A missing checkout leaves only the inventory record. Propagate permission
// and other filesystem errors so they never cause a record to be discarded.
export function checkoutMissing(path: string) {
  return !lstatSync(path, { throwIfNoEntry: false })
}

export function inUse(path: string): boolean {
  return reserved.has(key(path))
}

export async function withWorkspace<T>(path: string, run: () => Promise<T>): Promise<T> {
  const id = key(path)
  if (reserved.has(id)) throw new Error('Workspace operation in progress. Try again when it finishes.')
  reserved.add(id)
  try {
    return await run()
  } finally {
    reserved.delete(id)
  }
}

// Concurrent creations in a project are independent. Keep the parent around
// until Git and setup have finished and each new workspace is registered.
const creating = new Map<string, number>()

export function creatingWorkspace(projectId: string): boolean {
  return creating.has(projectId)
}

export async function duringCreation<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  creating.set(projectId, (creating.get(projectId) ?? 0) + 1)
  try {
    return await run()
  } finally {
    const remaining = creating.get(projectId)! - 1
    if (remaining) creating.set(projectId, remaining)
    else creating.delete(projectId)
  }
}
