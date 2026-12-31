// Swarm renderer-side pure helpers: root coordinator lookup, member session lookup,
// coordinator draft builders, slash command helpers, and worker DM bar mode.

import type { SessionSummary } from '@shared/agent-host'
import { canonicalClaudeModel } from '@shared/agents'
import { swarmMemberKey } from '@shared/swarm'
import type {
  SwarmBadgeSummary,
  SwarmMember,
  SwarmMemberColorKey,
  SwarmMemberInfo,
} from '@shared/swarm'
import type { ConfigOption, ThreadState } from '@shared/thread'
import { isReplicaFresh } from '@renderer/features/inbox/requests-model'
import type { Replica } from '@renderer/stores/threads'
import { hostOfSession } from '@renderer/stores/sessions'
import { shownChoice } from '@renderer/features/session/composer/model-list'

/** Safe control action routed to the Coordinator composer (never writes disk directly). */
export type SwarmCoordinatorAction = 'switch-model' | 'kill'

/** Minimal replica interface for pure lookup helpers. */
export interface SwarmReplicaLike {
  state?: Pick<ThreadState, 'session'> | null
}

/**
 * Resolves the root Coordinator session ID for a session or any of its Swarm worker subagents.
 */
export function resolveSwarmCoordinatorSessionId(
  sessionId: string | null | undefined,
  sessionsById: Readonly<Record<string, SessionSummary | undefined>>,
  replicas: Readonly<Record<string, SwarmReplicaLike | undefined>>,
): string | null {
  if (!sessionId) return null

  const ownReplica = replicas[sessionId]?.state?.session
  const ownSummary = sessionsById[sessionId]
  if (ownReplica?.swarm || ownSummary?.swarm) return sessionId

  const directCoord = ownReplica?.subagent?.swarmMember?.coordinatorSessionId
  if (directCoord) return directCoord

  const visited = new Set<string>([sessionId])
  let cursor = ownSummary?.parentId ?? ownReplica?.parentId ?? null
  for (let depth = 0; depth < 12 && cursor; depth++) {
    if (visited.has(cursor)) break
    visited.add(cursor)
    const ancestorReplica = replicas[cursor]?.state?.session
    const ancestorSummary = sessionsById[cursor]
    if (ancestorReplica?.swarm || ancestorSummary?.swarm) return cursor
    const ancestorCoord = ancestorReplica?.subagent?.swarmMember?.coordinatorSessionId
    if (ancestorCoord) return ancestorCoord
    cursor = ancestorSummary?.parentId ?? ancestorReplica?.parentId ?? null
  }
  return null
}

/** Resolves the Swarm lightweight badge summary for a coordinator or worker session. */
export function resolveSwarmBadgeSummary(
  sessionId: string | null | undefined,
  sessionsById: Readonly<Record<string, SessionSummary | undefined>>,
  replicas: Readonly<Record<string, SwarmReplicaLike | undefined>>,
): SwarmBadgeSummary | null {
  const coordId = resolveSwarmCoordinatorSessionId(sessionId, sessionsById, replicas)
  if (!coordId) return null
  return sessionsById[coordId]?.swarm ?? null
}

/** Resolves a Swarm member's Kettu session ID only within its coordinator's host and family. */
export function resolveMemberSessionId(
  member: Pick<SwarmMember, 'name' | 'role' | 'sessionId' | 'conversationId'>,
  coordinatorSessionId: string,
  sessionsById: Readonly<Record<string, SessionSummary | undefined>>,
  replicas: Readonly<Record<string, Replica | undefined>> = {},
): string | null {
  const coordinator = sessionsById[coordinatorSessionId]
  if (!coordinator || coordinator.missing || coordinator.archivedAt !== null) return null
  if (member.role === 'coordinator') {
    return !member.sessionId || member.sessionId === coordinatorSessionId
      ? coordinatorSessionId
      : null
  }
  const nameKey = swarmMemberKey(member.name)
  if (!nameKey) return null
  const host = hostOfSession(coordinator)
  const matches = (summary: SessionSummary | undefined): boolean => {
    if (
      !summary ||
      summary.id === coordinatorSessionId ||
      (summary.acpSessionId && summary.acpSessionId === coordinator.acpSessionId) ||
      (member.conversationId && summary.acpSessionId !== member.conversationId)
    )
      return false
    const replica = replicas[summary.id]
    const info = replica?.state?.session.subagent?.swarmMember
    if (
      !member.sessionId &&
      !member.conversationId &&
      (!isReplicaFresh(replica) ||
        replica?.state?.session.id !== summary.id ||
        replica.state.session.origin !== 'subagent' ||
        !info ||
        info.role !== member.role ||
        info.coordinatorSessionId !== coordinatorSessionId)
    )
      return false
    if (info && (info.killed || swarmMemberKey(info.name) !== nameKey)) return false

    // A worker can create another worker. Every link must lead to this root.
    const seen = new Set<string>()
    let cursor: SessionSummary | undefined = summary
    while (cursor && cursor.id !== coordinatorSessionId) {
      const session: ThreadState['session'] | undefined = replicas[cursor.id]?.state?.session
      const root = session?.subagent?.swarmMember?.coordinatorSessionId
      if (
        seen.has(cursor.id) ||
        cursor.origin !== 'subagent' ||
        cursor.missing ||
        cursor.archivedAt !== null ||
        hostOfSession(cursor) !== host ||
        cursor.swarm ||
        session?.swarm ||
        (root !== undefined && root !== coordinatorSessionId) ||
        !cursor.parentId ||
        (session && session.parentId !== cursor.parentId)
      )
        return false
      seen.add(cursor.id)
      cursor = sessionsById[cursor.parentId]
    }
    return cursor === coordinator
  }
  if (member.sessionId) {
    return matches(sessionsById[member.sessionId]) ? member.sessionId : null
  }
  let found: string | null = null
  for (const summary of Object.values(sessionsById)) {
    if (!summary || !matches(summary)) continue
    if (found) return null
    found = summary.id
  }
  return found
}

