// A project's record: its workflows that were stopped, or whose result went back to the
// conversation they came from. They leave the list for a button at the end of the project's row.

import { create } from 'zustand'
import type { TaskSummary } from '@shared/workflow'
import { readJson, writeJson } from '@renderer/lib/storage'

const KEY = 'workflow-record-since'

function firstRun(): number {
  const kept = readJson<unknown>(KEY, null)
  if (typeof kept === 'number') return kept
  const now = Date.now()
  writeJson(KEY, now)
  return now
}

interface WorkflowRecordStore {
  /** The record that is open, by one of its workflows. */
  open: string | null
  /** When the record first ran here; 0 once the user knows of it. */
  since: number
}

export const useWorkflowRecord = create<WorkflowRecordStore>(() => ({
  open: null,
  since: firstRun(),
}))

export function openWorkflowRecord(taskId: string | null): void {
  useWorkflowRecord.setState({ open: taskId })
}

/** The user has seen where stopped workflows went; no conversation says it again. */
export function recordKnown(): void {
  writeJson(KEY, 0)
  useWorkflowRecord.setState({ since: 0 })
}

/** The workflows of a conversation that stood over it in the list until the record took them in. */
export function movedToRecord(
  summaries: Record<string, TaskSummary>,
  sessionId: string,
  since: number,
): TaskSummary[] {
  if (since === 0) return []
  return Object.values(summaries).filter(
    (task) =>
      task.from?.sessionId === sessionId &&
      (task.status === 'cancelled' || task.status === 'dropped') &&
      task.archivedAt == null &&
      (task.endedAt ?? task.updatedAt) < since,
  )
}
