import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import {
  swarmApprovalWords,
  swarmMemberKey,
  type SwarmPendingApproval,
  type SwarmSnapshot,
} from '@shared/swarm'
import { commandOf, filesOf } from '@shared/asked-text'
import { parseJsonToolInput } from '@shared/mcp-call'
import { textWidth } from '@shared/text-width'
import {
  askedAccessOf,
  type BotWorkRequestEntry,
  type PermissionOption,
  type ThreadEntry,
  type ToolEntry,
  type ToolKind,
} from '@shared/thread'
import { displayActivityText } from '@shared/yuyu/tool-labels'
import { toast } from '@renderer/components/ui/toast'
import {
  entryToInboxItem,
  isEntryWaiting,
  isHostRequestsBucketFresh,
  isReplicaFresh,
  isTruncatedRawInput,
  permissionRiskOf,
  reconcileWaitingEntries,
} from '@renderer/features/inbox/requests-model'
import {
  hasMarkedHidden,
  hasMarkedHiddenLines,
} from '@renderer/features/session/entries/approval-text'
import { isRealCommandInput, unshownRawParams } from '@renderer/features/session/entries/raw-params'
import { isCommandEcho } from '@renderer/features/session/entries/shell'
import {
  dismissStaleRequest,
  fetchSessionRequests,
  isDismissed,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import {
  answeredBy,
  labelText,
  respondToPermission,
  toolLabel,
} from '@renderer/features/session/entries/helpers'
import { errorMessage } from '@renderer/lib/host'
import { toolTitle } from '@renderer/lib/host-words'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { resolveMemberSessionId } from './swarm-model'
import { subscribeSwarmCoordinator } from './use-swarm'

interface MemberSessionBinding {
  memberName: string
  sessionId: string
  summary: SessionSummary
  permissionCount: number
  updatedAt: number
  turnStartedAt: number | null
  activityText: string | null
}

const SWARM_POPOVER_MAX_WIDTH = 200
const MUTATING_TOOL_KINDS = new Set<ToolKind>(['edit', 'delete', 'move'])

/**
 * Picks a one-time allow option for the compact Swarm popover. Returns null for access asks,
 * destructive requests, mutations/diffs, multi-file requests, multiline or truncated inputs, or
 * requests that lack `allow_once` (never falls back to `allow_always`).
 */
export function pickAllowOption(
  entry: ToolEntry | BotWorkRequestEntry,
  projectPath?: string,
): PermissionOption | null {
  if (!entry.permission || askedAccessOf(entry) !== null) return null
  if (permissionRiskOf(entry.toolKind, entry.permission) === 'destructive') return null
  if (entry.commandInput) return null
  if (MUTATING_TOOL_KINDS.has(entry.toolKind)) return null
  if (entry.content?.some((item) => item.type === 'diff')) return null

  const title = entry.kind === 'tool' ? entry.title : entry.toolTitle
  const files = filesOf(entry)
  if (files.length > 1) return null

  const raw = entry.rawInput
  if (hasMarkedHidden(title) || files.some((file) => hasMarkedHidden(file))) return null
  if (hasMarkedHiddenLines(raw)) return null
  if (isTruncatedRawInput(raw)) return null
  const parsedJson = typeof raw === 'string' ? parseJsonToolInput(raw) : null
  if (typeof raw === 'string' && (entry.toolKind === 'execute' || parsedJson === null)) {
    const trimmed = raw.trim()
    if (trimmed.includes('\n') || trimmed.includes('\r')) return null
    if (textWidth(trimmed) > SWARM_POPOVER_MAX_WIDTH) return null
  }

  if (entry.toolKind === 'execute') {
    if (
      !isRealCommandInput({
        toolKind: entry.toolKind,
        title,
        rawInput: raw,
        content: entry.content,
      })
    ) {
      return null
    }
    const command = commandOf(raw)
    if (command === null) return null
    if (entry.content?.some((item) => !isCommandEcho(item, command))) return null
  } else {
    if (entry.content && entry.content.length > 0) return null
    if (entry.toolKind === 'read' && files.length !== 1) return null
    if (
      unshownRawParams({
        toolKind: entry.toolKind,
        title,
        rawInput: raw,
        locations: entry.locations,
        content: entry.content,
        projectPath,
      }) !== null
    ) {
      return null
    }
  }

  return entry.permission.options.find((o) => o.kind === 'allow_once') ?? null
}

function pickRejectOption(options: readonly PermissionOption[]): PermissionOption | null {
  return (
    options.find((o) => o.kind === 'reject_once') ??
    options.find((o) => o.kind === 'reject_always') ??
    null
  )
}

function extractEntryApproval(
  entry: ThreadEntry,
  binding: MemberSessionBinding,
  askedAtMs: number | undefined,
  fallbackTitle: string,
): SwarmPendingApproval | null {
  if (!isEntryWaiting(entry)) return null
  const inbox = entryToInboxItem(entry, binding.summary, askedAtMs)
  const requestedAt = inbox?.askedAt ?? askedAtMs ?? binding.updatedAt

  if (
    entry.kind === 'tool' &&
    entry.permission &&
    !entry.permission.plan &&
    !entry.permission.elicitation &&
    !entry.permission.questions &&
    entry.question === undefined
  ) {
    const label = toolLabel(entry, binding.summary.projectPath)
    const title =
      labelText(label).trim() || inbox?.title.trim() || toolTitle(entry).trim() || fallbackTitle
    const allow = pickAllowOption(entry, binding.summary.projectPath)
    const reject = pickRejectOption(entry.permission.options)
    return {
      memberName: binding.memberName,
      sessionId: binding.sessionId,
      entryId: entry.id,
      requestId: entry.permission.requestId,
      version: entry.permission.version,
      title,
      // A command's label is a verb and the command, whatever the agent calls it.
      ...swarmApprovalWords(entry, label.kind === 'command' ? (label.target ?? '') : title),
      requestedAt,
      approveOptionId: allow?.id ?? null,
      rejectOptionId: reject?.id ?? null,
    }
  }

  if (
    entry.kind === 'bot_work_request' &&
    entry.permission &&
    !entry.permission.plan &&
    !entry.permission.elicitation &&
    !entry.permission.questions
  ) {
    const title =
      inbox?.title.trim() ||
      toolTitle({
        title: entry.toolTitle,
        titleTemplate: entry.toolTitleTemplate,
        toolKind: entry.toolKind,
        rawInput: entry.rawInput,
      }).trim() ||
      fallbackTitle
    const allow = pickAllowOption(entry, binding.summary.projectPath)
    const reject = pickRejectOption(entry.permission.options)
    return {
      memberName: binding.memberName,
      sessionId: binding.sessionId,
      entryId: entry.id,
      requestId: entry.permission.requestId,
      version: entry.permission.version,
      title,
      ...swarmApprovalWords(entry, title),
      requestedAt,
      approveOptionId: allow?.id ?? null,
      rejectOptionId: reject?.id ?? null,
    }
  }

  return {
    memberName: binding.memberName,
    sessionId: binding.sessionId,
    entryId: entry.id,
    requestId: null,
    title: inbox?.title.trim() || fallbackTitle,
    requestedAt,
    approveOptionId: null,
    rejectOptionId: null,
  }
}

// A dismissed replica may lag behind a replacement on the same host entry.
function swarmWaitingEntries(
  bucket: ReturnType<typeof useInboxRequestsStore.getState>['bySession'][string] | undefined,
  state: Parameters<typeof reconcileWaitingEntries>[1],
  fresh: boolean,
  version: number,
  unverified: Parameters<typeof reconcileWaitingEntries>[4],
) {
  const entries = reconcileWaitingEntries(bucket, state, fresh, version, unverified)
  if (!bucket?.dismissed?.size || !isHostRequestsBucketFresh(bucket, version)) return entries
  return entries.map((entry) => {
    if (!isDismissed(entry, bucket.dismissed)) return entry
    const replacement = bucket.entries.find((item) => item.id === entry.id)
    return replacement && isEntryWaiting(replacement) && !isDismissed(replacement, bucket.dismissed)
      ? replacement
      : entry
  })
}

function memberBindings(
  coordinatorId: string,
  snapshot: SwarmSnapshot | null | undefined,
  byId: ReturnType<typeof useSessionsStore.getState>['byId'],
) {
  const { replicas } = useThreadsStore.getState()
  const bindings = new Map<string, string | null>()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const member of snapshot?.members ?? []) {
    // A stopped member's posts can still occupy the same lane.
    const key = swarmMemberKey(member.name)
    if (names.has(key)) duplicates.add(key)
    names.add(key)
    if (!key || member.state === 'killed') continue
    const id = resolveMemberSessionId(member, coordinatorId, byId, replicas)
    if (id) bindings.set(id, bindings.has(id) ? null : member.name)
  }
  for (const [id, name] of bindings) {
    if (!name || duplicates.has(swarmMemberKey(name))) bindings.delete(id)
  }
  return bindings
}

