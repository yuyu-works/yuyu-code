// What a run of a task on this computer would use, read and load, asked for again whenever the
// member picks something else, the task changes or the answer runs out. Asking starts nothing.

import { useCallback, useEffect, useState } from 'react'
import type {
  TeamTaskErrorCode,
  TeamTaskPermission,
  TeamTaskRunPreview,
  TeamTaskSummary,
} from '@shared/teams'
import { watchPolicy } from './store'
import { ask } from './client'

export interface RunChoice {
  permission: TeamTaskPermission
  model: { providerId: string; modelId: string } | null
}

export interface RunPreview {
  /** The last answer. */
  preview: TeamTaskRunPreview | null
  /** The choice it is of, which is one before while `checking` and when that failed. */
  of: RunChoice | null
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
  const [answer, setAnswer] = useState<
    (Pick<RunPreview, 'preview' | 'of' | 'error'> & { to: string }) | null
  >(null)
  const wanted = JSON.stringify([taskId, revision, permission, providerId, modelId, times])
  const check = useCallback(() => setTimes((n) => n + 1), [])

  useEffect(() => {
    if (!permission) return
    let over = false
    const model = providerId && modelId ? { providerId, modelId } : null
    void ask((client) =>
      client.previewRun({ teamId, projectId, taskId, permission, ...(model ? { model } : {}) }),
    ).then((result) => {
      if (over) return
      setAnswer((prev) =>
        result.ok
          ? { to: wanted, preview: result.data, of: { permission, model }, error: null }
          : { preview: null, of: null, ...prev, to: wanted, error: result.code },
      )
    })
    return () => {
      over = true
    }
  }, [teamId, projectId, taskId, permission, providerId, modelId, wanted])

  useEffect(() => {
    if (!permission) return
    return watchPolicy(teamId, projectId, taskId, check)
  }, [check, teamId, projectId, taskId, permission])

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
    of: answer?.of ?? null,
    error: answer?.to === wanted ? answer.error : null,
    checking: permission !== undefined && answer?.to !== wanted,
    check,
  }
}
