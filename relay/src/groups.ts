export interface Group {
  token: string
  machines?: string[]
  revoked?: string[]
}

// Missing or malformed configuration must never make registration public.
export function groups(raw: string | undefined): Group[] {
  if (raw === undefined) return []
  const entries = JSON.parse(raw)
  if (!Array.isArray(entries)) throw new Error('Expected RELAY_TOKENS array')
  const seen = new Set<string>()
  return entries.map((entry) => {
    const group: Group = typeof entry === 'string' ? { token: entry } : entry
    if (typeof group?.token !== 'string' || group.token.length < 32 || /\s/.test(group.token) || seen.has(group.token)) {
      throw new Error('Invalid or duplicate group token')
    }
    for (const ids of [group.machines, group.revoked]) {
      if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && /^[\w-]{16,64}$/.test(id)))) {
        throw new Error('Invalid machine list')
      }
    }
    seen.add(group.token)
    return group
  })
}

export function allows(group: Group, id: string): boolean {
  return (!group.machines || group.machines.includes(id)) && !group.revoked?.includes(id)
}
