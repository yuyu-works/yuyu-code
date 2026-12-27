// How a Bot's message runs in a session it did not start, and what is said when it cannot.

import { botTurnLevel, scopeLevelOf, scopeOfLevel } from '@shared/bot-grants'
import { readHoldOf } from '@shared/bot-read-agents'
import { BOT_GATED_HARNESSES, type BotGrantLevel } from '@shared/bots'
import { harnessOf } from '@shared/agents'
import { template } from '@shared/message-templates'
import { effectiveModeOf, type ModeRank } from '@shared/permission-modes'
import { askingModeForScope, type PermissionScope } from '@shared/routines'
import type { AgentId, ConfigOption, FromSession, QueuedPrompt } from '@shared/thread'
import type { PromptOptions } from '../connection'
import { t } from '../i18n'
import { starterRank } from '../started-mode'
import { canSend } from './agent-tasks'
import { nextModeOf, ownModeOf } from './bot-levels'
import type { Live, Turn } from './live'
import { aboveCodexPlan } from './outside-turns'
import { interSessionBatch } from './prompt-queue'

/** As the session is, or in `mode` with Kettu answering inside `scope`. */
export type BotTurnPlan =
  { optionId: string; mode: string; scope: PermissionScope | null } | { mode: null }

function limitSender(item: QueuedPrompt, level: BotGrantLevel): void {
  const { from } = item
  if (from?.bot && level !== from.bot.level) item.from = { ...from, bot: { ...from.bot, level } }
}

/** Keep the limit on the queued copy, including when a failed dispatch puts it back. */
export function keepBotCeiling(live: Live, item: QueuedPrompt): void {
  const { from } = item
  const { agentId } = live.record
  if (!from?.bot || harnessOf(agentId) !== 'codex') return
  const planning = effectiveModeOf(agentId, live.thread.session.config)?.planning === true
  const rank = starterRank('codex', ownModeOf(live) ?? undefined, planning)
  limitSender(item, botTurnLevel(from.bot.level, rank).level)
}

/** A full-access Bot also needs a limit if the owner starts planning after dispatch. */
export function botPromptOptions(live: Live, turn: Turn): Pick<PromptOptions, 'botTurn'> {
  const item = turn.openedWith
  if (
    turn.interSession !== 'directive' ||
    !item?.from?.bot ||
    harnessOf(live.record.agentId) !== 'codex'
  ) {
    return {}
  }
  return {
    botTurn: {
      mode: item.from.bot.level === 'read' ? 'read-only' : (live.botTurnMode?.mode ?? null),
      onReadOnly() {
        if (live.turn !== turn || turn.ended) return
        if (live.botTurn && live.routineScope?.level !== 'read') live.routineScope = null
        limitSender(item, 'read')
      },
    },
  }
}

/** The plan for a turn at `level`; null when the agent has no mode narrow enough. */
export function planBotTurn(
  live: Live,
  level: BotGrantLevel,
  outside: boolean,
  rankOf: (agentId: AgentId, config: readonly ConfigOption[]) => ModeRank | null,
): BotTurnPlan | null {
  const config = live.thread.session.config
  const option = config.find(
    (candidate) => candidate.category === 'mode' && candidate.type === 'select',
  )
  // While a Bot's lowered mode is still set, the user's own mode is the one to compare with.
  const own = ownModeOf(live)
  const userConfig = config.map((item) =>
    item === option && own !== null ? { ...item, value: own } : item,
  )
  const agentId = live.record.agentId
  if (outside && level === 'read' && readHoldOf(agentId) === 'none') return null
  const turn = botTurnLevel(level, rankOf(agentId, userConfig))
  if (turn.level === 'full') return { mode: null }
  if (!turn.lowers) {
    // An already limited session still needs a ceiling at dispatch and on retries. Keep its
    // usual approval behavior when no downgrade is needed.
    if (!option) return { mode: null }
    if (own === null) return null
    if (aboveCodexPlan(live, own)) {
      const mode = askingModeForScope(agentId, 'read')
      if (!mode || !option.choices?.some((choice) => choice.value === mode)) return null
      return { optionId: option.id, mode, scope: null }
    }
    const current = { optionId: option.id, mode: own, scope: live.routineScope }
    const pending = nextModeOf(live)
    if (pending === null) return current
    // Antigravity can leave the process in full access until a pending restart succeeds.
    const next = config.map((item) => (item === option ? { ...item, value: pending } : item))
    if (
      !botTurnLevel(turn.level, rankOf(agentId, config)).lowers &&
      !botTurnLevel(turn.level, rankOf(agentId, next)).lowers
    )
      return current
  }
  const asking = turn.lowers ? askingModeForScope(agentId, scopeLevelOf(turn.level)) : own
  if (asking === null || !option || !option.choices?.some((c) => c.value === asking)) {
    return null
  }
  return {
    optionId: option.id,
    mode: asking,
    scope: BOT_GATED_HARNESSES.has(harnessOf(agentId)) ? scopeOfLevel(turn.level) : null,
  }
}

