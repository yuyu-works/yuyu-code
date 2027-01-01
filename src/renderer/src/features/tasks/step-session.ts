import type { SessionSummary } from '@shared/agent-host'
import { hostOfSessionKey, sessionKey } from '@shared/session-keys'
import { resolveBotHomeHost } from '@renderer/lib/host'
import { hostOfPath, hostPath, onHost } from '@renderer/lib/host-paths'

type StepSession = Pick<SessionSummary, 'id' | 'projectPath'>

export function resolveStepSession(
  byId: Readonly<Record<string, StepSession | undefined>>,
  sessionId: string,
  fallbackProjectPath: string,
  stepHostId?: string | null,
  stepProjectPath?: string | null,
): StepSession & { learnHostId?: string } {
  const taskHost = hostOfPath(fallbackProjectPath)
  const hostId = stepHostId ? resolveBotHomeHost(taskHost, stepHostId) : hostOfSessionKey(sessionId)
  const id = sessionKey(hostId, sessionId)
  // A bare key can belong to this computer even while the remote summary is loading.
  const existing = byId[id]
  if (existing?.id === id) return { id, projectPath: existing.projectPath }

  if (!hostId) {
    // An unloaded step running here must not inherit the remote workflow's path prefix.
    return { id, projectPath: stepHostId ? hostPath(stepProjectPath ?? '') : fallbackProjectPath }
  }
  const path = stepProjectPath || (taskHost === hostId ? fallbackProjectPath : '')
  return { id, projectPath: onHost(hostId, hostPath(path)), learnHostId: hostId }
}
