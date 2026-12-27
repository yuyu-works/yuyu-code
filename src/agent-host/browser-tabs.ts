// Tracks each session's currently open browser tabs reported by the host's desktop window
// ('main') and paired desktop apps (by port id), so any connected client can list and reference
// them without leaking across sessions or leaving stale tabs after a window or app disconnects.

import { randomUUID } from 'node:crypto'
import {
  sameSessionBrowserTabs,
  type BrowserTabSelection,
  type SessionBrowserTab,
} from '@shared/browser'

/** Source id used for the host's own desktop window reports over the main control channel. */
export const MAIN_BROWSER_SOURCE = 'main'

interface ReportedEntry {
  tabs: SessionBrowserTab[]
  seq: number
  revision?: number
  /** Desktop-local id to the id shown to viewers for the lifetime of this open tab. */
  viewerIds?: Map<string, string>
}

export interface SessionBrowserTabsChange {
  sessionId: string
  tabs: SessionBrowserTab[]
}

function cloneTabs(tabs: readonly SessionBrowserTab[]): SessionBrowserTab[] {
  return tabs.map((tab) => ({ ...tab }))
}

export class SessionBrowserTabs {
  private readonly bySession = new Map<string, Map<string, ReportedEntry>>()
  private readonly sessionsBySource = new Map<string, Set<string>>()
  private seq = 0

  /** Page references from a list name the same tab as the desktop's local id. */
  viewerId(source: string, sessionId: string, tabId: string): string | undefined {
    return this.bySession.get(sessionId)?.get(source)?.viewerIds?.get(tabId)
  }

  /** Resolve a phone pick only against the bound desktop, never against a fallback list. */
  selection(source: string, sessionId: string, viewerId: string): BrowserTabSelection | null {
    const entry = this.bySession.get(sessionId)?.get(source)
    if (!entry?.revision || !entry.viewerIds) return null
    for (const [tabId, id] of entry.viewerIds) {
      if (id === viewerId) return { sessionId, tabId, revision: entry.revision, order: ++this.seq }
    }
    return null
  }

  /**
   * Effective browser tabs for `sessionId`. Prefers `preferredSource` when it holds tabs (matching
   * where browser tool calls currently route). Keep the read-only fallback for older desktops,
   * but never offer another desktop's selectable tabs in place of the bound desktop's.
   */
  list(sessionId: string, preferredSource?: string | null): SessionBrowserTab[] {
    const sources = this.bySession.get(sessionId)
    if (!sources || sources.size === 0) return []
    if (preferredSource) {
      const preferred = sources.get(preferredSource)
      if (preferred && preferred.tabs.length > 0) return cloneTabs(preferred.tabs)
    }
    let best: ReportedEntry | null = null
    for (const entry of sources.values()) {
      if (entry.tabs.length === 0 || (preferredSource && entry.revision)) continue
      if (!best || entry.seq > best.seq) best = entry
    }
    return best ? cloneTabs(best.tabs) : []
  }

  /**
   * Updates `source`'s reported tabs for `sessionId` (an empty list clears them). Returns the new
   * effective tab list when it changed for clients watching `sessionId`, or null when unchanged.
   */
  report(
    source: string,
    sessionId: string,
    tabs: readonly SessionBrowserTab[],
    preferredSource?: (sessionId: string) => string | null,
  ): SessionBrowserTab[] | null {
    const before = this.list(sessionId, preferredSource?.(sessionId))
    if (tabs.length === 0) {
      this.deleteEntry(source, sessionId)
    } else {
      let sources = this.bySession.get(sessionId)
      if (!sources) {
        sources = new Map()
        this.bySession.set(sessionId, sources)
      }
      const reported = cloneTabs(tabs)
      const revision = reported.find((tab) => tab.active)?.selectionRevision
      const previous = sources.get(source)
      if (
        previous?.revision !== undefined &&
        revision !== undefined &&
        revision < previous.revision
      )
        return null
      // Phones echo only the id. Different desktops can both call their second tab "t2".
      // Keep each id stable across title, navigation and selection updates on the same desktop.
      const viewerIds = revision ? new Map<string, string>() : undefined
      for (const tab of reported) {
        delete tab.selectionRevision
        if (!viewerIds) continue
        const id = previous?.viewerIds?.get(tab.id) ?? randomUUID()
        viewerIds.set(tab.id, id)
        tab.id = id
      }
      sources.set(source, { tabs: reported, seq: ++this.seq, revision, viewerIds })
      let sessions = this.sessionsBySource.get(source)
      if (!sessions) {
        sessions = new Set()
        this.sessionsBySource.set(source, sessions)
      }
      sessions.add(sessionId)
    }
    const after = this.list(sessionId, preferredSource?.(sessionId))
    return sameSessionBrowserTabs(before, after) ? null : after
  }

  /**
   * Replaces every session reported by `source` atomically (for host restart sync or window close).
   * Returns only the sessions whose effective tab list changed.
   */
  syncSource(
    source: string,
    sessions: Readonly<Record<string, readonly SessionBrowserTab[]>>,
    preferredSource?: (sessionId: string) => string | null,
  ): SessionBrowserTabsChange[] {
    const affected = new Set<string>(this.sessionsBySource.get(source) ?? [])
    for (const sessionId of Object.keys(sessions)) affected.add(sessionId)
    const changes: SessionBrowserTabsChange[] = []
    for (const sessionId of affected) {
      const next = sessions[sessionId] ?? []
      const changed = this.report(source, sessionId, next, preferredSource)
      if (changed !== null) changes.push({ sessionId, tabs: changed })
    }
    return changes
  }

  /** Clears every session reported by `source`, returning those whose effective tabs changed. */
  clearSource(
    source: string,
    preferredSource?: (sessionId: string) => string | null,
  ): SessionBrowserTabsChange[] {
    return this.syncSource(source, {}, preferredSource)
  }

  /** Drops all reported tabs for ended or removed sessions across every source. */
  removeSessions(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) {
      const sources = this.bySession.get(sessionId)
      if (!sources) continue
      for (const source of sources.keys()) {
        const owned = this.sessionsBySource.get(source)
        if (owned) {
          owned.delete(sessionId)
          if (owned.size === 0) this.sessionsBySource.delete(source)
        }
      }
      this.bySession.delete(sessionId)
    }
  }

  clear(): void {
    this.bySession.clear()
    this.sessionsBySource.clear()
  }

  private deleteEntry(source: string, sessionId: string): void {
    const sources = this.bySession.get(sessionId)
    if (sources) {
      sources.delete(source)
      if (sources.size === 0) this.bySession.delete(sessionId)
    }
    const owned = this.sessionsBySource.get(source)
    if (owned) {
      owned.delete(sessionId)
      if (owned.size === 0) this.sessionsBySource.delete(source)
    }
  }
}