export function matchesBotMode(live: Live, plan: BotTurnPlan, changing: boolean): boolean {
  if (plan.mode === null) return true
  return (
    !changing &&
    !aboveCodexPlan(live, plan.mode) &&
    nextModeOf(live) === null &&
    live.thread.session.config.some(
      (option) => option.id === plan.optionId && option.value === plan.mode,
    )
  )
}

export function queuedNextTurnNotice() {
  return {
    severity: 'info' as const,
    title: t('notice.queuedNextTurn.title'),
    titleTemplate: template('notice.queuedNextTurn.title'),
  }
}

/** What the owner is told of dropped messages; null when only webhook calls were, which say so. */
export function droppedNotice(batch: readonly { from?: FromSession }[], agent: string) {
  if (batch.every((item) => item.from?.webhookCall)) return null
  return {
    severity: 'warning' as const,
    title: t('session.messageDropped.title'),
    description: t('session.messageDropped.description', {
      from: batch[0]!.from?.title ?? '',
      agent,
    }),
  }
}

/** Another delivery request must not bring the same message forward during its delay. */
function hasPendingRetry(live: Live): boolean {
  const retry = live.botModeRetry
  return !!retry && live.pendingInterSession.some((item) => item.id === retry.id)
}

export function waitingForBotMode(live: Live): boolean {
  return live.interSessionTimer !== null && hasPendingRetry(live)
}

export function clearBatchTimer(live: Live): void {
  if (live.interSessionBatchTimer) {
    clearTimeout(live.interSessionBatchTimer)
    delete live.interSessionBatchTimer
  }
}

function senderKey({ from }: QueuedPrompt): string {
  const sender = from?.bot ? 'bot:' + from.bot.id : 'session:' + (from?.sessionId ?? '')
  return (from?.hostId ?? '') + '\0' + sender
}

/** Each sender's first unsent message decides whether that sender can go during the delay. */
export function batchDuringBotRetry(
  live: Live,
  pending: readonly QueuedPrompt[],
  canRun: (item: QueuedPrompt) => boolean,
): QueuedPrompt[] {
  const waiting = new Set<string>()
  const eligible = (item: QueuedPrompt) =>
    !waiting.has(senderKey(item)) && item.id !== live.botModeRetry?.id && canRun(item)
  for (const [index, item] of pending.entries()) {
    const sender = senderKey(item)
    if (eligible(item)) return interSessionBatch(live.record, pending.slice(index), eligible)
    waiting.add(sender)
  }
  return []
}

/** Even an urgent message must wait behind its sender's earlier work. */
export function mayGoFirst(live: Live, item: QueuedPrompt, canRun: () => boolean): boolean {
  if (!item.now) return false
  const waiting = live.preparingBotMode || hasPendingRetry(live)
  if (!waiting && !item.from?.bot) return true
  const sender = senderKey(item)
  // The opener has left the queue, but interrupting before dispatch would discard it.
  const opening = live.turn?.promptDispatched === false ? live.turn.openedWith : undefined
  if (opening && senderKey(opening) === sender) return false
  if (live.pendingInterSession.some((pending) => senderKey(pending) === sender)) return false
  return !waiting || canRun()
}

