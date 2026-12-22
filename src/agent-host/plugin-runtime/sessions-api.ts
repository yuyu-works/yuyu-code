// The session calls of the plugin API. A plugin sees a session's summary with its permission and
// reads a conversation only with the high one. It starts sessions and messages the ones it
// started by the same paths an agent's start_session and send_message take, so a session it
// starts is held to Auto at most and one it did not start gets nothing from it.

import type { AgentStatus, SessionSummary } from '@shared/agent-host'
import type { Platform } from '@shared/platform'
import { PluginCallError } from '@shared/plugin-host'
import { pluginStarter } from '@shared/plugins'
import type { AgentId } from '@shared/thread'
import { cutStart, trimTurnAssistant, type HistoryPage } from '../carried-context'
import { samePath } from '../paths'
import {
  LIST_DEFAULT,
  LIST_LIMIT,
  TEXT_CHARS,
  startLimit,
  toolAgentStatus,
  type StartCandidate,
  type ToolDelivery,
  type ToolSession,
} from '../session-tools'
import type { PluginApiCall } from './call'
import {
  parseSessionStartOptions,
  sessionOptions,
  sessionText,
  validatePluginStartMode,
  type SessionArgs,
} from './session-params'

const READ_DEFAULT = 5
const READ_LIMIT = 20
/** One turn's side of a conversation, trimmed to fit within this limit. */
const TURN_BYTES = 24 * 1024

export interface PluginSessionsDeps {
  /** The sessions the sidebar lists, newest first. */
  list(): SessionSummary[]
  /** `limit` of a session's turns ending before turn `before`, numbered from its first. */
  turns(sessionId: string, before: number | undefined, limit: number): Promise<HistoryPage>
  /** The session as the tools see it; null for one Kettu does not list. */
  info(sessionId: string): ToolSession | null
  /** The summary of a session that exists. */
  summary(sessionId: string): SessionSummary
  /** The sessions started under `startedBy`, for the limits. */
  startedBy(startedBy: string): ToolSession[]
  agents(): AgentStatus[]
  /** The agent new sessions start with; null when there is none. */
  defaultAgent(): AgentId | null
  /** The folder of a project the user has, canonical; throws for any other folder. */
  project(path: string): string
  start(
    pluginId: string,
    params: {
      prompt: string
      projectPath: string | null
      agentId: AgentId
      mode?: string
      title?: string
    },
  ): Promise<string>
  send(pluginId: string, sessionId: string, text: string): Promise<ToolDelivery>
  now(): number
  platform?: Platform | (() => Platform)
}

/** What a plugin sees of a session: nothing that was said in it. */
export interface PluginSessionInfo {
  id: string
  title: string | null
  /** The project's folder, or the session's scratch folder. */
  project: string
  agent: AgentId
  state: SessionSummary['status']
  /** What its running turn does now, as the turn's phases name it; null between turns. */
  doing: NonNullable<SessionSummary['phase']> | null
  parentId: string | null
  createdAt: number
  updatedAt: number
  archived: boolean
}

export function sessionInfo(summary: SessionSummary): PluginSessionInfo {
  return {
    id: summary.id,
    title: summary.title,
    project: summary.projectPath,
    agent: summary.agentId,
    state: summary.status,
    doing: summary.phase ?? null,
    parentId: summary.parentId,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    archived: summary.archivedAt !== null,
  }
}

function whole(o: SessionArgs, key: string, min: number, max: number, fallback: number): number {
  const value = o[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new PluginCallError(
      'invalid_params',
      `${key} must be a whole number from ${min} to ${max}`,
    )
  }
  return value
}

/** Independent concurrency cap for plugin-started sessions, unaffected by user agent settings. */
export const PLUGIN_WORKING_LIMIT = 3
/** Rolling 24-hour cap on sessions a single plugin may start via `sessions.start`. */
export const PLUGIN_DAILY_START_LIMIT = 10
export const PLUGIN_DAILY_START_WINDOW_MS = 24 * 60 * 60_000

interface RecordedStart {
  id: string | null
  at: number
}

/**
 * Enforces both the concurrency cap (3 working at once) and the rolling 24-hour daily cap
 * (10 starts in 24h) for `sessions.start`, reserving an in-flight slot so parallel calls
 * cannot race past the cap. Does not affect `bots.inbound`.
 */
