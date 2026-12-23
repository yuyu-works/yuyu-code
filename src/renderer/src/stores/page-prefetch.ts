import type { HostMethod, SessionSummary } from '@shared/agent-host'
import type { KeptPageInfo } from '@shared/session-pages'
import type { SessionSnapshot } from '@shared/thread'

// Reads ahead the latest pages of the other hosts' sessions the user is likely to open, while
// nothing else is asked of those hosts: one at a time over all of them, giving way at once to what
// the user asks for. What it reads from, writes to and waits on is passed in.

/** How many of a host's sessions are read ahead. */
export const PAGES_PER_HOST = 30
/** How long nothing may be asked for before the next is read. */
export const IDLE_MS = 2_000
/** How long one may take, and when one that failed is tried again. */
export const READ_LIMIT_MS = 3_000
export const RETRY_MS = 10 * 60_000

/** What the user waits for, which goes before anything read ahead. */
const GIVES_WAY_TO: ReadonlySet<HostMethod> = new Set<HostMethod>([
  'sessions.open',
  'sessions.snapshot',
  'sessions.page',
  'sessions.pageWindow',
  'sessions.create',
  'sessions.prompt',
  'sessions.queue',
  'sessions.steer',
  'sessions.sendNow',
  'sessions.retry',
  'sessions.cancel',
  'permissions.respond',
  'decisions.answer',
  'bots.sendMain',
  'bots.sendChat',
])

export interface PagePrefetchDeps {
  /** The host's sessions as listed now. */
  sessions(hostId: string): SessionSummary[]
  /** The main conversations of the host's Bots. */
  botMains(hostId: string): ReadonlySet<string>
  /** What is kept of the host already. */
  kept(hostId: string): Promise<KeptPageInfo[]>
  /** The window follows the session, so its page is kept as it changes. */
  followed(sessionId: string): boolean
  read(hostId: string, sessionId: string): { answer: Promise<SessionSnapshot>; cancel(): void }
  /** False when this computer has no room, or no safe place, for more. */
  save(hostId: string, page: SessionSnapshot): Promise<boolean>
  now(): number
  setTimer(run: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
}

const isRunning = ({ status }: SessionSummary): boolean =>
  status === 'running' || status === 'starting'

function rank(summary: SessionSummary, botMains: ReadonlySet<string>): number {
  if (
    summary.status === 'awaiting_permission' ||
    summary.permissionCount > 0 ||
    summary.attention === 'permission'
  ) {
    return 0
  }
  if (isRunning(summary)) return 1
  if (summary.attention !== 'none' || summary.manualUnread) return 2
  return botMains.has(summary.id) || summary.origin === 'bot_main' ? 3 : 4
}

/** The sessions to read ahead, the likeliest to be opened first. */
export function likelySessions(
  sessions: readonly SessionSummary[],
  botMains: ReadonlySet<string>,
): SessionSummary[] {
  return sessions
    .filter(
      (summary) =>
        summary.archivedAt === null &&
        summary.parentId === null &&
        summary.origin !== 'subagent' &&
        !summary.prepared,
    )
    .map((summary) => ({ summary, rank: rank(summary, botMains) }))
    .sort((a, b) => a.rank - b.rank || b.summary.updatedAt - a.summary.updatedAt)
    .slice(0, PAGES_PER_HOST)
    .map(({ summary }) => summary)
}

interface Attempt {
  /** The session as listed when it was read. */
  updatedAt: number
  running: boolean
  /** When it may be tried again after it failed. */
  retryAt?: number
}

export class PagePrefetch {
  private readonly hosts = new Set<string>()
  /** Hosts whose last page was not kept, left alone until they connect again. */
  private readonly refused = new Set<string>()
  private readonly attempts = new Map<string, Attempt>()
  /** What the user waits for now. */
  private asked = 0
  private timer: unknown = null
  /** The timer is for one that failed, so what changes meanwhile does not wait for it. */
  private waitsLong = false
  private reading: { hostId: string; sessionId: string; stop(): void } | null = null
  /** Counts the looks for a next one, so that one overtaken stops. */
  private look = 0

  constructor(private readonly deps: PagePrefetchDeps) {}