/** Keep the message queued and tell the owner once if the agent keeps declining its mode. */
export function retryBotMode(live: Live, id: string, firstMs: number, retry: () => void) {
  const failures = live.botModeRetry?.id === id ? live.botModeRetry.failures + 1 : 1
  live.botModeRetry = { id, failures }
  if (live.interSessionTimer) clearTimeout(live.interSessionTimer)
  live.interSessionTimer = setTimeout(
    () => {
      live.interSessionTimer = null
      retry()
    },
    Math.min(60_000, firstMs * 2 ** (failures - 1)),
  )
  live.interSessionTimer.unref?.()
  if (failures !== 3) return null
  return {
    severity: 'warning' as const,
    title: t('notice.botModeRetry.title'),
    titleTemplate: template('notice.botModeRetry.title'),
    description: t('notice.botModeRetry.description'),
    descriptionTemplate: template('notice.botModeRetry.description'),
  }
}

export function cancelInterSessionTimer(live: Live): void {
  clearBatchTimer(live)
  delete live.botModeRetry
  if (live.interSessionTimer) {
    clearTimeout(live.interSessionTimer)
    live.interSessionTimer = null
  }
}

/** A Bot retry can reattach on demand. Its delay alone need not keep the agent alive. */
export function holdsForInterSession(live: Live): boolean {
  return live.deliveringInterSession || !!live.interSessionBatchTimer
}

export function resetBotModeRetry(live: Live, optionId?: string): boolean {
  if (
    optionId !== undefined &&
    !live.thread.session.config.some((item) => item.id === optionId && item.category === 'mode')
  ) {
    return false
  }
  if (!live.botModeRetry) return false
  cancelInterSessionTimer(live)
  return true
}

interface BotTurnHost {
  setMode(optionId: string, mode: string): Promise<void>
  log(message: string): void
  current(): boolean
  changing(): boolean
  busy(): boolean
  restore(): void
  retry(): void
  resume(): void
  start(): void
}

/** Check the actual mode and start the turn in the same tick, before another setting can take over. */
export async function prepareBotTurn(
  live: Live,
  item: QueuedPrompt,
  plan: Extract<BotTurnPlan, { mode: string }>,
  host: BotTurnHost,
): Promise<void> {
  keepBotCeiling(live, item)
  const userValue = ownModeOf(live)
  live.deliveringInterSession = true
  let ok = userValue !== null
  try {
    // The queue already waited for any setting in flight. Reapplying the same mode would
    // erase the owner's displayed choice when we replan after an overlapping setting.
    if (ok && !matchesBotMode(live, plan, false)) {
      live.preparingBotMode = { item, plan, ready: host.setMode(plan.optionId, plan.mode) }
      await live.preparingBotMode.ready
    }
  } catch (error) {
    ok = false
    host.log(`Could not lower session ${live.id} for a Bot's message: ${(error as Error).message}`)
  } finally {
    delete live.preparingBotMode
    live.deliveringInterSession = false
  }
  if (!host.current() || live.closing || live.removing) return
  const current = live.thread.session.config.find(({ id }) => id === plan.optionId)
  const lowered =
    ok && current?.value === plan.mode && (nextModeOf(live) ?? plan.mode) === plan.mode
  if (lowered) {
    if (live.botModeRetry?.id === item.id) delete live.botModeRetry
    if (userValue !== null && userValue !== plan.mode) {
      live.record.botTurnRestore = {
        optionId: plan.optionId,
        value: userValue,
        applied: plan.mode,
      }
    }
  }
  // Stop and withdrawal remove the queued item even while the agent is taking its mode.
  if (!live.pendingInterSession.includes(item)) {
    host.restore()
    host.resume()
    return
  }
  // Replan after an overlapping choice, keeping the restore mark in case that choice fails.
  const changing = host.changing()
  if (!lowered || changing || !canSend(live.thread.session.status) || host.busy()) {
    // Something else took the session first; the message waits for its next idle moment.
    if (!lowered && !changing) host.retry()
    else host.resume()
    return
  }
  live.pendingInterSession = live.pendingInterSession.filter((pending) => pending !== item)
  live.routineScope = plan.scope
  live.botTurn = true
  live.botTurnMode = plan
  live.used = true
  live.userTurn = false
  live.channelTurn = false
  host.start()
}
