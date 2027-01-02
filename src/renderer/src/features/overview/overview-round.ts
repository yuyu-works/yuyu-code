import { useMemo } from 'react'
import { create } from 'zustand'
import { estimateOverviewFlowStripHeight } from '@shared/overview-flow'
import type { TaskStatus, TaskStepSummary, TaskSummaryEdge } from '@shared/workflow'
import { formatInboxTime } from '@renderer/features/inbox/time-format'
import { sameTaskRound } from '@renderer/features/tasks/same-task-round'
import { host, taskHost } from '@renderer/lib/host'
import { useSessionsStore } from '@renderer/stores/sessions'
import { stopTaskOnce, useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'

/** The sessions; a workflow's stop is in the tasks store, which every place that stops one shares. */
const stopping = create<ReadonlySet<string>>(() => new Set())

export function useStoppingKeys(): ReadonlySet<string> {
  const sessions = stopping((keys) => keys)
  const tasks = useTasksStore((s) => s.stepActions)
  return useMemo(
    () => new Set([...sessions, ...Object.keys(tasks).map((taskId) => `task:${taskId}`)]),
    [sessions, tasks],
  )
}

export function useStopping(key: string): boolean {
  return useStoppingKeys().has(key)
}

/** A row, its menu and its detail pane all refer to the same in-flight stop. */
export async function stopOverviewItem(item: OverviewWorkItem): Promise<boolean> {
  if (item.kind === 'flow') {
    return stopTaskOnce(item.id, () =>
      useTasksStore
        .getState()
        .request(taskHost(item.id), () => host('tasks.cancel', { taskId: item.id })),
    )
  }
  if (stopping.getState().has(item.key)) return false
  stopping.setState((keys) => new Set(keys).add(item.key), true)
  try {
    await host('sessions.cancel', { sessionId: item.id })
    return true
  } finally {
    const keys = new Set(stopping.getState())
    keys.delete(item.key)
    stopping.setState(keys, true)
  }
}

/** Compare the confirmed snapshot with live rounds, ignoring progress and title updates. */
export function sameOverviewRound(item: OverviewWorkItem): boolean {
  if (item.kind === 'flow') {
    const shown = item.activityTask?.task
    const live = useTasksStore.getState().summaries[item.id]
    return !!shown && sameTaskRound(shown, live)
  }
  const shown = item.activitySession?.node.summary ?? item.idleNode?.summary
  const live = useSessionsStore.getState().byId[item.id]
  if (!shown || !live) return false
  if (shown.turnStartedAt != null || live.turnStartedAt != null) {
    return shown.turnStartedAt === live.turnStartedAt
  }
  return shown.lastTurn?.endedAt === live.lastTurn?.endedAt && shown.userTurnAt === live.userTurnAt
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export interface OverviewRowTimeLabels {
  justNow: string
  minutes: (count: number) => string
  hours: (count: number) => string
}

export function formatOverviewRowTime(
  at: number,
  locale: string,
  now: number,
  preferClock: boolean,
  labels: OverviewRowTimeLabels,
): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const diff = now - at
  if (preferClock || diff < 0 || diff >= DAY_MS) {
    return formatInboxTime(at, locale, now)
  }
  if (diff < MINUTE_MS) return labels.justNow
  if (diff < HOUR_MS) {
    return labels.minutes(Math.max(1, Math.round(diff / MINUTE_MS)))
  }
  return labels.hours(Math.max(1, Math.round(diff / HOUR_MS)))
}

interface CachedFlowHeight {
  edges: readonly TaskSummaryEdge[] | undefined
  sendBackLimit: number | undefined
  taskStatus: TaskStatus
  mode: 'compact' | 'expanded'
  availableWidth: number
  height: number | undefined
}

const flowHeightCache = new WeakMap<readonly TaskStepSummary[], CachedFlowHeight[]>()

/**
 * Estimates the exact vertical height (px) of a workflow strip via `buildOverviewFlow`,
 * cached per `steps` array so multi-branch placeholder rows reserve their real height cheaply.
 */
export function estimateOverviewFlowHeight(params: {
  steps: readonly TaskStepSummary[]
  edges: readonly TaskSummaryEdge[] | undefined
  sendBackLimit?: number
  taskStatus: TaskStatus
  mode: 'compact' | 'expanded'
  availableWidth: number
}): number | undefined {
  const { steps, edges, sendBackLimit, taskStatus, mode } = params
  if (!edges || steps.length === 0) return undefined
  // Compact height is independent of horizontal width; avoid node-shrinking passes.
  const effectiveWidth =
    mode === 'compact' ? 100_000 : Math.max(180, Math.floor(params.availableWidth))
  const list = flowHeightCache.get(steps)
  if (list) {
    for (const hit of list) {
      if (
        hit.edges === edges &&
        hit.sendBackLimit === sendBackLimit &&
        hit.taskStatus === taskStatus &&
        hit.mode === mode &&
        hit.availableWidth === effectiveWidth
      ) {
        return hit.height
      }
    }
  }
  const height = estimateOverviewFlowStripHeight({
    steps,
    edges,
    sendBackLimit,
    taskStatus,
    mode,
    availableWidth: effectiveWidth,
  })
  const entry: CachedFlowHeight = {
    edges,
    sendBackLimit,
    taskStatus,
    mode,
    availableWidth: effectiveWidth,
    height,
  }
  if (list) {
    if (list.length >= 4) list.shift()
    list.push(entry)
  } else {
    flowHeightCache.set(steps, [entry])
  }
  return height
}
