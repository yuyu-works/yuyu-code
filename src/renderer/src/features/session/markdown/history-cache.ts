type HistoryRelease = (sessionId: string, dropped: ReadonlySet<string>) => void

// Renderers register only when loaded, so the store never imports their dependencies.
const releases = new Set<HistoryRelease>()

export function onHistoryRelease(release: HistoryRelease): () => void {
  releases.add(release)
  return () => {
    releases.delete(release)
  }
}

export function releaseHistoryCaches(sessionId: string, dropped: ReadonlySet<string>): void {
  if (!dropped.size) return
  for (const release of releases) release(sessionId, dropped)
}
