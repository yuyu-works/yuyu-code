import type { SessionSummary } from '@shared/agent-host'
import { hostOfSessionKey, sessionKey } from '@shared/session-keys'
import { hostOfPath, hostPath, onHost } from '@renderer/lib/host-paths'

type StepSession = Pick<SessionSummary, 'id' | 'projectPath'>

export function resolveStepSession(
  byId: Readonly<Record<string, StepSession | undefined>>,
  sessionId: string,
  fallbackProjectPath: string,
  stepHostId?: string | null,
  stepProjectPath?: string | null,
): StepSession & { learnHostId?: string } {
  const id = stepHostId ? sessionKey(stepHostId, sessionId) : sessionId
  // A bare key can belong to this computer even while the remote summary is loading.
  const existing = byId[id]
  if (existing?.id === id) return { id, projectPath: existing.projectPath }

  const hostId = stepHostId || hostOfSessionKey(id)
  if (!hostId) return { id, projectPath: fallbackProjectPath }
  const path =
    stepProjectPath || (hostOfPath(fallbackProjectPath) === hostId ? fallbackProjectPath : '')
  return { id, projectPath: onHost(hostId, hostPath(path)), learnHostId: hostId }
}
