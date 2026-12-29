// Target discovery is shared by Bot dispatch, workflows and session tools.

import type { AgentStatus, Project, SessionSummary } from '@shared/agent-host'
import { countHostWorkingSessions } from '@shared/bots'
import { resolveRemoteHostTargetProjects } from '@shared/host-dispatch'
import type { HostStatus } from '@shared/remote/hosts'
import { ARCHIVED_SESSIONS_LAZY_FEATURE } from '@shared/remote/protocol'

/**
 * Per-host probe timeout for remote target discovery (well under the 10s bridge timeout) so one
 * hung or reconnecting peer degrades only itself without dropping healthy paired hosts.
 */
export const REMOTE_HOST_DISCOVERY_TIMEOUT_MS = 3_500

export function settleWithinTimeout<T extends readonly unknown[]>(
  tasks: { [K in keyof T]: () => Promise<T[K]> },
  timeoutMs: number,
): Promise<{ [K in keyof T]: PromiseSettledResult<T[K]> }> {
  const count = tasks.length
  if (count === 0) {
    return Promise.resolve([] as unknown as { [K in keyof T]: PromiseSettledResult<T[K]> })
  }
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REMOTE_HOST_DISCOVERY_TIMEOUT_MS
  return new Promise((resolve) => {
    const timeoutError = new Error(`Remote host discovery timed out after ${effectiveTimeoutMs} ms`)
    const results: PromiseSettledResult<unknown>[] = Array.from({ length: count }, () => ({
      status: 'rejected' as const,
      reason: timeoutError,
    }))
    let remaining = count
    let finished = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (): void => {
      if (finished) return
      finished = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve(results as { [K in keyof T]: PromiseSettledResult<T[K]> })
    }
    timer = setTimeout(finish, effectiveTimeoutMs)
    timer.unref?.()

    for (let i = 0; i < count; i++) {
      let promise: Promise<unknown>
      try {
        promise = Promise.resolve(tasks[i]!())
      } catch (error) {
        promise = Promise.reject(error)
      }
      promise.then(
        (value) => {
          if (finished) return
          results[i] = { status: 'fulfilled', value }
          remaining -= 1
          if (remaining === 0) finish()
        },
        (reason: unknown) => {
          if (finished) return
          results[i] = { status: 'rejected', reason }
          remaining -= 1
          if (remaining === 0) finish()
        },
      )
    }
  })
}

/** Whether the connected remote host advertises lazy archived session RPC support. */
export function remoteHostSupportsArchivedSessionsLazy(host: HostStatus | undefined): boolean {
  return (
    host?.connection.state === 'online' &&
    host.connection.features?.includes(ARCHIVED_SESSIONS_LAZY_FEATURE) === true
  )
}

export type TargetSnapshot = (hostId: string) => {
  workingSessions: number
  agents: AgentStatus[]
} | null

/** A partial result stays local to the caller that requested it. */
export async function probeTarget(
  host: HostStatus,
  callHost: (id: string, method: string, payload: unknown) => Promise<unknown>,
  timeoutMs: number,
  forBot: boolean,
  detail?: 'projects' | 'workflow' | 'recheck',
  targetSnapshot?: TargetSnapshot,
) {
  const startedAt = Date.now()
  const lazy = remoteHostSupportsArchivedSessionsLazy(host)
  // Only a current feed has the same active-session scope as the host. Explicit discovery
  // still detects agents afresh, including sign-in and configuration changes made elsewhere.
  const live = lazy && (!detail || detail === 'recheck') ? targetSnapshot?.(host.id) : null
  const fromFeed = detail === 'recheck' ? live?.agents : undefined
  const [projects, agents, sessions] = await settleWithinTimeout(
    [
      () => callHost(host.id, 'projects.list', undefined) as Promise<Project[]>,
      () =>
        detail === 'projects' || fromFeed
          ? Promise.resolve(null)
          : (callHost(host.id, 'agents.list', undefined) as Promise<AgentStatus[]>),
      () =>
        detail || live
          ? Promise.resolve(null)
          : (callHost(host.id, 'sessions.list', lazy ? { excludeArchived: true } : {}) as Promise<
              SessionSummary[]
            >),
    ] as const,
    timeoutMs,
  )
  if (
    projects.status !== 'fulfilled' &&
    (agents.status !== 'fulfilled' || agents.value === null) &&
    (sessions.status !== 'fulfilled' || sessions.value === null)
  )
    return null

  const available =
    projects.status === 'fulfilled' && Array.isArray(projects.value)
      ? projects.value.filter((project) => !project.missing && (forBot || !project.archivedAt))
      : []
  const resolved = await resolveRemoteHostTargetProjects({
    hostId: host.id,
    platform: host.platform,
    projects: available,
    callHost,
    timeoutMs: Math.max(0, timeoutMs - (Date.now() - startedAt)),
  })
  const workingSessions =
    live?.workingSessions ??
    (sessions.status === 'fulfilled' && Array.isArray(sessions.value)
      ? countHostWorkingSessions(sessions.value)
      : 0)
  return {
    projects: resolved,
    agents:
      fromFeed ??
      (agents.status === 'fulfilled' && Array.isArray(agents.value) ? agents.value : []),
    load: detail ? null : { cpuPct: null, memPct: null, workingSessions },
  }
}
