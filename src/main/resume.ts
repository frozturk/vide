import { readFileSync, unlinkSync, writeFileSync } from 'fs'
import type { AgentKind } from '../shared/types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Only replay known interactive commands. Custom templates may include a prompt,
// shell operators, or additional work that should never run automatically.
function resumePrefix(kind: Pick<AgentKind, 'id' | 'command'>): string | null {
  const command = kind.command.replace('{prompt}', '').trim()
  if (kind.id === 'claude' && command === 'claude') return 'claude --resume'
  if (kind.id === 'codex' && command === 'codex --no-daemon') return 'codex --no-daemon resume'
  return null
}

// Use the full Vide tab ID, separate from the provider's conversation ID.
// The litemux info path already distinguishes development from packaged Vide.
function resumeFile(info: string, agentId: string): string {
  return `${info}.${agentId}.resume`
}

function transcriptFile(info: string, agentId: string): string {
  return `${info}.${agentId}.transcript`
}

export function claudeTranscriptHint(info: string, agentId: string): string | undefined {
  if (!UUID.test(agentId)) return
  try {
    return readFileSync(transcriptFile(info, agentId), 'utf8')
  } catch {
    return undefined
  }
}

export function resumeEnv(info: string, agentId: string, kindId: string, command: string): Record<string, string> {
  if (!UUID.test(agentId) || !resumePrefix({ id: kindId, command })) return {}
  return { VIDE_RESUME_FILE: resumeFile(info, agentId), VIDE_AGENT_KIND: kindId }
}

export function conversationId(info: string, agentId: string): string | null {
  if (!UUID.test(agentId)) return null
  try {
    const id = readFileSync(resumeFile(info, agentId), 'utf8')
    return UUID.test(id) ? id : null
  } catch {
    return null
  }
}

export function rememberConversation(info: string, agentId: string, threadId: string): void {
  if (!UUID.test(agentId) || !UUID.test(threadId)) throw new Error('Invalid conversation ID')
  writeFileSync(resumeFile(info, agentId), threadId, { mode: 0o600 })
}

export function resumeCommand(info: string, agentId: string, kind: Pick<AgentKind, 'id' | 'command'>): string | null {
  const prefix = resumePrefix(kind)
  const id = prefix && conversationId(info, agentId)
  return id ? `${prefix} ${id}` : null
}

export function forgetConversation(info: string, agentId: string): void {
  if (!UUID.test(agentId)) return
  for (const path of [resumeFile(info, agentId), transcriptFile(info, agentId)]) {
    try {
      unlinkSync(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[vide/resume] Cleanup failed', error)
    }
  }
}
