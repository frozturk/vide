import type { DiffComparison } from './types'

export function comparisonLabel({ basis, base }: DiffComparison): string {
  const short = base.slice(0, 8)
  switch (basis) {
    case 'starting-commit':
      return 'Since start ' + short
    case 'merge-base':
      return 'Since merge base ' + short
    case 'working-tree-only':
      return 'Base unavailable · uncommitted only'
    case 'head':
      return 'Uncommitted only'
    case 'commit':
      return 'Commit changes'
  }
}
