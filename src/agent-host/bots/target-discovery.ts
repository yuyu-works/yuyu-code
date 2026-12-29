import {
  BOT_WORKING_STATUSES,
  type BotHostTarget,
  type BotRemoteAnswer,
  type BotRemoteCall,
} from '@shared/bots'
import type { BotTargetsHost } from './bot-targets'
import { buildLocalBotTarget, projectListToTargetProjects } from './target-cache'

export interface TargetOptions {
  skipRemote?: boolean
  allowCached?: boolean
  remoteTimeoutMs?: number
  skipWaitingTrigger?: boolean
  detail?: 'projects'
}

/** The local computer, including projects discovered since the previous call. */
export async function localTarget(host: BotTargetsHost): Promise<BotHostTarget> {
  const { deps } = host
  const selfWorking = deps.sessions.countWorkingSessions
    ? deps.sessions.countWorkingSessions()
    : [...host.requests.values()].filter(
        (r) => r.targetHostId === null && BOT_WORKING_STATUSES.has(r.status),
      ).length
  const rawLocalProjects = deps.projectsScanned ? await deps.projectsScanned() : deps.projects()
  return buildLocalBotTarget({
    hostName: deps.hostName(),
    platform: deps.platform,
    projects: projectListToTargetProjects(rawLocalProjects, deps.platform),
    agents: deps.agents(),
    workingSessions: selfWorking,
  })
}

interface Probe {
  id: number
  detail: 'full' | 'projects'
  promise: Promise<BotRemoteAnswer>
}

/** Project lookups can share a complete discovery. Complete lookups always ask for agents and load. */
export class TargetProbes {
  private readonly pending = new Map<Probe['detail'], Probe>()
  private nextId = 1
  private latestReply = 0

  invalidate(): void {
    this.pending.clear()
    this.latestReply = this.nextId++
  }

  start(host: BotTargetsHost, detail: Probe['detail'] = 'full'): Probe {
    const existing = this.pending.get('full') ?? this.pending.get(detail)
    if (existing) return existing
    const call: BotRemoteCall =
      detail === 'projects' ? { kind: 'list_targets', detail } : { kind: 'list_targets' }
    const probe: Probe = {
      id: this.nextId++,
      detail,
      promise: host.callRemote(call).finally(() => this.detach(probe)),
    }
    this.pending.set(detail, probe)
    return probe
  }

  /** A timed-out caller stops sharing the probe with new callers. Existing waiters keep it. */
  detach(probe: Probe): void {
    if (this.pending.get(probe.detail) === probe) this.pending.delete(probe.detail)
  }

  /** A slower, earlier reply must not undo a later one, even within the same connection. */
  accept(probe: Probe): boolean {
    if (probe.id < this.latestReply) return false
    this.latestReply = probe.id
    return true
  }
}
