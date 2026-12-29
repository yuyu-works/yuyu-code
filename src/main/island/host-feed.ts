// What main follows of one host for the notch island, through the few calls and events the island
// may use: its sessions' summaries, its agents and their options, and the requests of the sessions
// that wait, read only when how many wait changes. It never reads a thread's pages and never says
// a session is in front, so nothing it does marks a session seen.

import type {
  AgentOptions,
  AgentStatus,
  HostEvent,
  HostMethod,
  HostParams,
  HostResult,
  SessionSummary,
} from '@shared/agent-host'
import { countHostWorkingSessions, isWorkingSessionStatus } from '@shared/bots'
import { pendingRequests, type PendingRequest } from '@shared/pending-requests'
import { PLACED_EVENTS, PLACED_METHODS } from '@shared/plugin-placed'
import { userWaitingCount } from '@shared/session-groups'
import type { AgentId } from '@shared/thread'
import type { TaskSummary } from '@shared/workflow'
import type { IslandTaskState } from './view'

/** The agent host's methods the island may use, on every host it shows. */
export const ISLAND_HOST_METHODS = [
  'agents.list',
  'agents.options',
  'agents.refreshLimits',
  'sessions.list',
  'sessions.requests',
  // For the titles of the tasks whose steps' rows name them, and the tasks that wait.
  'tasks.list',
  // 读取各宿主 Bot 最新名称，确保 Bot 重命名后已有会话标题实时同步。
  'bots.list',
  'permissions.respond',
  'browser.answerOrigin',
  'computer.answerApp',
  // The lines of plugins the user put on the island, of this computer's host alone.
  ...PLACED_METHODS,
] as const satisfies readonly HostMethod[]

export type IslandHostMethod = (typeof ISLAND_HOST_METHODS)[number]

/** The agent host's events the island bridge consumes; all other broadcasts stay on the host. */
export const ISLAND_HOST_EVENTS = [
  'session.summary',
  'session.removed',
  'agent.status',
  'agent.removed',
  'agent.options',
  'task.changed',
  'task.removed',
  'bot.changed',
  'bot.removed',
  'bot.request',
  'bot.requestsRemoved',
  ...PLACED_EVENTS,
] as const satisfies readonly HostEvent['type'][]

const ISLAND_HOST_EVENT_SET: ReadonlySet<string> = new Set(ISLAND_HOST_EVENTS)

/** A failed request's message: a port's error object, or an Error. */
export function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error)
}

/** A failed request as a log line says it, in English where the error keeps its words that way. */
export function errorLog(error: unknown): string {
  const log = (error as { log?: unknown } | null)?.log
  return typeof log === 'string' ? log : errorText(error)
}

export function isIslandHostMethod(method: string): method is IslandHostMethod {
  return (ISLAND_HOST_METHODS as readonly string[]).includes(method)
}

export type HostRequest = <M extends IslandHostMethod>(
  method: M,
  params: HostParams<M>,
) => Promise<HostResult<M>>

export interface HostFeedDeps {
  request: HostRequest
  /** Something the view shows changed. */
  changed(): void
  warn(message: string): void
}

/** What the task itself asks the user, as no request of a session tells it. */
const OWN_NEEDS: ReadonlySet<string> = new Set(['review', 'person', 'question'])

/** What the island keeps of a task, or null for one it cannot read, as from an older host. */
function taskState(value: unknown): IslandTaskState | null {
  if (typeof value !== 'object' || value === null) return null
  const task = value as Partial<TaskSummary>
  if (typeof task.title !== 'string') return null
  const steps = Array.isArray(task.steps)
    ? task.steps.filter((step) => typeof step?.id === 'string' && typeof step.name === 'string')
    : []
  const kinds = Array.isArray(task.needKinds) ? task.needKinds : null
  return {
    title: task.title,
    // An older host names no kinds, so any task that needs the user stays a request there.
    asksYou:
      task.needsYou === true &&
      task.status === 'running' &&
      !task.archivedAt &&
      (kinds === null || kinds.some((kind) => OWN_NEEDS.has(kind))),
    steps: steps.map(({ id, name, state, sessionId }) => ({
      id,
      name,
      state,
      sessionId: sessionId ?? null,
    })),
    updatedAt: typeof task.updatedAt === 'number' ? task.updatedAt : 0,
  }
}

