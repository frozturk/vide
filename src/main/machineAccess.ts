import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { z } from 'zod'
import type { Machine } from '../shared/machines'
import { runtimeStateFile } from './runtime'

const stored = z.object({
  scope: z.string(),
  grants: z.array(z.object({ id: z.string(), name: z.string(), role: z.enum(['desktop', 'viewer']).optional() }))
})

export function machineAccess() {
  const file = join(app.getPath('userData'), runtimeStateFile('desktop-access'))
  type Grant = Pick<Machine, 'name' | 'role'>
  let grants = new Map<string, Grant>()
  let scope = ''
  const saveGrants = (updated: Map<string, Grant>) => {
    const entries = Array.from(updated, ([id, grant]) => ({ id, ...grant }))
    writeFileSync(file + '.tmp', JSON.stringify({ scope, grants: entries }), { mode: 0o600 })
    renameSync(file + '.tmp', file)
    grants = updated
  }
  function load(key: string) {
    scope = key
    grants.clear()
    if (!key) return
    try {
      const saved = stored.parse(JSON.parse(readFileSync(file, 'utf8')))
      if (saved.scope === key) for (const { id, ...grant } of saved.grants) grants.set(id, grant)
    } catch {
      /* Missing or unreadable grants default to no access. */
    }
  }

  function allow(id: string, machine?: Machine) {
    const updated = new Map(grants)
    if (machine) updated.set(id, { name: machine.name, role: machine.role })
    else updated.delete(id)
    saveGrants(updated)
  }

  function retain(ids: ReadonlySet<string>) {
    const previous = grants.size
    for (const id of grants.keys()) if (!ids.has(id)) grants.delete(id)
    if (previous !== grants.size) {
      try {
        saveGrants(grants)
      } catch {
        console.warn('Could not persist removed devices')
      }
    }
  }

  return {
    load,
    allow,
    retain,
    get grants(): ReadonlyMap<string, Grant> {
      return grants
    },
    get active() {
      return !!scope
    }
  }
}
