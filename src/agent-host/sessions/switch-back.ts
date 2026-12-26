// Switching back to an earlier agent: picking a resumable native session, verifying it has not
// been touched outside Kettu, reattaching takeover threads without replaying away intervening
// turns, and starting over from turn 1 when resuming a carried takeover fails.

import {
  harnessOf,
  type AgentId,
  type HarnessId,
  type SessionProviderView,
  type SessionView,
} from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { EarlierAgent, PendingCarry, SessionRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import {
  modeRank,
  normalizeModeAlias,
  startedMode,
  type ModeRank,
  type RankedHarness,
} from '../started-mode'
import { turnsBefore } from './fork'
import type { Failure, Live } from './live'
import { sameEarlierProvider, type SwitchProvider } from './provider-line'
import { workDir } from './worktree-records'

/** What switch-back coordination needs of the session manager. */
export interface SwitchBackHost {
  readonly deps: SessionManagerDeps
  current(live: Live): boolean
  readonly notingTail: Map<string, Promise<void>>
  connect(live: Live): Promise<unknown>
  update(live: Live, changes: Partial<SessionView>, keepUnseen?: boolean): void
  touch(sessionId: string): void
  failStart(live: Live, error: unknown, failure: Failure): unknown
  clearUnseenError(sessionId: string, record: SessionRecord, save?: boolean): boolean
  checkpoint(live: Live): void
  sharedOutside(record: SessionRecord): boolean
  heldBy(record: SessionRecord): Promise<boolean>
  writtenOutside(record: SessionRecord): Promise<boolean>
  usesTailBaseline(harness: HarnessId): boolean
}

/** A retry may have been waiting while the parent lost its grant. */
export function stricterRank(requested?: ModeRank, current?: ModeRank): ModeRank | undefined {
  return current !== undefined && (requested === undefined || current < requested)
    ? current
    : requested
}

/** Inherited modes exclude plan, but an explicit plan must not become an editable mode. */
export function takeoverMode(
  harness: RankedHarness,
  current: string,
  maxRank: ModeRank,
  allowFullAccess: boolean,
  carry: PendingCarry,
  modeIds: ReadonlySet<string>,
): string {
  if (normalizeModeAlias(harness, current) === 'plan') {
    const rank = modeRank(harness, 'plan')
    const explicit = Object.entries(carry.values ?? {}).some(
      ([id, value]) =>
        (id === 'mode' || modeIds.has(id)) && typeof value === 'string' && value.trim() === 'plan',
    )
    if (explicit && rank !== null && rank <= maxRank) return 'plan'
  }
  return startedMode(harness, current, maxRank, { allowFullAccess })
}

export function clearEarlierEntries(
  earlier: EarlierAgent[],
  agentId: AgentId,
  acpSessionId: string,
): EarlierAgent[] {
  return earlier.map((item) =>
    item.agentId === agentId && item.acpSessionId === acpSessionId
      ? { ...item, acpSessionId: '' }
      : item,
  )
}

/** Publish only native-session fields. Other settings may have changed while opening. */
export function commitRenewal(
  record: SessionRecord,
  next: SessionRecord,
  restartCarry: boolean,
): void {
  if (restartCarry && record.carry) {
    record.carry = { ...record.carry, fromTurn: 1 }
    if (record.earlier && record.acpSessionId) {
      record.earlier = clearEarlierEntries(record.earlier, record.agentId, record.acpSessionId)
    }
    delete record.memorySentTo
  }
  record.acpSessionId = next.acpSessionId
  record.configDir = next.configDir
  record.promptPrefixRef = next.promptPrefixRef
  delete record.promptPrefixSnapshot
  if (next.systemPromptSentTo === next.acpSessionId) record.systemPromptSentTo = next.acpSessionId
  else delete record.systemPromptSentTo
  record.suggestRoute = next.suggestRoute
  delete record.folderMoved
  delete record.outsideTail
  delete record.codexStuckCompactionModel
}

export class SwitchBack {
  constructor(private readonly host: SwitchBackHost) {}

  /**
   * Decide once, before replacing the handoff. A first message is already visible in the
   * thread even when session/new never succeeded. Only startNew can send it.
   */
  async prepareHandoff(
    live: Live,
    params: {
      agentId: AgentId
      entryId: string
      choice: SwitchProvider
      target: SessionProviderView | null
      officialDefault: () => boolean
      roleChange: boolean
      unprompted: boolean
      assertOwned: () => void
    },
  ) {
    const { record } = live
    const { agentId, entryId, choice, target, roleChange, unprompted, assertOwned } = params
    const from = record.agentId
    const first =
      live.first !== null ||
      live.heldFirst !== null ||
      (!record.acpSessionId && !record.earlier?.length)
    const failedStart =
      !record.acpSessionId &&
      (live.thread.session.status === 'auth_required' || live.thread.session.status === 'failed')
    const limit = record.carry?.maxRank
    const check = () => {
      assertOwned()
      if (!this.host.current(live) || record.agentId !== from) {
        throw new HostError('busy', t('session.openFirst'))
      }
    }
    check()
    if (!first && !roleChange && !unprompted && record.acpSessionId) {
      const note = this.host.notingTail.get(live.id)
      if (note) {
        await note.catch(() => {})
        check()
      }
      if (record.outsideTail === undefined && this.host.usesTailBaseline(harnessOf(from))) {
        await this.host.writtenOutside(record)
        check()
      }
    }

    const earlier = (record.earlier ?? []).map((item) =>
      roleChange ? { ...item, acpSessionId: '' } : item,
    )
    // A session taken back but left before sending is still listed with the turns it saw.
    if (
      record.acpSessionId &&
      !earlier.some((item) => item.agentId === from && item.acpSessionId === record.acpSessionId)
    ) {
      earlier.push({
        agentId: from,
        acpSessionId: roleChange ? '' : record.acpSessionId,
        ...(record.configDir && !roleChange ? { configDir: record.configDir } : {}),
        ...(record.outsideTail && !roleChange && !unprompted
          ? { outsideTail: record.outsideTail }
          : {}),
        provider: record.provider ? { ...record.provider } : null,
        ...(!roleChange && unprompted ? { unresumable: true as const } : {}),
        endedAt: entryId,
      })
    }

    const fresh = {
      earlier,
      provider: target,
      fromTurn: 1,
      back: undefined,
      startNew: first,
    }
    if (first || failedStart || roleChange || (from === agentId && choice.provider !== undefined)) {
      return fresh
    }

    const open = this.host.deps.agents.runtime(agentId)?.connection.keptOpen
    const zcode = harnessOf(agentId) === 'zcode'
    // ZCode binds a thread to one model. Route and launch with that same model.
    const providerFor = (item: EarlierAgent) =>
      zcode && !choice.explicitModel && target && item.provider?.model
        ? { ...target, model: item.provider.model }
        : target
    const candidate = earlier.findLast((item) => {
      if (
        item.agentId !== agentId ||
        !item.acpSessionId ||
        item.unresumable ||
        open?.has(item.acpSessionId)
      ) {
        return false
      }
      if (zcode && choice.explicitModel && item.provider?.model?.trim() !== choice.explicitModel) {
        return false
      }
      if (item.provider === undefined) {
        return choice.provider === undefined && target === null && params.officialDefault()
      }
      return sameEarlierProvider(
        this.host.deps.agentProviders,
        agentId,
        item.provider,
        providerFor(item),
      )
    })
    if (!candidate) return fresh
    const usable = await this.canResumeEarlier(live, candidate)
    check()
    if (limit !== record.carry?.maxRank || open?.has(candidate.acpSessionId)) return fresh
    if (!usable) {
      return { ...fresh, earlier: clearEarlierEntries(earlier, agentId, candidate.acpSessionId) }
    }
    return {
      earlier,
      provider: providerFor(candidate),
      fromTurn: turnsBefore(live.thread, candidate.endedAt) + 1,
      back: candidate,
      startNew: false,
    }
  }

  /**
   * Attaches a takeover session whose thread already holds turns from other agents without
   * running a full replay that would reset the thread and erase those intervening turns.
   */
  async attachTakeoverWithoutReplay(live: Live): Promise<void> {
    const expectedAgentId = live.record.agentId
    const expectedGeneration = live.handoffGeneration ?? 0
    const sameLive = (): boolean =>
      this.host.current(live) &&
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

  /** The next prompt can arrive long after the handoff. Check again without changing the index. */
  async checkTakeoverResume(
    live: Live,
    carry: PendingCarry,
    expectedAgentId: AgentId,
    expectedGeneration: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const { record } = live
    const usable = await this.canResumeEarlier(live, {
      agentId: record.agentId,
      acpSessionId: record.acpSessionId,
      configDir: record.configDir,
      outsideTail: record.outsideTail,
      endedAt: carry.entryId,
    })
    signal?.throwIfAborted()
    if (
      !this.host.current(live) ||
      record.agentId !== expectedAgentId ||
      (live.handoffGeneration ?? 0) !== expectedGeneration
    ) {
      throw new HostError('busy', t('session.openFirst'))
    }
    return usable && record.carry?.maxRank === carry.maxRank
  }

  /**
   * Checks whether an earlier native session is still safe to resume: not held or written to by an
   * outside program, and not deleted since we recorded its tail baseline on departure.
   */
  private async canResumeEarlier(live: Live, item: EarlierAgent): Promise<boolean> {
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
    return item.outsideTail !== undefined && tail.uuid === item.outsideTail
  }
}