function sameTaskState(a: IslandTaskState | undefined, b: IslandTaskState): boolean {
  if (!a) return false
  if (
    a.title !== b.title ||
    a.asksYou !== b.asksYou ||
    a.updatedAt !== b.updatedAt ||
    a.steps.length !== b.steps.length
  ) {
    return false
  }
  for (let i = 0; i < a.steps.length; i++) {
    const as = a.steps[i]!
    const bs = b.steps[i]!
    if (
      as.id !== bs.id ||
      as.name !== bs.name ||
      as.state !== bs.state ||
      as.sessionId !== bs.sessionId
    ) {
      return false
    }
  }
  return true
}

/** 从单个 Bot 对象中安全提取 `[botId, name]`，不合法时返回 null。 */
function botNameEntry(value: unknown): [string, string] | null {
  if (typeof value !== 'object' || value === null) return null
  const bot = value as { id?: unknown; name?: unknown }
  if (typeof bot.id !== 'string' || !bot.id || typeof bot.name !== 'string') return null
  const name = bot.name.trim()
  return name ? [bot.id, name] : null
}

/** 从 `bots.list` 响应中提取全部有效 Bot 名称映射，兼容老版本宿主。 */
function botNameEntries(value: unknown): [string, string][] {
  if (typeof value !== 'object' || value === null) return []
  const bots = (value as { bots?: unknown }).bots
  if (!Array.isArray(bots)) return []
  const out: [string, string][] = []
  for (const bot of bots) {
    const entry = botNameEntry(bot)
    if (entry) out.push(entry)
  }
  return out
}

/** The ids of the work requests a `bots.list` answer holds; none from an older host. */
function botRequestIds(value: unknown): string[] {
  const requests = (value as { requests?: unknown } | null)?.requests
  if (!Array.isArray(requests)) return []
  return requests.flatMap((request: { id?: unknown } | null) =>
    typeof request?.id === 'string' ? [request.id] : [],
  )
}

/** Whether a summary has what the view reads of it, as one from another host may not. */
function readable(value: unknown): value is SessionSummary {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.agentId === 'string' &&
    typeof s.projectPath === 'string' &&
    typeof s.status === 'string' &&
    typeof s.attention === 'string' &&
    typeof s.permissionCount === 'number' &&
    typeof s.updatedAt === 'number' &&
    (s.title === null || typeof s.title === 'string')
  )
}

/** An archived parent hides its whole tree from sessions.list({ excludeArchived: true }). */
function archived(
  summary: SessionSummary,
  sessions: ReadonlyMap<string, SessionSummary>,
): boolean | null {
  let current = summary
  for (let depth = 0; depth < sessions.size; depth++) {
    if (current.archivedAt !== null) return Number.isFinite(current.archivedAt) ? true : null
    if (current.parentId === null) return false
    const parent = sessions.get(current.parentId)
    if (!parent) return null
    current = parent
  }
  return null
}

export class HostFeed {
  readonly sessions = new Map<string, SessionSummary>()
  readonly agents = new Map<AgentId, AgentStatus>()
  readonly options = new Map<AgentId, AgentOptions>()
  /** Each task, by id, for the rows of its steps and for what it waits for. */
  readonly tasks = new Map<string, IslandTaskState>()
  /** 该宿主上每个 Bot 的最新名称（按 botId 索引），用于实时覆盖会话快照中的旧名称。 */
  readonly botNames = new Map<string, string>()
  /** The ids of the work requests this host's Bots made. */
  readonly botRequests = new Set<string>()
  readonly requests = new Map<
    string,
    { requests: PendingRequest[]; askedAt: Record<string, number> }
  >()
  /** The count each session's requests were read at, so they are read again once it moves. */
  private readonly readAt = new Map<string, number>()
  private readonly reading = new Map<string, number>()
  private generation = 0
  private targetsReady = false
  private requestGeneration = 0
  private readToken = 0
  /**
   * Live events received while the current `load()` is in flight, kept in arrival order so they
   * replay on top of the fetched base snapshots once `load()` settles.
   */
  private loading: { generation: number; events: HostEvent[] } | null = null

