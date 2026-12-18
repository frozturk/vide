import type { Handlers } from '../../shared/channels'
import {
  checkoutBranch,
  getDiff,
  gitLog,
  gitSummary,
  listBranches,
  listWorktreeBranches,
  repoRoot,
  statusHash,
  worktreeStatus
} from '../git'
import { loadState } from '../state'

export function gitHandlers() {
  return {
    'diff:get': async (p) => {
      const base = p.allChanges ? loadState().workspaces.find((w) => w.path === p.cwd)?.baseSha : undefined
      return getDiff(p.cwd, p.ref, p.full, p.allChanges, base)
    },
    'diff:statusHash': (p) => statusHash(p.cwd),
    'git:log': (p) => gitLog(p.cwd, p.skip),
    'git:summary': (p) => gitSummary(p.cwd),
    'git:repoRoot': (p) => repoRoot(p.cwd),
    'git:branches': (p) => listBranches(p.cwd),
    'git:worktreeBranches': (p) => listWorktreeBranches(p.cwd),
    'git:checkout': (p) => checkoutBranch(p.cwd, p.branch),
    'git:worktreeStatus': (p) => worktreeStatus(p.path, p.baseSha)
  } satisfies Partial<Handlers>
}
