// What a run of a task on this computer would use, read and load, asked for again whenever the
// member picks something else, the task changes or the answer runs out. Asking starts nothing.

import { useCallback, useEffect, useState } from 'react'
import type {
  TeamTaskErrorCode,
  TeamTaskPermission,
  TeamTaskRunPreview,
  TeamTaskSummary,
} from '@shared/teams'
import { ask } from './client'

export interface RunChoice {
  permission: TeamTaskPermission
  model: { providerId: string; modelId: string } | null
}

export interface RunPreview {
  /** The last answer. While `checking`, it is still of the choice before. */
  preview: TeamTaskRunPreview | null
  error: TeamTaskErrorCode | null
  checking: boolean
  check: () => void
}

/** Null `choice` asks for nothing. */
export function useRunPreview(task: TeamTaskSummary, choice: RunChoice | null): RunPreview {
  const { teamId, projectId, taskId, revision } = task
  const permission = choice?.permission
  const providerId = choice?.model?.providerId
  const modelId = choice?.model?.modelId
  const [times, setTimes] = useState(0)
  const [answer, setAnswer] = useState<{
    of: string
    preview: TeamTaskRunPreview | null
    error: TeamTaskErrorCode | null
  } | null>(null)
  const wanted = JSON.stringify([taskId, revision, permission, providerId, modelId, times])
  const check = useCallback(() => setTimes((n) => n + 1), [])

  useEffect(() => {
    if (!permission) return
    let over = false
    void ask((client) =>
      client.previewRun({
        teamId,
        projectId,
        taskId,
        permission,
        ...(providerId && modelId ? { model: { providerId, modelId } } : {}),
      }),
    ).then((result) => {
      if (over) return
      setAnswer((prev) => ({
        of: wanted,
        preview: result.ok ? result.data : (prev?.preview ?? null),
        error: result.ok ? null : result.code,
      }))
    })
    return () => {
      over = true
    }
  }, [teamId, projectId, taskId, permission, providerId, modelId, wanted])

  const preview = answer?.preview ?? null
  const expiresAt = answer?.error ? undefined : preview?.expiresAt
  useEffect(() => {
    if (expiresAt === undefined) return
    const timer = window.setTimeout(check, Math.max(1_000, expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiresAt, check])

  // Whoever was sent off to fetch a commit or link a folder comes back to a fresh answer.
  const isBlocked = (preview?.problems.length ?? 0) > 0
  useEffect(() => {
    if (!isBlocked) return
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [isBlocked, check])

  return {
    preview,
    error: answer?.of === wanted ? answer.error : null,
    checking: permission !== undefined && answer?.of !== wanted,
    check,
  }
}