function reserveStartSlot(
  pluginId: string,
  deps: PluginSessionsDeps,
  recentStarts: Map<string, RecordedStart[]>,
): { commit(sessionId: string): void; release(): void } {
  const starter = pluginStarter(pluginId)
  const existing = deps.startedBy(starter)
  const recorded = recentStarts.get(pluginId) ?? []
  const inFlight: StartCandidate[] = []
  for (const entry of recorded) {
    if (entry.id === null) {
      inFlight.push({ status: 'starting', startedBy: starter, archived: false })
    }
  }
  const workingCandidates: readonly StartCandidate[] =
    inFlight.length > 0 ? [...existing, ...inFlight] : existing
  const limit = startLimit(starter, workingCandidates, { working: PLUGIN_WORKING_LIMIT })
  if (limit?.kind === 'working') {
    throw new PluginCallError(
      'busy',
      `This plugin has ${limit.limit} sessions working, the most at once. ` +
        'It can start another when one of them ends.',
    )
  }

  const now = deps.now()
  const cutoff = now - PLUGIN_DAILY_START_WINDOW_MS
  const entries = recorded.filter((entry) => entry.id === null || entry.at > cutoff)
  const recentIds = new Set(
    existing
      .filter((session) => session.startedBy === starter && session.createdAt > cutoff)
      .map((session) => session.id),
  )
  let extraCount = 0
  for (const entry of entries) {
    if (entry.id === null || !recentIds.has(entry.id)) extraCount++
  }
  const dailyTotal = recentIds.size + extraCount
  if (dailyTotal >= PLUGIN_DAILY_START_LIMIT) {
    if (entries.length > 0) recentStarts.set(pluginId, entries)
    else recentStarts.delete(pluginId)
    throw new PluginCallError(
      'busy',
      `This plugin has started ${PLUGIN_DAILY_START_LIMIT} sessions in the last 24 hours, the daily limit. ` +
        'Try again later.',
    )
  }

  const slot: RecordedStart = { id: null, at: now }
  entries.push(slot)
  recentStarts.set(pluginId, entries)
  let settled = false
  return {
    commit: (sessionId: string) => {
      if (settled) return
      settled = true
      slot.id = sessionId
      slot.at = deps.now()
    },
    release: () => {
      if (settled) return
      settled = true
      const list = recentStarts.get(pluginId)
      if (!list) return
      const index = list.indexOf(slot)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) recentStarts.delete(pluginId)
    },
  }
}

/** The agent to start with: the one named, else the user's default; it must be able to start. */
function startAgent(named: AgentId | undefined, deps: PluginSessionsDeps): AgentId {
  const agentId = named ?? deps.defaultAgent()
  if (agentId === null)
    throw new PluginCallError('invalid_params', 'There is no default agent; name one with agent')
  const status = deps.agents().find((item) => item.id === agentId)
  const state = status ? toolAgentStatus(status) : null
  if (!status || !state)
    throw new PluginCallError('not_found', `No agent ${agentId} can be started here`)
  if (state === 'not_installed') {
    throw new PluginCallError('unavailable', `${status.name} is not installed on this computer`)
  }
  return agentId
}

export function sessionCalls(deps: PluginSessionsDeps): Record<string, PluginApiCall> {
  const recentStarts = new Map<string, RecordedStart[]>()
  const resolvePlatform = (): Platform =>
    (typeof deps.platform === 'function' ? deps.platform() : deps.platform) ??
    (process.platform as Platform)
  return {
    'sessions.list': {
      permission: 'sessions.summary',
      run: (_, [input]) => {
        const o = sessionOptions(input, ['project', 'includeArchived', 'limit'], 'The options')
        const project = o.project
        if (project !== undefined && typeof project !== 'string') {
          throw new PluginCallError('invalid_params', 'project must be a folder path')
        }
        const archived = o.includeArchived === true
        if (o.includeArchived !== undefined && typeof o.includeArchived !== 'boolean') {
          throw new PluginCallError('invalid_params', 'includeArchived must be true or false')
        }
        const limit = whole(o, 'limit', 1, LIST_LIMIT, LIST_DEFAULT)
        const platform = resolvePlatform()
        const sessions = deps
          .list()
          .filter(
            (session) =>
              session.origin === 'user' &&
              (project === undefined || samePath(session.projectPath, project, platform)) &&
              (archived || session.archivedAt === null),
          )
          .slice(0, limit)
        return { sessions: sessions.map(sessionInfo) }
      },
    },
    'sessions.read': {
      permission: 'sessions.content',
      run: async (_, [input]) => {
        const o = sessionOptions(input, ['id', 'before', 'limit'], 'The options')
        const id = sessionText(o, 'id', 200)
        const before = o.before === undefined ? undefined : whole(o, 'before', 1, 1e9, 1)
        const limit = whole(o, 'limit', 1, READ_LIMIT, READ_DEFAULT)
        if (!deps.info(id)) throw new PluginCallError('not_found', `No session ${id}`)
        const { turns: page, total } = await deps.turns(id, before, limit)
        const first = page[0]?.number ?? null
        return {
          total,
          turns: page.map((turn) => ({
            number: turn.number,
            agent: turn.agentId,
            user: cutStart(turn.user, TURN_BYTES),
            assistant: trimTurnAssistant(turn, TURN_BYTES),
          })),
          moreBefore: first !== null && first > 1 ? first : null,
        }
      },
    },
    'sessions.start': {
      permission: 'sessions.start',
      run: async ({ pluginId }, [input]) => {
        const parsed = parseSessionStartOptions(input)
        const slot = reserveStartSlot(pluginId, deps, recentStarts)
        try {
          const agentId = startAgent(parsed.agent, deps)
          const mode = validatePluginStartMode(parsed.mode, agentId)
          // Only a project the user has: a session reads and edits the folder it starts in.
          const projectPath = parsed.project === undefined ? null : deps.project(parsed.project)
          const id = await deps.start(pluginId, {
            prompt: parsed.prompt,
            projectPath,
            agentId,
            ...(mode === undefined ? {} : { mode }),
            ...(parsed.title === undefined ? {} : { title: parsed.title }),
          })
          slot.commit(id)
          return sessionInfo(deps.summary(id))
        } catch (error) {
          slot.release()
          throw error
        }
      },
    },
    'sessions.send': {
      permission: 'sessions.start',
      run: async ({ pluginId }, [input]) => {
        const o = sessionOptions(input, ['id', 'text'], 'The options')
        const id = sessionText(o, 'id', 200)
        const delivery = await deps.send(pluginId, id, sessionText(o, 'text', TEXT_CHARS))
        return { id, delivered: delivery.delivered }
      },
    },
  }
}
