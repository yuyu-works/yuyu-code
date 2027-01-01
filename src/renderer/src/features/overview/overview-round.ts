import { create } from 'zustand'
import { sameTaskRound } from '@renderer/features/tasks/same-task-round'
import { host, taskHost } from '@renderer/lib/host'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'

const stopping = create<ReadonlySet<string>>(() => new Set())

export function useStopping(key: string): boolean {
  return stopping((keys) => keys.has(key))
}

export function useStoppingKeys(): ReadonlySet<string> {
  return stopping((keys) => keys)
}

/** A row, its menu and its detail pane all refer to the same in-flight stop. */
export async function stopOverviewItem(item: OverviewWorkItem): Promise<boolean> {
  if (stopping.getState().has(item.key)) return false
  stopping.setState((keys) => new Set(keys).add(item.key), true)
  try {
    if (item.kind === 'flow') {
      await useTasksStore
        .getState()
        .request(taskHost(item.id), () => host('tasks.cancel', { taskId: item.id }))
    } else {
      await host('sessions.cancel', { sessionId: item.id })
    }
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

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function cachedFormatter(
  key: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  let dtf = formatterCache.get(key)
  if (!dtf) {
    if (formatterCache.size >= 32) formatterCache.clear()
    dtf = new Intl.DateTimeFormat(locale, options)
    formatterCache.set(key, dtf)
  }
  return dtf
}

function dayStartMs(at: number): number {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Cached equivalent of `formatInboxTime` to avoid per-row `Intl.DateTimeFormat` construction. */
export function formatOverviewCompactTime(
  at: number,
  locale: string,
  now: number,
  todayStart = dayStartMs(now),
  nowYear = new Date(now).getFullYear(),
): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const isZh = locale.toLowerCase().startsWith('zh')
  const diffMs = now - at
  if (diffMs > -5 * MINUTE_MS && diffMs < HOUR_MS) {
    const mins = Math.max(1, Math.floor(Math.max(0, diffMs) / MINUTE_MS))
    return isZh ? `${mins} 分钟` : `${mins} min`
  }
  const date = new Date(at)
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  if (dayStart === todayStart) {
    return cachedFormatter(`clock:${locale}`, locale, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date)
  }
  const diffDays = Math.round((todayStart - dayStart) / DAY_MS)
  if (diffDays === 1) return isZh ? '昨天' : 'Yesterday'
  if (diffDays > 1 && diffDays < 7) {
    return cachedFormatter(`wk:${locale}`, locale, { weekday: 'short' }).format(date)
  }
  const sameYear = date.getFullYear() === nowYear
  return cachedFormatter(sameYear ? `md:${locale}` : `ymd:${locale}`, locale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date)
}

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
    return formatOverviewCompactTime(at, locale, now)
  }
  if (diff < MINUTE_MS) return labels.justNow
  if (diff < HOUR_MS) {
    return labels.minutes(Math.max(1, Math.round(diff / MINUTE_MS)))
  }
  return labels.hours(Math.max(1, Math.round(diff / HOUR_MS)))
}