  constructor(private readonly deps: HostFeedDeps) {}

  /** The island can show partial data, but a missing entry must not make a host look idle. */
  targetSnapshot(): { workingSessions: number; agents: AgentStatus[] } | null {
    if (!this.targetsReady) return null
    const agents = [...this.agents.values()]
    for (const agent of agents) {
      if (
        typeof agent.id !== 'string' ||
        !agent.id ||
        typeof agent.name !== 'string' ||
        typeof agent.harnessId !== 'string' ||
        typeof agent.harnessName !== 'string' ||
        typeof agent.hidden !== 'boolean' ||
        typeof agent.state !== 'string' ||
        typeof agent.signIn !== 'string' ||
        typeof agent.kettuServer?.runs !== 'boolean' ||
        !agent.capabilities
      ) {
        return null
      }
    }
    const listed: SessionSummary[] = []
    for (const summary of this.sessions.values()) {
      if (!summary.id || typeof summary.origin !== 'string' || !summary.status) return null
      if (summary.side || !isWorkingSessionStatus(summary.status)) continue
      const hidden = archived(summary, this.sessions)
      if (hidden === null) return null
      if (!hidden) listed.push(summary)
    }
    return { workingSessions: countHostWorkingSessions(listed), agents }
  }

  /** Reads the host whole, as after connecting; what it held before is dropped. */
  async load(): Promise<void> {
    const generation = ++this.generation
    this.targetsReady = false
    const buffered: HostEvent[] = []
    this.loading = { generation, events: buffered }
    const { request } = this.deps
    try {
      const [sessions, agents, options, tasks, botList] = await Promise.all([
        request('sessions.list', { excludeArchived: true }),
        request('agents.list', undefined),
        request('agents.options', undefined),
        // A host from before tasks has none to name.
        request('tasks.list', undefined).catch(() => []),
        // 兼容尚未支持 bots.list 的旧版本宿主。
        request('bots.list', undefined).catch(() => null),
      ])
      if (generation !== this.generation) return
      if (this.loading?.generation === generation) this.loading = null
      this.forget()
      let complete = Array.isArray(sessions) && Array.isArray(agents)
      for (const summary of sessions) {
        if (!readable(summary)) {
          complete = false
          continue
        }
        if (this.sessions.has(summary.id)) complete = false
        if (!summary.prepared) this.sessions.set(summary.id, summary)
      }
      for (const agent of agents) this.agents.set(agent.id, agent)
      for (const option of options) this.options.set(option.agentId, option)
      for (const task of tasks) {
        const state = taskState(task)
        if (state && typeof task.id === 'string') this.tasks.set(task.id, state)
      }
      for (const [id, name] of botNameEntries(botList)) this.botNames.set(id, name)
      for (const id of botRequestIds(botList)) this.botRequests.add(id)
      this.targetsReady = complete && this.agents.size === agents.length
      for (const event of buffered) this.applyEvent(event, false)
      for (const summary of this.sessions.values()) {
        if (generation !== this.generation) return
        this.follow(summary)
      }
      if (generation !== this.generation) return
      this.deps.changed()
    } catch (error) {
      if (generation === this.generation) this.targetsReady = false
      throw error
    } finally {
      if (this.loading?.generation === generation) this.loading = null
    }
  }