  /** The host connected, and its lists were read. */
  opened(hostId: string): void {
    this.hosts.add(hostId)
    this.refused.delete(hostId)
    for (const { id } of this.deps.sessions(hostId)) this.mayRetry(id)
    this.rest()
  }

  closed(hostId: string): void {
    this.hosts.delete(hostId)
    if (this.reading?.hostId === hostId) this.reading.stop()
  }

  /** The network changed: what failed on the one before may be tried again. */
  networkChanged(): void {
    for (const sessionId of [...this.attempts.keys()]) this.mayRetry(sessionId)
    this.rest()
  }

  /** The sessions listed changed. */
  changed(): void {
    if (this.hosts.size > 0 && (this.timer === null || this.waitsLong)) this.rest()
  }

  /** A request went to another host: one the user waits for goes first. */
  asks(method: HostMethod, answer: Promise<unknown>): void {
    if (!GIVES_WAY_TO.has(method)) return
    this.asked++
    this.giveWay()
    const answered = (): void => {
      this.asked--
      this.rest()
    }
    answer.then(answered, answered)
  }

  private mayRetry(sessionId: string): void {
    if (this.attempts.get(sessionId)?.retryAt !== undefined) this.attempts.delete(sessionId)
  }

  private giveWay(): void {
    this.look++
    this.deps.clearTimer(this.timer)
    this.timer = null
    this.reading?.stop()
  }

  /** Looks for the next one once nothing was asked for a while. */
  private rest(ms = IDLE_MS): void {
    if (this.asked > 0 || this.reading) return
    this.look++
    this.deps.clearTimer(this.timer)
    this.waitsLong = ms > IDLE_MS
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      void this.next()
    }, ms)
  }

  private async next(): Promise<void> {
    const look = ++this.look
    let retryAt = Infinity
    for (const hostId of this.hosts) {
      if (this.refused.has(hostId)) continue
      const likely = likelySessions(this.deps.sessions(hostId), this.deps.botMains(hostId))
      const wanted = likely.filter((summary) => {
        if (this.deps.followed(summary.id)) return false
        const last = this.attempts.get(summary.id)
        if (!last) return true
        if (last.retryAt !== undefined) {
          if (last.retryAt <= this.deps.now()) return true
          retryAt = Math.min(retryAt, last.retryAt)
          return false
        }
        return !isRunning(summary) && (last.running || summary.updatedAt > last.updatedAt)
      })
      if (wanted.length === 0) continue
      const kept = new Map(
        (await this.deps.kept(hostId).catch(() => [])).map((page) => [page.sessionId, page]),
      )
      if (look !== this.look) return
      const due = wanted.find((summary) => {
        const page = kept.get(summary.id)
        if (!page || this.attempts.get(summary.id)?.running) return true
        const running = isRunning(summary)
        if (!running && summary.updatedAt > page.updatedAt) return true
        // As good as read: one at work is read once it stops, not with each change.
        this.attempts.set(summary.id, { updatedAt: summary.updatedAt, running })
        return false
      })
      if (due) return this.readAhead(hostId, due)
    }
    if (retryAt < Infinity) this.rest(Math.max(IDLE_MS, retryAt - this.deps.now()))
  }

  private async readAhead(hostId: string, summary: SessionSummary): Promise<void> {
    const { id: sessionId, updatedAt } = summary
    const attempt: Attempt = { updatedAt, running: isRunning(summary) }
    const request = this.deps.read(hostId, sessionId)
    let stopped = false
    let late = false
    const reading = {
      hostId,
      sessionId,
      stop: () => {
        stopped = true
        request.cancel()
      },
    }
    this.reading = reading
    const limit = this.deps.setTimer(() => {
      late = true
      reading.stop()
    }, READ_LIMIT_MS)
    let page: SessionSnapshot | null = null
    try {
      page = await request.answer
    } catch {
      // Given up, out of time or refused, which the attempt tells.
    }
    this.deps.clearTimer(limit)
    this.reading = null
    if (page && !stopped) {
      this.attempts.set(sessionId, attempt)
      if (!(await this.deps.save(hostId, page))) this.refused.add(hostId)
    } else if (late || !stopped) {
      this.attempts.set(sessionId, { ...attempt, retryAt: this.deps.now() + RETRY_MS })
    }
    this.rest(stopped ? IDLE_MS : 0)
  }
}
