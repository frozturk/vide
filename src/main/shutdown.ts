export interface ChatWork {
  turns: number
  workers: number
  approvals: number
  queued: number
}

export function quitWarning(work: ChatWork, drafts: boolean, terminals: number): string | undefined {
  const lines: string[] = []
  if (work.turns || work.workers) lines.push('Quitting will interrupt active Chat work.')
  if (work.approvals) lines.push('Pending approvals will be cancelled.')
  if (work.queued || drafts) lines.push('Unsent messages and attachments will be lost.')
  if (!lines.length) return
  if (terminals) lines.push('Terminal sessions will keep running in the background.')
  return lines.join(' ')
}
