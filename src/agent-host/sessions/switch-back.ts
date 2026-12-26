// Switching back to an earlier agent: picking a resumable native session, verifying it has not
// been touched outside Kettu, reattaching takeover threads without replaying away intervening
// turns, and starting over from turn 1 when resuming a carried takeover fails.

import {
  harnessOf,
  type AgentId,
  type ConfigOption,
  type HarnessId,
  type SessionProviderView,
  type SessionView,
} from '@shared/thread'
import type { AgentRuntime } from '../agent-manager/deps'
import type { AgentConnection, SessionOptions } from '../connection'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { SessionProviderLaunchSpec } from '../providers/adapters'
import type { EarlierAgent, PendingCarry, SessionRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import { isTakeoverCarry } from './fork'
import type { Failure, Live } from './live'
import { sameEarlierProvider } from './provider-line'
import { modelOf } from './usage-values'
import { workDir } from './worktree-records'

export interface RenewedSetup {
  config: ConfigOption[]
  modelLevels?: Record<string, ConfigOption | null>
  modelSpeeds?: Record<string, ConfigOption | null>
  modelProvider?: string
}

/** What switch-back coordination needs of the session manager. */
export interface SwitchBackHost {
  readonly deps: SessionManagerDeps
  readonly live: Map<string, Live>
  connect(live: Live): Promise<unknown>
  update(live: Live, changes: Partial<SessionView>, keepUnseen?: boolean): void
  touch(sessionId: string): void
  failStart(live: Live, error: unknown, failure: Failure): unknown
  clearUnseenError(sessionId: string, record: SessionRecord, save?: boolean): boolean
  checkpoint(live: Live): void
  save(live: Live): void
  sharedOutside(record: SessionRecord): boolean
  heldBy(record: SessionRecord): Promise<boolean>
  usesTailBaseline(harness: HarnessId): boolean
  freshAttachForRenew(
    live: Live,
    runtime: AgentRuntime,
    previous: SessionOptions,
  ): Promise<SessionOptions>
  renew(
    live: Live,
    connection: AgentConnection,
    attach: SessionOptions,
    runtime?: AgentRuntime | null,
    cwd?: string,
  ): Promise<RenewedSetup>
  adoptBridgeLease(live: Live, launch?: SessionProviderLaunchSpec): void
  replaceMissingOmpModelInRecord(
    record: SessionRecord,
    missingModel: string,
    fallbackModel: string | null,
  ): boolean
}

export interface FindEarlierCandidateParams {
  earlier: readonly EarlierAgent[]
  agentId: AgentId
  skipEarlier: boolean
  provider: SessionProviderView | null | undefined
  defaultProvider: SessionProviderView | null
  nextProvider: SessionProviderView | null
  open: { has(sessionId: string): boolean } | undefined
  agentProviders: SessionManagerDeps['agentProviders']
}

/** Returns `earlier` with `acpSessionId` cleared on entries matching `agentId` and `acpSessionId`. */
export function clearEarlierEntries(
  earlier: readonly EarlierAgent[],
  agentId: AgentId,
  acpSessionId: string,
): EarlierAgent[] {
  if (!acpSessionId) return [...earlier]
  return earlier.map((item) =>
    item.agentId === agentId && item.acpSessionId === acpSessionId
      ? { ...item, acpSessionId: '' }
      : item,
  )
}

/**
 * Picks the latest earlier native session for `agentId` that may still be resumed.
 *
 * Same-agent provider handoffs and role handoffs always start a fresh native session.
 * An earlier native session may only resume when it ran under the same provider and protocol;
 * legacy entries without a recorded provider resume only for an implicit switch when both
 * default and target are official sign-in. ZCode locks a thread to its initial model, so naming
 * a different model starts fresh. One its process still has open would go on there with MCP
 * servers that ended as it was left.
 */
export function findEarlierCandidate({
  earlier,
  agentId,
  skipEarlier,
  provider,
  defaultProvider,
  nextProvider,
  open,
  agentProviders,
}: FindEarlierCandidateParams): EarlierAgent | undefined {
  const legacyOfficialMatch =
    provider === undefined && defaultProvider === null && nextProvider === null
  const nextZcodeModel = harnessOf(agentId) === 'zcode' ? nextProvider?.model?.trim() || '' : ''
  return skipEarlier
    ? undefined
    : earlier.findLast(
        (item) =>
          item.agentId === agentId &&
          item.acpSessionId !== '' &&
          !open?.has(item.acpSessionId) &&
          !(nextZcodeModel !== '' && (item.provider?.model?.trim() || '') !== nextZcodeModel) &&
          (item.provider === undefined
            ? legacyOfficialMatch
            : sameEarlierProvider(agentProviders, agentId, item.provider, nextProvider)),
      )
}

export class SwitchBack {
  constructor(private readonly host: SwitchBackHost) {}

  shouldAttachTakeoverWithoutReplay(live: Live): boolean {
    return live.thread.order.length > 0 && isTakeoverCarry(live.record.carry)
  }

  /**
   * Attaches a takeover session whose thread already holds turns from other agents without
   * running a full replay that would reset the thread and erase those intervening turns.
   */
  async attachTakeoverWithoutReplay(live: Live): Promise<void> {
    const expectedAgentId = live.record.agentId
    const expectedGeneration = live.handoffGeneration ?? 0
    const sameLive = (): boolean =>
      !live.closing &&
      !live.removing &&
      this.host.live.get(live.id) === live &&
      live.record.agentId === expectedAgentId &&
      (live.handoffGeneration ?? 0) === expectedGeneration
    this.host.update(live, { status: 'starting', error: null })
    this.host.touch(live.id)
    try {
      await this.host.connect(live)
    } catch (error) {
      if (sameLive()) {
        this.host.failStart(live, error, { action: 'resume' })
      }
      return
    }
    if (!sameLive()) return
    live.failure = null
    live.errorSeen = true
    this.host.clearUnseenError(live.id, live.record, false)
    this.host.update(live, { status: 'ready', error: null })
    this.host.touch(live.id)
    this.host.checkpoint(live)
  }

  clearEarlierSessionId(record: SessionRecord, agentId: AgentId, acpSessionId: string): void {
    if (!acpSessionId || !record.earlier) return
    record.earlier = clearEarlierEntries(record.earlier, agentId, acpSessionId)
  }

  /**
   * Verifies that a pending takeover's native session is still safe to resume; if not, clears its
   * stored native pointers and resets `carry.fromTurn` to 1 so attach starts fresh with full history.
   */
  async checkTakeoverResume(
    live: Live,
    carry: PendingCarry,
    expectedAgentId: AgentId,
    expectedGeneration: number,
    signal?: AbortSignal,
  ): Promise<PendingCarry> {
    const { record } = live
    const usable = await this.canResumeEarlier(live, {
      agentId: record.agentId,
      acpSessionId: record.acpSessionId,
      configDir: record.configDir,
      outsideTail: record.outsideTail,
      endedAt: carry.entryId,
    })
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    if (
      live.closing ||
      live.removing ||
      this.host.live.get(live.id) !== live ||
      live.record.agentId !== expectedAgentId ||
      (live.handoffGeneration ?? 0) !== expectedGeneration
    ) {
      throw new HostError('busy', t('session.openFirst'))
    }
    if (usable) return carry
    this.clearEarlierSessionId(record, record.agentId, record.acpSessionId)
    record.acpSessionId = ''
    delete record.configDir
    delete record.outsideTail
    delete record.memorySentTo
    delete record.systemPromptSentTo
    const nextCarry: PendingCarry = { ...carry, fromTurn: 1 }
    record.carry = nextCarry
    this.host.save(live)
    return nextCarry
  }

  async renewFailedCarry(
    live: Live,
    connection: AgentConnection,
    attach: SessionOptions,
    runtime: AgentRuntime,
    resolvedCwd: string | undefined,
    carry: PendingCarry,
    own: ConfigOption[],
    missingOmpModel: string | null,
  ) {
    const { record } = live
    const failedAcpSessionId = record.acpSessionId
    const prevFromTurn = carry.fromTurn
    carry.fromTurn = 1
    const freshAttach = await this.host.freshAttachForRenew(live, runtime, attach)
    let setup: RenewedSetup
    let nextOwn = own
    try {
      setup = await this.host.renew(live, connection, freshAttach, runtime, resolvedCwd)
      this.host.adoptBridgeLease(live, freshAttach.providerLaunch)
      if (missingOmpModel) {
        nextOwn = own.filter(
          (option) => !(option.category === 'model' && option.value === missingOmpModel),
        )
        this.host.replaceMissingOmpModelInRecord(record, missingOmpModel, modelOf(setup.config))
      }
    } catch (renewErr) {
      carry.fromTurn = prevFromTurn
      freshAttach.providerLaunch?.bridgeLease?.release()
      throw renewErr
    }
    if (failedAcpSessionId) {
      this.clearEarlierSessionId(record, record.agentId, failedAcpSessionId)
      this.host.save(live)
    }
    return { setup, freshAttach, own: nextOwn }
  }

  /**
   * Checks whether an earlier native session is still safe to resume: not held or written to by an
   * outside program, and not deleted since we recorded its tail baseline on departure.
   */
  async canResumeEarlier(live: Live, item: EarlierAgent): Promise<boolean> {
    const { record } = live
    const probe: SessionRecord = {
      ...record,
      agentId: item.agentId,
      acpSessionId: item.acpSessionId,
      configDir: item.configDir,
      outsideTail: item.outsideTail,
      carry: undefined,
    }
    const outside = this.host.deps.outside
    if (!outside || !this.host.sharedOutside(probe)) return true
    if (await this.host.heldBy(probe)) return false
    const tail = await outside
      .tail(item.agentId, workDir(record), item.acpSessionId, item.configDir ?? null)
      .catch(() => null)
    if (!tail) return item.outsideTail === undefined
    if (!tail.outside) return true
    if (this.host.usesTailBaseline(harnessOf(item.agentId))) {
      if (item.outsideTail === undefined) return false
      return tail.uuid === item.outsideTail
    }
    return tail.uuid === item.outsideTail
  }
}
