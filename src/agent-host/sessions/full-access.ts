import { isFullAccessMode } from '@shared/agents'
import type { SessionRecord } from '../storage'
import { fullAccessHolds, holdsOutsideText } from '../turn-origin'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'

export function leavingFullAccess(live: Live | undefined): boolean {
  return (
    live?.thread.session.config.some(
      (option) =>
        option.category === 'mode' &&
        option.pending &&
        typeof option.pending.value === 'string' &&
        !isFullAccessMode(option.pending.value),
    ) ?? false
  )
}

function unscoped(live: Live | undefined): boolean {
  return !live || (live.routineScope === null && !live.closing && !live.removing)
}

/** On another computer this only qualifies the request for a decision at the Bot's home. */
export function botWorkHoldsFullAccess(
  record: SessionRecord,
  live: Live | undefined,
  hasGrant: SessionManagerDeps['botWorkHasFullAccess'],
): boolean {
  const { bot } = record
  return (
    record.origin === 'bot_work' &&
    !!bot &&
    record.botFullAccessTurn === true &&
    fullAccessHolds(record.received) &&
    !record.botTurnRestore &&
    !live?.botTurn &&
    unscoped(live) &&
    (bot.homeHostId != null || hasGrant?.(bot.botId, record.id, bot.requestId) === true)
  )
}

/** The app cannot verify a remote Bot's grant here, even when the agent can ask home. */
export function canUseFullAccessTier(
  record: SessionRecord,
  live: Live | undefined,
  deps: Pick<SessionManagerDeps, 'botWorkHasFullAccess' | 'botPaused'>,
): boolean {
  if (holdsOutsideText(record) || leavingFullAccess(live)) return false
  switch (record.origin) {
    case 'routine':
      // Scheduled runs have a fresh origin even when an old channel mark is all that remains.
      return !record.startedOutside && unscoped(live)
    case 'user':
      return unscoped(live)
    case 'bot_main':
      return !!record.bot && deps.botPaused?.(record.bot.botId) === false && unscoped(live)
    case 'bot_work':
      return (
        record.bot?.homeHostId == null &&
        botWorkHoldsFullAccess(record, live, deps.botWorkHasFullAccess)
      )
    default:
      return false
  }
}