/** Builds a safe control draft prefilled into the Coordinator composer for user review. */
export function buildCoordinatorActionDraft(
  action: SwarmCoordinatorAction,
  memberName: string,
  currentModel: string | null,
  locale: string,
): string {
  const isZh = locale.toLowerCase().startsWith('zh')
  if (action === 'switch-model') {
    if (isZh) {
      return currentModel
        ? `请将 Swarm 成员 @${memberName}（当前模型：${currentModel}）切换到更合适的可用模型，并在切换后继续未完成的工作。`
        : `请将 Swarm 成员 @${memberName} 切换到合适的可用模型，并在切换后继续未完成的工作。`
    }
    return currentModel
      ? `Please switch Swarm member @${memberName} (currently on ${currentModel}) to another available model and resume any unfinished work.`
      : `Please switch Swarm member @${memberName} to another available model and resume any unfinished work.`
  }
  if (isZh) {
    return `请先确认 Swarm 成员 @${memberName} 的改动已合入或不再需要，再调用原生 swarm(action="kill") 移除 @${memberName} 并清理其工作区。`
  }
  return `Please verify @${memberName}'s work is landed or no longer needed, then remove @${memberName} via swarm(action="kill") and clean up its workspace.`
}

const SWARM_BOARD_CMD_RE = /^\s*\/swarm\s+board\s*$/i
const SWARM_TOOL_TITLE_RE = /^(?:Run\s+)?(swarm|post_message|read_board|swarm_wait)\b/i

/** Returns true when a thread tool entry represents a Swarm protocol tool call. */
export function isSwarmToolEntry(entry: { kind: string; title?: string }): boolean {
  return (
    entry.kind === 'tool' &&
    typeof entry.title === 'string' &&
    SWARM_TOOL_TITLE_RE.test(entry.title)
  )
}

/** Returns true when the input is the locally intercepted `/swarm board` command. */
export function isSwarmBoardCommand(text: string): boolean {
  return SWARM_BOARD_CMD_RE.test(text)
}

/** Worker sub-session footer bar mode. */
export type SwarmWorkerBarMode = 'direct' | 'killed' | 'readonly'

/** Resolves whether a subagent session shows the direct DM bar, killed banner, or readonly bar. */
export function resolveSwarmWorkerBarMode(input: {
  swarmMember: SwarmMemberInfo | null | undefined
  archived: boolean
  away: boolean
}): SwarmWorkerBarMode {
  const member = input.swarmMember
  if (!member) return 'readonly'
  if (member.killed) return 'killed'
  if (member.directPromptable && !input.archived && !input.away) return 'direct'
  return 'readonly'
}

const SWARM_COLOR_VAR: Record<SwarmMemberColorKey, string> = {
  blue: 'var(--swarm-member-blue)',
  purple: 'var(--swarm-member-purple)',
  green: 'var(--swarm-member-green)',
  cyan: 'var(--swarm-member-cyan)',
  pink: 'var(--swarm-member-pink)',
}

/** Resolves a Swarm member palette key to its CSS custom property reference. */
export function swarmMemberColorVar(colorKey: SwarmMemberColorKey): string {
  return SWARM_COLOR_VAR[colorKey]
}

/** First letter or digit of a member name (ignoring any leading `@`), uppercased. */
export function swarmMemberInitial(name: string): string {
  const cleaned = name.trim().replace(/^@+/, '')
  const char = Array.from(cleaned).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? Array.from(cleaned)[0]
  return (char ?? '?').toUpperCase()
}

/** The model and effort a Swarm worker's raw id stands for in its Coordinator's menus. */
export interface SwarmModelRead {
  id: string
  choice: NonNullable<ConfigOption['choices']>[number] | null
  /** The effort the id ends with, when it does. */
  effort: string | null
}

/**
 * Reads a Swarm worker's raw model id (e.g. `gemini-4-neon-xhigh`) against the parent
 * Coordinator's model & thought-level config choices. `served` tells the ids of the model provider
 * the Coordinator is on, which its own choices do not list.
 */
export function readSwarmModel(
  config: readonly ConfigOption[] | undefined,
  rawModelId: string | null | undefined,
  served: (id: string) => boolean = () => false,
): SwarmModelRead | null {
  const id = rawModelId?.trim()
  if (!id) return null
  const modelChoices = config?.find((o) => o.category === 'model')?.choices ?? []
  const effortChoices = config?.find((o) => o.category === 'thought_level')?.choices ?? []

  const findModel = (candidate: string) => {
    const lower = candidate.toLowerCase()
    const canonical = canonicalClaudeModel(candidate)
    const matched = modelChoices.find(
      (choice) =>
        choice.value.toLowerCase() === lower ||
        (choice.modelId && choice.modelId.toLowerCase() === lower) ||
        (choice.modelId && canonicalClaudeModel(choice.modelId) === canonical),
    )
    return matched ? (shownChoice(modelChoices, matched.value) ?? matched) : null
  }

  const exact = findModel(id)
  if (exact || served(id)) return { id, choice: exact, effort: null }

  const lowerId = id.toLowerCase()
  for (const effort of effortChoices) {
    const suffix = `-${effort.value.toLowerCase()}`
    if (!lowerId.endsWith(suffix) || id.length <= suffix.length) continue
    const base = id.slice(0, -suffix.length)
    const choice = findModel(base)
    if (choice) return { id, choice, effort: effort.name }
    if (served(base)) return { id: base, choice: null, effort: effort.name }
  }

  return { id, choice: null, effort: null }
}
