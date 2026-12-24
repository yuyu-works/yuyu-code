import type { HostMethod, SessionSummary } from '@shared/agent-host'
import type { KeptPageInfo, PageReadState } from '@shared/session-pages'
import type { SessionSnapshot } from '@shared/thread'

// Reads ahead the latest pages of the other hosts' sessions the user is likely to open, while
// nothing else is asked of those hosts: one at a time over all of them, giving way at once to what
// the user asks for. What it reads from, writes to and waits on is passed in.

/** How many of a host's sessions are read ahead. */
export const PAGES_PER_HOST = 30
/** How long nothing may be asked for before the next is read. */
export const IDLE_MS = 2_000
/** How long a read may take, and how long to rest a host after one takes too long. */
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
  save(hostId: string, page: SessionSnapshot, state: PageReadState): Promise<boolean>
  now(): number
  setTimer(run: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
}

const isRunning = ({ status }: SessionSummary): boolean =>
  status === 'running' || status === 'starting'

const isWaiting = (summary: SessionSummary): boolean =>
  summary.status === 'awaiting_permission' ||
  summary.permissionCount > 0 ||
  summary.attention === 'permission'

const isBotMain = (summary: SessionSummary, botMains: ReadonlySet<string>): boolean =>
  summary.origin === 'bot_main' || summary.bot?.role === 'main' || botMains.has(summary.id)

function rank(summary: SessionSummary, latestBotMains: ReadonlySet<string>): number {
  if (
    summary.status === 'awaiting_permission' ||
    summary.permissionCount > 0 ||
    summary.attention === 'permission'
  ) {
    return 0
  }
  if (isRunning(summary)) return 1
  if (summary.attention !== 'none' || summary.manualUnread) return 2
  return latestBotMains.has(summary.id) ? 3 : 4
}

/** The sessions to read ahead, the likeliest to be opened first. */
export function likelySessions(
  sessions: readonly SessionSummary[],
  botMains: ReadonlySet<string>,
): SessionSummary[] {
  const candidates = sessions.filter(
    (summary) =>
      summary.archivedAt === null &&
      summary.parentId === null &&
      summary.origin !== 'subagent' &&
      !summary.prepared,
  )
  const latestByBot = new Map<string, SessionSummary>()
  for (const summary of candidates) {
    const botId = summary.bot?.botId
    if (!botId || !isBotMain(summary, botMains)) continue
    const latest = latestByBot.get(botId)
    if (
      !latest ||
      summary.updatedAt > latest.updatedAt ||
      (summary.updatedAt === latest.updatedAt && summary.id < latest.id)
    ) {
      latestByBot.set(botId, summary)
    }
  }
  const latestBotMains = new Set([...latestByBot.values()].map(({ id }) => id))
  return candidates
    .map((summary) => ({ summary, rank: rank(summary, latestBotMains) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        b.summary.updatedAt - a.summary.updatedAt ||
        (a.summary.id < b.summary.id ? -1 : a.summary.id > b.summary.id ? 1 : 0),
    )
    .slice(0, PAGES_PER_HOST)
    .map(({ summary }) => summary)
}

interface Attempt {
  hostId: string
  /** The session as listed when it was read. */
  updatedAt: number
  running: boolean
  waiting: boolean
  /** The host refused it with the list still in this state. */
  refused?: boolean
}

const readState = (summary: SessionSummary): PageReadState => ({
  running: isRunning(summary),
  waiting: isWaiting(summary),
})

const sameState = (attempt: Attempt, summary: SessionSummary): boolean => {
  const current = readState(summary)
  return (
    attempt.updatedAt === summary.updatedAt &&
    attempt.running === current.running &&
    attempt.waiting === current.waiting
  )
}

export class PagePrefetch {
  private readonly hosts = new Set<string>()
  /** Hosts whose last page was not kept, left alone until they connect again. */
  private readonly refused = new Set<string>()
  private readonly attempts = new Map<string, Attempt>()
  /** Hosts left alone for ten minutes after a read takes too long. */
  private readonly slowHosts = new Map<string, number>()
  /** Sessions that took too long go behind every other page due on that host. */
  private readonly late = new Set<string>()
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
    this.slowHosts.delete(hostId)
    for (const [sessionId, attempt] of this.attempts) {
      if (attempt.hostId === hostId && attempt.refused) this.attempts.delete(sessionId)
    }
    this.rest()
  }

  closed(hostId: string): void {
    this.hosts.delete(hostId)
    if (this.reading?.hostId === hostId) this.reading.stop()
  }

  /** The network changed, so hosts resting after a slow read may be tried again. */
  networkChanged(): void {
    this.slowHosts.clear()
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
    let late: { hostId: string; summary: SessionSummary } | null = null
    for (const hostId of this.hosts) {
      if (this.refused.has(hostId)) continue
      const slowUntil = this.slowHosts.get(hostId)
      if (slowUntil !== undefined) {
        if (slowUntil > this.deps.now()) {
          retryAt = Math.min(retryAt, slowUntil)
          continue
        }
        this.slowHosts.delete(hostId)
      }
      const likely = likelySessions(this.deps.sessions(hostId), this.deps.botMains(hostId))
      const wanted = likely.filter((summary) => {
        if (this.deps.followed(summary.id)) return false
        const last = this.attempts.get(summary.id)
        return !last?.refused || !sameState(last, summary)
      })
      if (wanted.length === 0) continue
      const kept = new Map(
        (await this.deps.kept(hostId).catch(() => [])).map((page) => [page.sessionId, page]),
      )
      if (look !== this.look) return
      const due = wanted.filter((summary) => {
        const last = this.attempts.get(summary.id)
        if (last?.refused) return true
        const page = kept.get(summary.id)
        if (!page && !last) return true
        const previous = last ?? ({ ...page, hostId } as Attempt)
        const current = readState(summary)
        if (previous.running !== current.running || previous.waiting !== current.waiting)
          return true
        if (!current.running && summary.updatedAt > previous.updatedAt) return true
        // One at work is read once per state, not with each change in its list time.
        this.attempts.set(summary.id, {
          hostId,
          updatedAt: summary.updatedAt,
          ...current,
        })
        return false
      })
      const next = due.find(({ id }) => !this.late.has(id))
      if (next) return this.readAhead(hostId, next)
      if (due[0] && !late) late = { hostId, summary: due[0] }
    }
    if (late) return this.readAhead(late.hostId, late.summary)
    if (retryAt < Infinity) this.rest(Math.max(IDLE_MS, retryAt - this.deps.now()))
  }

  private async readAhead(hostId: string, summary: SessionSummary): Promise<void> {
    const { id: sessionId, updatedAt } = summary
    const attempt: Attempt = { hostId, updatedAt, ...readState(summary) }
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
      if (!(await this.deps.save(hostId, page, attempt))) this.refused.add(hostId)
      else {
        this.attempts.set(sessionId, attempt)
        this.late.delete(sessionId)
      }
    } else if (late) {
      this.slowHosts.set(hostId, this.deps.now() + RETRY_MS)
      this.late.add(sessionId)
    } else if (!stopped) {
      this.attempts.set(sessionId, { ...attempt, refused: true })
    }
    this.rest(stopped ? IDLE_MS : 0)
  }
}