/**
 * Reads live pending approval requests across every member session of a Swarm, reusing Kettu's
 * existing sessions, threads, and inbox-requests stores plus the `sessions.requests` RPC.
 */
export function useSwarmApprovals(
  coordinatorSessionId: string | null,
  snapshot: SwarmSnapshot | null,
): {
  approvals: SwarmPendingApproval[]
  memberTurnStartedAt: Record<string, number>
} {
  const { t, i18n } = useTranslation('session')

  // Store flat `memberName\0sessionId` primitives so `useShallow` stays referentially stable.
  const readPairs = useShallow((s: ReturnType<typeof useSessionsStore.getState>): string[] => {
    if (!coordinatorSessionId) return []
    const out: string[] = []
    for (const [id, name] of memberBindings(coordinatorSessionId, snapshot, s.byId)) {
      out.push(`${name}\0${id}`)
    }
    return out
  })
  const bindingPairs = useSyncExternalStore(subscribeSwarmCoordinator, () =>
    readPairs(useSessionsStore.getState()),
  )

  const memberSummaries = useSessionsStore(
    useShallow((s) =>
      bindingPairs.map((pair) => {
        const sid = pair.slice(pair.indexOf('\0') + 1)
        return s.byId[sid] ?? null
      }),
    ),
  )

  const bindings = useMemo<MemberSessionBinding[]>(() => {
    const out: MemberSessionBinding[] = []
    for (let i = 0; i < bindingPairs.length; i++) {
      const pair = bindingPairs[i]!
      const summary = memberSummaries[i]
      if (!summary || summary.archivedAt !== null) continue
      const sep = pair.indexOf('\0')
      const memberName = pair.slice(0, sep)
      const sessionId = pair.slice(sep + 1)
      out.push({
        memberName,
        sessionId,
        summary,
        permissionCount: summary.permissionCount,
        updatedAt: summary.updatedAt,
        turnStartedAt: summary.turnStartedAt ?? null,
        activityText: displayActivityText(summary.activity, i18n.language)?.trim() || null,
      })
    }
    return out
  }, [bindingPairs, memberSummaries, i18n.language])

  const waitingBindings = useMemo(() => bindings.filter((b) => b.permissionCount > 0), [bindings])
  const waitingIdsKey = useMemo(
    () => waitingBindings.map((b) => b.sessionId).join('\0'),
    [waitingBindings],
  )

  const buckets = useInboxRequestsStore(
    useShallow((s) => {
      if (!waitingIdsKey) return []
      return waitingIdsKey.split('\0').map((id) => s.bySession[id] ?? null)
    }),
  )
  const versions = useInboxRequestsStore(
    useShallow((s) => {
      if (!waitingIdsKey) return []
      return waitingIdsKey.split('\0').map((id) => s.versions[id] ?? 0)
    }),
  )
  const threadReplicaStates = useThreadsStore(
    useShallow((s) => {
      if (!waitingIdsKey) return []
      return waitingIdsKey.split('\0').map((id) => s.replicas[id]?.state ?? null)
    }),
  )
  const threadReplicaFresh = useThreadsStore(
    useShallow((s) => {
      if (!waitingIdsKey) return []
      return waitingIdsKey.split('\0').map((id) => isReplicaFresh(s.replicas[id]))
    }),
  )
  const threadReplicaUnverified = useThreadsStore(
    useShallow((s) => {
      if (!waitingIdsKey) return []
      return waitingIdsKey.split('\0').map((id) => s.replicas[id]?.unverifiedWaiting ?? null)
    }),
  )

  // Fetch `sessions.requests` for waiting member sessions that aren't cached yet at the current version.
  useEffect(() => {
    for (let i = 0; i < waitingBindings.length; i++) {
      const binding = waitingBindings[i]!
      const bucket = useInboxRequestsStore.getState().bySession[binding.sessionId]
      const version = versions[i] ?? 0
      const signature = `swarm:${binding.permissionCount}:${version}`
      if (bucket?.signature === signature) continue
      fetchSessionRequests(binding.sessionId, signature, signature, version)
    }
  }, [waitingBindings, versions])

  const fallbackTitle = t('swarm.approval.fallbackTitle')

  const approvals = useMemo<SwarmPendingApproval[]>(() => {
    const out: SwarmPendingApproval[] = []
    for (let i = 0; i < waitingBindings.length; i++) {
      const binding = waitingBindings[i]!
      const bucket = buckets[i]
      const entries = swarmWaitingEntries(
        bucket,
        threadReplicaStates[i],
        threadReplicaFresh[i] ?? false,
        versions[i] ?? 0,
        threadReplicaUnverified[i],
      )
      const askedAt = bucket?.askedAt ?? {}

      let added = 0
      let dismissed = 0
      for (const entry of entries) {
        if (isDismissed(entry, bucket?.dismissed)) {
          dismissed++
          continue
        }
        const approval = extractEntryApproval(entry, binding, askedAt[entry.id], fallbackTitle)
        if (approval) {
          out.push(approval)
          added++
        }
      }
      const suggestion = bucket?.suggestions.some(
        (item) => item.purpose === 'start' && item.answer.kind === 'waiting',
      )
      if (
        added === 0 &&
        (suggestion ||
          (binding.permissionCount > dismissed &&
            !isHostRequestsBucketFresh(bucket, versions[i] ?? 0)))
      ) {
        out.push({
          memberName: binding.memberName,
          sessionId: binding.sessionId,
          entryId: 'pending',
          requestId: null,
          title: binding.activityText || fallbackTitle,
          requestedAt: binding.updatedAt,
          approveOptionId: null,
          rejectOptionId: null,
        })
      }
    }
    return out
  }, [
    waitingBindings,
    buckets,
    versions,
    threadReplicaStates,
    threadReplicaFresh,
    threadReplicaUnverified,
    fallbackTitle,
  ])

  const memberTurnStartedAt = useMemo(() => {
    const map: Record<string, number> = {}
    for (const binding of bindings) {
      if (binding.turnStartedAt !== null) {
        map[swarmMemberKey(binding.memberName)] = binding.turnStartedAt
      }
    }
    return map
  }, [bindings])

  return { approvals, memberTurnStartedAt }
}