  /** The host is gone: nothing it said holds, and reads under way are dropped. */
  clear(): void {
    this.generation++
    this.loading = null
    this.forget()
    this.deps.changed()
  }

  private forget(): void {
    this.targetsReady = false
    this.requestGeneration++
    this.sessions.clear()
    this.agents.clear()
    this.options.clear()
    this.tasks.clear()
    this.botNames.clear()
    this.botRequests.clear()
    this.requests.clear()
    this.readAt.clear()
    this.reading.clear()
  }

  event(event: HostEvent): void {
    if (this.loading && ISLAND_HOST_EVENT_SET.has(event.type)) {
      this.loading.events.push(event)
    }
    if (this.applyEvent(event, true)) {
      this.deps.changed()
    }
  }

  private applyEvent(event: HostEvent, followSessions: boolean): boolean {
    switch (event.type) {
      case 'session.summary': {
        const { summary } = event
        if (!readable(summary)) {
          this.targetsReady = false
          return false
        }
        if (summary.prepared) {
          if (this.sessions.has(summary.id)) this.targetsReady = false
          return false
        }
        this.sessions.set(summary.id, summary)
        if (followSessions) this.follow(summary)
        return true
      }
      case 'session.removed': {
        if (!event.sessionId) this.targetsReady = false
        const hadSession = this.sessions.delete(event.sessionId)
        const hadRequests = this.requests.delete(event.sessionId)
        this.readAt.delete(event.sessionId)
        this.reading.delete(event.sessionId)
        return hadSession || hadRequests
      }
      case 'agent.status':
        if (!event.status?.id) {
          this.targetsReady = false
          return false
        }
        this.agents.set(event.status.id, event.status)
        return true
      case 'agent.removed': {
        if (!event.agentId) this.targetsReady = false
        const hadAgent = this.agents.delete(event.agentId)
        const hadOptions = this.options.delete(event.agentId)
        return hadAgent || hadOptions
      }
      case 'agent.options':
        this.options.set(event.options.agentId, event.options)
        return true
      case 'task.changed': {
        const id = (event.task as { id?: unknown } | undefined)?.id
        const state = taskState(event.task)
        if (typeof id !== 'string' || !state) return false
        if (sameTaskState(this.tasks.get(id), state)) return false
        this.tasks.set(id, state)
        return true
      }
      case 'task.removed':
        return this.tasks.delete(event.taskId)
      case 'bot.changed': {
        const entry = botNameEntry((event as { bot?: unknown }).bot)
        if (!entry) return false
        const [id, name] = entry
        if (this.botNames.get(id) === name) return false
        this.botNames.set(id, name)
        return true
      }
      case 'bot.removed': {
        const id = (event as { botId?: unknown }).botId
        return typeof id === 'string' && this.botNames.delete(id)
      }
      case 'bot.request': {
        const id = (event as { request?: { id?: unknown } }).request?.id
        if (typeof id !== 'string' || this.botRequests.has(id)) return false
        this.botRequests.add(id)
        return true
      }
      case 'bot.requestsRemoved': {
        const ids = (event as { requestIds?: unknown }).requestIds
        if (!Array.isArray(ids)) return false
        let removed = false
        for (const id of ids) removed = this.botRequests.delete(id as string) || removed
        return removed
      }
      default:
        return false
    }
  }

  /** Reads a session's requests again, as after an answer that found them settled. */
  reread(sessionId: string): void {
    this.readAt.delete(sessionId)
    const summary = this.sessions.get(sessionId)
    if (summary) this.follow(summary)
  }

