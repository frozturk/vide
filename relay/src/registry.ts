import { DurableObject } from 'cloudflare:workers'

export const random = () => crypto.randomUUID().replaceAll('-', '')
export const secret = () => random() + random()
export async function digest(value: string) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
}

type Network = { id: string; name: string }
type Key = { id: string; name: string }

// Only this singleton knows the mapping from enrollment key hashes to networks.
export class Registry extends DurableObject<unknown> {
  private sql = this.ctx.storage.sql

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS networks (
        id TEXT PRIMARY KEY, name TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS enrollment_keys (
        id TEXT PRIMARY KEY, network_id TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
        name TEXT NOT NULL, hash TEXT UNIQUE NOT NULL
      );
      CREATE INDEX IF NOT EXISTS keys_network ON enrollment_keys(network_id);
    `)
  }

  resolve(hash: string) {
    return (
      this.sql.exec<{ network_id: string }>('SELECT network_id FROM enrollment_keys WHERE hash = ?', hash).toArray()[0]
        ?.network_id ?? null
    )
  }

  list() {
    return this.sql.exec<Network>('SELECT id, name FROM networks ORDER BY rowid').toArray()
  }

  details(id: string) {
    const row = this.sql.exec<Network>('SELECT * FROM networks WHERE id = ?', id).toArray()[0]
    if (!row) return null
    const keys = this.sql
      .exec<Key>('SELECT id, name FROM enrollment_keys WHERE network_id = ? ORDER BY rowid', id)
      .toArray()
    return { name: row.name, keys }
  }

  create(name: string) {
    const id = random()
    this.sql.exec('INSERT INTO networks VALUES (?, ?)', id, name)
    return id
  }

  rename(id: string, name: string) {
    return this.sql.exec('UPDATE networks SET name = ? WHERE id = ?', name, id).rowsWritten > 0
  }

  async issue(id: string, name: string) {
    const value = secret()
    const hash = await digest(value)
    const result = this.sql.exec(
      'INSERT INTO enrollment_keys SELECT ?, id, ?, ? FROM networks WHERE id = ?',
      random(),
      name,
      hash,
      id
    )
    return result.rowsWritten ? value : null
  }

  revokeKey(id: string, key: string) {
    return this.sql.exec('DELETE FROM enrollment_keys WHERE network_id = ? AND id = ?', id, key).rowsWritten > 0
  }

  remove(id: string) {
    this.sql.exec('DELETE FROM networks WHERE id = ?', id)
  }
}
