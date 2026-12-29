// Background-work predicates shared by SessionManager: distinguishes keeping an agent process
// alive (and holding off idle auto-compaction) from keeping Bot work open awaiting delivery.

import type { Live } from './live'
import { inspectThreadWorkActivity, type BotWorkActivitySnapshot } from './thread-activity'

type BackgroundLive = Pick<
  Live,
  'background' | 'backgroundSilent' | 'backgroundUnnamed' | 'scheduled' | 'thread'
>

/**
 * Whether `live` has any running non-scheduled background work or background wait. Used to block
 * idle auto-compaction (including Antigravity proactive compact) even for daemon or non-reporting
 * background commands.
 */
export function hasActiveBackgroundWork(live: Pick<Live, 'background' | 'thread'>): boolean {
  if (live.background || live.thread.session.waitingBackground === true) return true
  return (live.thread.session.background ?? []).some(
    (task) =>
      task.status === 'running' &&
      task.schedule?.mode !== 'timer' &&
      task.schedule?.mode !== 'cron',
  )
}

/**
 * Whether `live` still has background work that should keep a Bot's work open (`workOpen`).
 * Excludes daemon/persistent background services (Antigravity `IsDaemon`, OpenCode `persistent`)
 * and plain non-reporting background commands whose agent will never start a follow-up turn.
 */
export function hasWorkOpenBackground(
  live: Pick<Live, 'background' | 'backgroundSilent' | 'backgroundUnnamed' | 'thread'>,
): boolean {
  if (live.thread.session.waitingBackground === true) return true
  const runningTasks = (live.thread.session.background ?? []).filter(
    (task) => task.status === 'running',
  )
  const hasBlockingTask = runningTasks.some(
    (task) =>
      task.daemon !== true && task.schedule?.mode !== 'timer' && task.schedule?.mode !== 'cron',
  )
  if (hasBlockingTask) return true
  if (!live.background) return false
  // When listed running tasks exist and all of them are daemon tasks (including daemon schedules),
  // do not re-count them via `live.background` unless the agent also reported unnamed work.
  const allRunningAreDaemon =
    runningTasks.length > 0 &&
    runningTasks.every((task) => task.daemon === true || task.schedule?.daemon === true)
  if (allRunningAreDaemon) return live.backgroundUnnamed
  return !live.backgroundSilent
}

/** Whether `live` has any running background command, schedule, or subagent. */
export function hasRealBackgroundWork(
  live: Pick<BackgroundLive, 'background' | 'scheduled' | 'thread'>,
  workingSubagents: number,
): boolean {
  if (live.background || live.scheduled > 0 || workingSubagents > 0) return true
  return (live.thread.session.background ?? []).some((task) => task.status === 'running')
}

/**
 * Whether `live` still has actively working Swarm workers, running subagents, or non-daemon
 * background tasks expected to finish and report back before the user reviews the reply.
 */
export function hasActiveBackgroundWorkForWait(
  live: Pick<BackgroundLive, 'scheduled' | 'thread'>,
  workingSubagents: number,
): boolean {
  const hasSwarm = Boolean(live.thread.session.swarm)
  if (
    live.thread.session.swarm?.members.some(
      (member) => member.role !== 'coordinator' && member.state === 'working',
    )
  ) {
    return true
  }
  if (workingSubagents > 0) return true
  let listedDaemonScheduled = 0
  for (const task of live.thread.session.background ?? []) {
    if (task.status !== 'running') continue
    if (task.daemon === true || task.schedule?.daemon === true) {
      if (task.schedule?.mode === 'timer' || task.schedule?.mode === 'cron') {
        listedDaemonScheduled++
      }
      continue
    }
    // Once all Swarm workers are idle, an unscheduled shell process (such as a preview dev server)
    // should not suppress the coordinator's delivery notification.
    if (hasSwarm && task.kind === 'shell' && !task.schedule) continue
    return true
  }
  return live.scheduled > listedDaemonScheduled
}

/**
 * Builds the `workActivity` snapshot for a non-running Bot work session: reports
 * `idleBackgroundOnly` when `ready` + `workPending` is held solely by non-daemon background
 * commands, and falls back to the standard idle snapshot in every other case.
 */
export function inspectIdleWorkActivity(
  live: Live,
  lastActivityAt: number,
  deps: {
    stopped: boolean
    workPending: boolean
    hasOpenDescendants: boolean
    outcomeOwed: boolean
    interSessionRests: boolean
    goesOnAfterRestart: boolean
    workingSubagents: number
    waitingCards: number
    folderAsk: boolean
  },
): BotWorkActivitySnapshot {
  const fallback: BotWorkActivitySnapshot = {
    running: false,
    lastActivityAt,
    segmentEntryId: null,
    hasFinalReply: false,
    hasActiveForegroundTool: false,
    hasBlockingWait: false,
    waitingBackground: live.thread.session.waitingBackground === true,
    lingeringBackgroundTasks: [],
  }
  if (deps.stopped || live.closing || live.removing) return fallback
  if (live.stopped || live.record.lastTurn?.reason === 'cancelled') return fallback
  if (live.thread.session.status !== 'ready' || live.turn !== null || live.agentTurn) {
    return fallback
  }
  if (!deps.workPending) return fallback
  if (deps.workingSubagents > 0 || deps.hasOpenDescendants || deps.outcomeOwed) return fallback
  if (
    live.first !== null ||
    live.heldFirst !== null ||
    live.deliveringInterSession ||
    (live.pendingInterSession.length > 0 && !(live.stopped && deps.interSessionRests)) ||
    deps.goesOnAfterRestart ||
    live.thread.session.queue.length > 0
  ) {
    return fallback
  }
  if (
    live.permissions.size > 0 ||
    live.origins.size > 0 ||
    live.apps.size > 0 ||
    live.setups.size > 0 ||
    live.fileAccessRequests.size > 0 ||
    live.ask !== null ||
    live.workRequests.size > 0 ||
    live.interruptibleWaits.size > 0 ||
    deps.waitingCards > 0 ||
    deps.folderAsk
  ) {
    return fallback
  }
  if (live.thread.session.waitingBackground === true || !hasWorkOpenBackground(live))
    return fallback
  const blockingTasks = (live.thread.session.background ?? []).filter(
    (task) =>
      task.status === 'running' &&
      task.daemon !== true &&
      task.schedule?.mode !== 'timer' &&
      task.schedule?.mode !== 'cron',
  )
  // Only alert when lingering work is solely background commands (shell/monitor) or unlisted;
  // running workflows still block delivery without triggering a "stop background commands" notice.
  if (blockingTasks.some((task) => task.kind !== 'shell' && task.kind !== 'monitor')) {
    return fallback
  }
  const inspected = inspectThreadWorkActivity(live.thread, { hasRuntimeBlockingWait: false })
  if (inspected.hasBlockingWait || inspected.hasActiveForegroundTool) return fallback
  return {
    running: false,
    idleBackgroundOnly: true,
    lastActivityAt: live.record.lastTurn?.endedAt ?? live.record.updatedAt,
    segmentEntryId: inspected.segmentEntryId,
    hasFinalReply: inspected.hasFinalReply,
    hasActiveForegroundTool: false,
    hasBlockingWait: false,
    waitingBackground: false,
    lingeringBackgroundTasks: inspected.lingeringBackgroundTasks,
  }
}