  /**
   * Fetches the latest requests before a grant or after the host withdrew a permission.
   * Returns `null` on read failure, disconnect, or timeout.
   */
  async refreshRequests(
    sessionId: string,
    timeoutMs: number,
    goneRequestId?: string,
  ): Promise<readonly PendingRequest[] | null> {
    const initial = this.sessions.get(sessionId)
    if (!initial) return null
    const count = userWaitingCount(initial)
    if (!count) return null
    if (goneRequestId !== undefined) {
      const cached = this.requests.get(sessionId)
      if (!cached) return null
      const remaining = cached.requests.filter(
        (r) => r.kind !== 'tool' || r.permission.requestId !== goneRequestId,
      )
      // A late receipt must not interrupt a newer permission's refresh.
      if (remaining.length === cached.requests.length) return null
      this.requests.set(sessionId, { ...cached, requests: remaining })
      this.readAt.delete(sessionId)
      this.deps.changed()
    }
    const requestGeneration = this.requestGeneration
    const token = ++this.readToken
    this.reading.set(sessionId, token)
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out refreshing requests')), timeoutMs)
      })
      const { entries, askedAt } = await Promise.race([
        this.deps.request('sessions.requests', { sessionId }),
        timeout,
      ])
      const summary = this.sessions.get(sessionId)
      if (
        requestGeneration !== this.requestGeneration ||
        this.reading.get(sessionId) !== token ||
        !summary ||
        userWaitingCount(summary) !== count
      )
        return null
      this.readAt.set(sessionId, count)
      const visibleEntries =
        summary.origin === 'bot_work' ? entries.filter((entry) => entry.kind !== 'tool') : entries
      const requests = pendingRequests(visibleEntries)
      this.requests.set(sessionId, { requests, askedAt: askedAt ?? {} })
      this.deps.changed()
      return requests
    } catch (error) {
      if (requestGeneration === this.requestGeneration) {
        this.deps.warn(`Could not refresh the requests of ${sessionId}: ${errorLog(error)}`)
      }
      return null
    } finally {
      if (timer !== null) clearTimeout(timer)
      if (this.reading.get(sessionId) === token) {
        this.reading.delete(sessionId)
        const latest = this.sessions.get(sessionId)
        if (latest && userWaitingCount(latest) !== count) {
          this.readAt.delete(sessionId)
          this.follow(latest)
        }
      }
    }
  }

  private follow(summary: SessionSummary): void {
    // bot_work 工具权限统一在 bot_main 上报呈现；此处仅拉取无法上报的直审非工具等待项（站点/应用/控制等）。
    const count = userWaitingCount(summary)
    if (count === 0) {
      this.readAt.delete(summary.id)
      this.reading.delete(summary.id)
      if (this.requests.delete(summary.id)) this.deps.changed()
      return
    }
    if (this.readAt.get(summary.id) === count || this.reading.has(summary.id)) return
    void this.readRequests(summary.id, count)
  }

  private async readRequests(sessionId: string, count: number): Promise<void> {
    const requestGeneration = this.requestGeneration
    const token = ++this.readToken
    this.reading.set(sessionId, token)
    try {
      const { entries, askedAt } = await this.deps.request('sessions.requests', { sessionId })
      const summary = this.sessions.get(sessionId)
      if (
        requestGeneration !== this.requestGeneration ||
        this.reading.get(sessionId) !== token ||
        !summary
      ) {
        return
      }
      this.readAt.set(sessionId, count)
      const visibleEntries =
        summary.origin === 'bot_work' ? entries.filter((entry) => entry.kind !== 'tool') : entries
      this.requests.set(sessionId, {
        requests: pendingRequests(visibleEntries),
        askedAt: askedAt ?? {},
      })
      this.deps.changed()
    } catch (error) {
      if (requestGeneration !== this.requestGeneration || this.reading.get(sessionId) !== token) {
        return
      }
      // Read again only once the count moves, so a host that keeps failing is not asked in a loop.
      this.readAt.set(sessionId, count)
      this.deps.warn(`Could not read the requests of ${sessionId}: ${errorLog(error)}`)
    } finally {
      if (this.reading.get(sessionId) === token) this.reading.delete(sessionId)
    }
    // The count moved while it was read.
    const latest = this.sessions.get(sessionId)
    if (latest && requestGeneration === this.requestGeneration) this.follow(latest)
  }
}
