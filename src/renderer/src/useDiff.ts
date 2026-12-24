import { useEffect, useState } from 'react'
import type { DiffResult, GitCommit, VideApi } from '../../shared/types'

interface Query {
  cwd: string
  ref: string | null
  fullFile: boolean
  allChanges: boolean
}

// Poll serially so slow Git commands never overlap. Capture the hash first
// so a change made during the diff will be picked up on the next poll.
export function watchDiff(
  api: Pick<VideApi, 'diffStatusHash' | 'diffGet'>,
  query: Query,
  publish: (result: DiffResult) => void
) {
  const { cwd, ref, fullFile, allChanges } = query
  let stopped = false
  let lastHash: string | undefined
  let timer: ReturnType<typeof setTimeout>
  async function poll() {
    try {
      const hash = ref ? undefined : await api.diffStatusHash(cwd).catch(() => undefined)
      if (stopped || (hash !== undefined && hash === lastHash)) return
      const result = await api.diffGet(cwd, ref ?? undefined, fullFile, allChanges)
      if (stopped) return
      lastHash = result.kind === 'error' ? undefined : hash
      publish(result)
    } catch (error) {
      lastHash = undefined
      if (!stopped) publish({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (!stopped && !ref) timer = setTimeout(poll, 2000)
    }
  }
  void poll()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

export function useDiff(
  cwd: string | null,
  ref: string | null,
  fullFile: boolean,
  allChanges: boolean,
  visible: boolean
) {
  const [result, setResult] = useState<DiffResult | null>(null)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!cwd) {
      setLoading(false)
      setResult({ kind: 'no-repo' })
      return
    }
    if (!visible) return
    setLoading(true)
    return watchDiff(window.vide, { cwd, ref, fullFile, allChanges }, (next) => {
      setResult(next)
      setLoading(false)
      const files = next.kind === 'ok' ? next.files : []
      setSelectedPath((prev) => (files.some((f) => f.path === prev) ? prev : (files[0]?.path ?? null)))
    })
  }, [cwd, ref, fullFile, allChanges, revision, visible])

  function move(delta: number) {
    if (result?.kind !== 'ok' || !result.files.length) return
    const index = result.files.findIndex((f) => f.path === selectedPath)
    setSelectedPath(result.files[Math.min(result.files.length - 1, Math.max(0, index + delta))].path)
  }
  const selected = result?.kind === 'ok' ? result.files.find((f) => f.path === selectedPath) : undefined
  return { result, selected, selectedPath, setSelectedPath, loading, move, refresh: () => setRevision((v) => v + 1) }
}

export function useCommits(cwd: string | null) {
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [skip, setSkip] = useState(0)
  useEffect(() => {
    if (!cwd) return
    let cancelled = false
    setHasMore(false)
    void window.vide
      .gitLog(cwd, skip)
      .then((page) => {
        if (cancelled) return
        setCommits((prev) => (skip ? [...prev, ...page] : page))
        setHasMore(page.length === 10)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [cwd, skip])
  return { commits, hasMore, loadMore: () => setSkip(commits.length) }
}
