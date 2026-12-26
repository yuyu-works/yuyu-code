// Switching back to an earlier agent: picking a resumable native session, verifying it has not
// been touched outside Kettu, reattaching takeover threads without replaying away intervening
// turns, and starting over from turn 1 when resuming a carried takeover fails.

import { decodeProviderModelChoice } from '@shared/agent-providers'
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
  readonly notingTail: Map<string, Promise<void>>
  connect(live: Live): Promise<unknown>
  update(live: Live, changes: Partial<SessionView>, keepUnseen?: boolean): void
  touch(sessionId: string): void
  failStart(live: Live, error: unknown, failure: Failure): unknown
  clearUnseenError(sessionId: string, record: SessionRecord, save?: boolean): boolean
  checkpoint(live: Live): void
  save(live: Live): void
  sharedOutside(record: SessionRecord): boolean
  heldBy(record: SessionRecord): Promise<boolean>
  writtenOutside(record: SessionRecord): Promise<boolean>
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
  explicitModel: string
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
 * Returns the model explicitly named by a switch (`provider.model` or a model option in
 * `values`), or `''` when the switch left the model up to defaults.
 */
export function explicitModelFromChoice(
  provider: SessionProviderView | null | undefined,
  values: Readonly<Record<string, string | boolean>>,
  modelOptionIds: Iterable<string>,
): string {
  const fromProvider = provider?.model?.trim()
  if (fromProvider) return fromProvider
  for (const id of modelOptionIds) {
    const raw = values[id]
    if (typeof raw !== 'string') continue
    const decoded = decodeProviderModelChoice(raw)
    const candidate = (decoded ? decoded.modelId : raw).trim()
    if (candidate) return candidate
  }
  return ''
}

/**
 * When ZCode resumes an earlier provider-backed thread without an explicitly chosen model,
 * keeps the earlier thread's model so defaults do not rewrite ZCode's provider configuration.
 */
export function resumedProviderForBack(
  agentId: AgentId,
  explicitModel: string,
  nextProvider: SessionProviderView | null,
  back: EarlierAgent | undefined,
): SessionProviderView | null {
  if (!back || !nextProvider || harnessOf(agentId) !== 'zcode' || explicitModel.trim() !== '') {
    return nextProvider
  }
  const earlierModel = back.provider?.model?.trim()
  return earlierModel ? { ...nextProvider, model: earlierModel } : nextProvider
}

/**
 * Picks the latest earlier native session for `agentId` that may still be resumed.
 *
 * Same-agent provider handoffs and role handoffs always start a fresh native session.
 * An earlier native session may only resume when it ran under the same provider and protocol;
 * legacy entries without a recorded provider resume only for an implicit switch when both
 * default and target are official sign-in. ZCode locks a thread to its initial model, so naming
 * a different model starts fresh, while leaving the model unspecified resumes with the earlier
 * model. Entries marked unresumable (opened fresh and left before any prompt ran) are skipped.
 * One its process still has open would go on there with MCP servers that ended as it was left.
 */
export function findEarlierCandidate({
  earlier,
  agentId,
  skipEarlier,
  provider,
  defaultProvider,
  nextProvider,
  explicitModel,
  open,
  agentProviders,
}: FindEarlierCandidateParams): EarlierAgent | undefined {
  const legacyOfficialMatch =
    provider === undefined && defaultProvider === null && nextProvider === null
  const isZcode = harnessOf(agentId) === 'zcode'
  const explicitZcodeModel = isZcode ? explicitModel.trim() : ''
  return skipEarlier
    ? undefined
    : earlier.findLast((item) => {
        if (item.agentId !== agentId || item.acpSessionId === '' || item.unresumable) {
          return false
        }
        if (open?.has(item.acpSessionId)) return false
        if (
          explicitZcodeModel !== '' &&
          (item.provider?.model?.trim() || '') !== explicitZcodeModel
        ) {
          return false
        }
        if (item.provider === undefined) return legacyOfficialMatch
        const targetForProtocol =
          isZcode && explicitZcodeModel === '' && nextProvider && item.provider?.model?.trim()
            ? { ...nextProvider, model: item.provider.model }
            : nextProvider
        return sameEarlierProvider(agentProviders, agentId, item.provider, targetForProtocol)
      })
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

  /**
   * Picks and verifies the latest resumable earlier session for `agentId`, clearing any stale
   * entry that fails `canResumeEarlier` and keeping ZCode's earlier model when none was named.
   */
  async resolveEarlier(params: {
    live: Live
    earlier: EarlierAgent[]
    agentId: AgentId
    skipEarlier: boolean
    provider: SessionProviderView | null | undefined
    values: Readonly<Record<string, string | boolean>>
    modelOptionIds: Iterable<string>
    defaultProvider: SessionProviderView | null
    nextProvider: SessionProviderView | null
    assertOwned: () => void
  }): Promise<{
    back: EarlierAgent | undefined
    earlier: EarlierAgent[]
    nextProvider: SessionProviderView | null
  }> {
    const { live, agentId, skipEarlier, provider, values, modelOptionIds, defaultProvider } = params
    const explicitModel = explicitModelFromChoice(provider, values, modelOptionIds)
    let earlier = params.earlier
    let back = findEarlierCandidate({
      earlier,
      agentId,
      skipEarlier,
      provider,
      defaultProvider,
      nextProvider: params.nextProvider,
      explicitModel,
      open: this.host.deps.agents.runtime(agentId)?.connection.keptOpen,
      agentProviders: this.host.deps.agentProviders,
    })
    if (back) {
      const usable = await this.canResumeEarlier(live, back)
      params.assertOwned()
      if (!usable) {
        earlier = clearEarlierEntries(earlier, agentId, back.acpSessionId)
        back = undefined
      }
    }
    const nextProvider = resumedProviderForBack(agentId, explicitModel, params.nextProvider, back)
    return { back, earlier, nextProvider }
  }

  /**
   * Waits for any pending outside-tail write and backfills a missing baseline before leaving a
   * tail-baselined agent so later switch-back checks can tell whether an outside program wrote.
   */
  async syncTailBeforeLeave(
    record: SessionRecord,
    from: AgentId,
    skipBaseline: boolean,
    assertOwned: () => void,
  ): Promise<void> {
    const pendingNote = this.host.notingTail.get(record.id)
    if (pendingNote) {
      await pendingNote.catch(() => {})
      assertOwned()
    }
    if (
      !skipBaseline &&
      record.acpSessionId !== '' &&
      record.outsideTail === undefined &&
      this.host.usesTailBaseline(harnessOf(from))
    ) {
      await this.host.writtenOutside(record)
      assertOwned()
    }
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
    const freshAttach = await this.host.freshAttachForRenew(live, runtime, attach)
    let setup: RenewedSetup
    let nextOwn = own
    try {
      carry.fromTurn = 1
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