function currentApproval(
  approval: SwarmPendingApproval,
  coordinatorId: string | null,
  approve: boolean,
): boolean {
  if (!coordinatorId) return false
  const { sessionId, entryId, memberName } = approval
  const { byId } = useSessionsStore.getState()
  const { replicas } = useThreadsStore.getState()
  const snapshot = replicas[coordinatorId]?.state?.session.swarm
  const summary = byId[sessionId]
  if (
    !summary ||
    summary.permissionCount <= 0 ||
    !swarmMemberKey(memberName) ||
    swarmMemberKey(memberBindings(coordinatorId, snapshot, byId).get(sessionId) ?? '') !==
      swarmMemberKey(memberName)
  )
    return false
  const replica = replicas[sessionId]
  const inbox = useInboxRequestsStore.getState()
  const bucket = inbox.bySession[sessionId]
  const entry = swarmWaitingEntries(
    bucket,
    replica?.state,
    isReplicaFresh(replica),
    inbox.versions[sessionId] ?? 0,
    replica?.unverifiedWaiting,
  ).find((item) => item.id === entryId)
  const cached = bucket?.entries.find(
    (item) => item.id === entryId && !isDismissed(item, bucket.dismissed),
  )
  for (const item of cached && cached !== entry ? [entry, cached] : [entry]) {
    if (
      !item ||
      (item.kind !== 'tool' && item.kind !== 'bot_work_request') ||
      !item.permission ||
      !isEntryWaiting(item) ||
      isDismissed(item, bucket?.dismissed) ||
      item.permission.requestId !== approval.requestId ||
      item.permission.version !== approval.version ||
      (approve
        ? pickAllowOption(item, summary.projectPath)?.id !== approval.approveOptionId
        : pickRejectOption(item.permission.options)?.id !== approval.rejectOptionId)
    )
      return false
  }
  return true
}

/**
 * Answers a pending Swarm member approval inline via Kettu's existing `permissions.respond` IPC.
 * Falls back to opening the member session when the request has no simple allow/reject option.
 */
export async function answerSwarmApproval(
  approval: SwarmPendingApproval,
  approve: boolean,
  coordinatorId: string | null,
  openMemberFallback: () => void,
): Promise<void> {
  const optionId = approve ? approval.approveOptionId : approval.rejectOptionId
  if (!approval.requestId || !optionId || !currentApproval(approval, coordinatorId, approve)) {
    openMemberFallback()
    return
  }
  try {
    await respondToPermission(
      approval.sessionId,
      { requestId: approval.requestId, version: approval.version },
      optionId,
    )
  } catch (caught: unknown) {
    if (answeredBy(caught) === undefined) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
      return
    }
  }
  dismissStaleRequest(approval.sessionId, approval.entryId, approval.requestId, approval.version)
}
