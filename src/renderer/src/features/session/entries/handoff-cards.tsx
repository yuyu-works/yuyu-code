// A job handed to a Bot, as two cards in the thread that handed it: the ticket when it goes out,
// and what came back (the result, its files and how long it took). Both are drawn as the same cards
// as a chat's receipts and notices.

import { useMemo } from 'react'
import {
  AlertCircleIcon,
  Clock01Icon,
  File02Icon,
  Image01Icon,
  SquareLock01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { botChatOfSession, type BotAvatar as BotAvatarSpec } from '@shared/bots'
import { EXTERNAL_NAMES } from '@shared/external-bots'
import type { BotHandoffEntry, FromHandoff, FromHandoffFile } from '@shared/thread'
import { toast } from '@renderer/components/ui/toast'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { botQuotaReason } from '@renderer/features/bots/bot-tasks'
import {
  expiredJobReason,
  lostPromptOf,
  useIsPersonalBot,
} from '@renderer/features/bots/personal-agent'
import {
  matchHandoffResultToEntry,
  readHostEnding,
  resolveHandoffEffectiveState,
  resolveLiveDeliverables,
} from '@renderer/features/bots/personal-deliverables'
import { PersonalReassignMenu } from '@renderer/features/bots/personal-reassign-menu'
import { useReassign, type PersonalReassignContext } from '@renderer/features/bots/use-reassign'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { Glyph } from '@renderer/features/shell/glyph'
import { bytes, clockTime, runningFor } from '@renderer/lib/format'
import { botHost, errorMessage, sessionKeyForHost } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import { openBotSpaceFile } from '@renderer/stores/bot-panel'
import { useBotOfChatSession } from '@renderer/stores/bot-pages'
import { useBotsStore } from '@renderer/stores/bots'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openBot } from '@renderer/stores/view'
import { Markdown } from '../markdown'
import { TurnDots } from '../turn-dots'
import { PersonalDeliverablesList, PersonalResultFooter } from './personal-deliverables-card'
import { PersonalHandoffTicket } from './personal-routing-ticket'
import './bot-cards.css'

const IMAGE = /\.(png|jpe?g|gif|webp|svg|heic|avif)$/i

function fallbackAvatar(name: string): BotAvatarSpec {
  return { kind: 'monogram', text: [...(name.trim() || 'B')][0]!, palette: 'slate' }
}

/** The ticket of a job handed to a Bot: who took it, what it is and whether it came back. */
export function HandoffSentCard({
  sessionId,
  entry,
  className,
}: {
  sessionId?: string
  entry: BotHandoffEntry & { title: string }
  className?: string
}) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const bot = useBotsStore((s) => s.byId[entry.botId])
  const botHome = useBotsStore((s) => s.homes[entry.botId] ?? null) ?? botHost(entry.botId)
  const botSessionId = sessionKeyForHost(entry.botSessionId, botHome)
  const ended = useBotsStore((s) =>
    entry.status === 'failed'
      ? resolveHandoffEffectiveState({ entry, requestsById: s.requestsById }).ended
      : undefined,
  )
  const senderBotId = useBotsStore((s) =>
    sessionId
      ? (Object.values(s.byId).find((item) => botChatOfSession(item, sessionId) !== null)?.id ??
        null)
      : null,
  )
  const senderIsPersonal = useIsPersonalBot(senderBotId)
  const name = bot?.name ?? entry.botName
  const provider = bot?.external?.provider
  const asks = useSessionsStore(
    (s) =>
      provider !== undefined &&
      entry.status === 'sent' &&
      s.byId[botSessionId ?? '']?.status === 'awaiting_permission',
  )
  if (senderIsPersonal && senderBotId && sessionId) {
    return (
      <PersonalHandoffTicket
        originBotId={senderBotId}
        sessionId={sessionId}
        entry={entry}
        className={className}
      />
    )
  }
  const open = (): void => {
    if (provider && botSessionId) openBotChat(entry.botId, botSessionId)
    else openBot(entry.botId)
  }
  return (
    <div data-entry-id={entry.id} data-bot-handoff="" className={cn('ks-botcard', className)}>
      <button
        type="button"
        className="ks-botho"
        aria-label={t('handoff.openBotNamed', { name })}
        onClick={open}
      >
        <BotAvatar
          avatar={bot?.avatar ?? fallbackAvatar(name)}
          name={name}
          botId={entry.botId}
          size={26}
        />
        <span className="ks-botho__main">
          <span className="ks-botho__title" title={entry.prompt}>
            {t('handoff.ticketTo')} <b>{name}</b>
            {t('handoff.ticketSep')}
            {entry.title}
          </span>
          <span className="ks-botho__meta">
            {provider
              ? t('handoff.ticketExternal', { name: EXTERNAL_NAMES[provider] })
              : t('handoff.ticketMeta')}
          </span>
        </span>
        {entry.status === 'completed' ? (
          <span className="ks-botst" data-tone="done">
            <Glyph icon={Tick02Icon} size={13} />
            {t('handoff.ticketBack')}
          </span>
        ) : ended ? (
          <span className="ks-botst" data-tone="muted">
            {ended === 'expired' && <Glyph icon={Clock01Icon} size={13} />}
            {t(`yuyu:personalAgent.ticket.status.${ended}`)}
          </span>
        ) : entry.status === 'failed' ? (
          <span className="ks-botst" data-tone="fail">
            <Glyph icon={AlertCircleIcon} size={13} />
            {t('handoff.ticketFailed')}
          </span>
        ) : asks ? (
          <span className="ks-botst" data-tone="needs">
            {t('external.status.asks')}
          </span>
        ) : (
          <span className="ks-botst" data-tone="run">
            <TurnDots phase="working" className="text-(--thread-fox)" />
            {t('handoff.ticketWorking')}
          </span>
        )}
      </button>
    </div>
  )
}

/**
 * What came back from a job handed to a Bot: its answer, the files it saved for the job, how long
 * it took, and a line saying the sender sees nothing else of the Bot.
 */
export function HandoffResultCard({
  sessionId,
  entryId,
  handoff,
  at,
  className,
}: {
  /** The session the report is in, the one that handed the job out. */
  sessionId: string
  /** Optional thread entry ID of this result card for chronological disambiguation. */
  entryId?: string
  handoff: FromHandoff
  at?: number
  className?: string
}) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const bot = useBotsStore((s) => s.byId[handoff.botId])
  const requestsById = useBotsStore((s) => s.requestsById)
  const senderBot = useBotOfChatSession(sessionId)
  const sender = senderBot?.name
  const senderIsPersonal = useIsPersonalBot(senderBot?.id)
  const home = useBotsStore((s) => s.homes?.[handoff.botId] ?? null)
  const revealWorkspace = useBotsStore((s) => s.revealWorkspace)
  const canReveal = !isWeb && home === null
  const name = bot?.name ?? handoff.name
  const failed = handoff.status === 'failed'
  const liveHandoff = useMemo(
    () => senderBot?.handoffs?.find((item) => item.id === handoff.id),
    [senderBot?.handoffs, handoff.id],
  )
  const liveHandoffEntry = useThreadsStore((s) => {
    const state = s.replicas[sessionId]?.state
    if (!state) return undefined
    const entries: BotHandoffEntry[] = []
    for (const id of state.order) {
      const item = state.byId[id]
      if (item?.kind === 'bot_handoff') entries.push(item)
    }
    return matchHandoffResultToEntry({
      entries,
      orderIds: state.order,
      resultEntryId: entryId,
      handoff,
      ledger: senderBot?.handoffs,
      sessionId,
    })
  })
  const effective = useMemo(
    () =>
      resolveHandoffEffectiveState({
        handoff: liveHandoff,
        // The ledger drops a job after a week and the ticket may not be loaded; the report stays.
        entry: liveHandoffEntry ?? {
          handoffId: handoff.id,
          status: handoff.status,
          summary: handoff.result,
        },
        entrySummary: handoff.result,
        requestsById,
      }),
    [liveHandoff, liveHandoffEntry, handoff.id, handoff.status, handoff.result, requestsById],
  )
  const ended = failed ? effective.ended : undefined
  const linkedRequest = effective.linkedRequest
  const expiredReason =
    ended === 'expired' ? expiredJobReason(linkedRequest, linkedRequest?.targetHostName) : null
  const reply = senderIsPersonal && !failed ? handoff.replySuggestion : undefined
  const ownWords =
    ended && readHostEnding(handoff.result) ? null : reply ? reply.rest : handoff.result
  const quotaReason =
    senderIsPersonal && failed && !ended && !linkedRequest?.errorCode
      ? botQuotaReason(handoff.result)
      : null
  const displayResult = [expiredReason, quotaReason, ownWords].filter(Boolean).join('\n\n')
  const nothingToHandOn = ended === 'cancelled' || (failed && effective.tone === 'reassigned')
  const deliverables = useMemo(
    () =>
      senderIsPersonal
        ? resolveLiveDeliverables({
            entry: liveHandoffEntry,
            liveRecord: liveHandoff,
            fallback: handoff,
            legacyFiles: handoff.files,
          })
        : [],
    [senderIsPersonal, liveHandoffEntry, liveHandoff, handoff],
  )
  const reassignContext: PersonalReassignContext | null =
    senderIsPersonal && senderBot
      ? {
          originBotId: senderBot.id,
          handoffId: handoff.id,
          title: handoff.title,
          prompt: lostPromptOf(liveHandoff, liveHandoffEntry?.prompt),
          currentTargetBotId: handoff.botId,
          currentTargetKind: 'bot',
          isOriginalActive: false,
        }
      : null
  const reassign = useReassign(reassignContext, sessionId)
  const external = bot?.external !== undefined || handoff.later === true
  const openHandoffFile = (file: FromHandoffFile) => {
    if (!canReveal) {
      openBot(handoff.botId)
      openBotSpaceFile(handoff.botId, file.path)
      return
    }
    revealWorkspace(handoff.botId, file.path)
      .then((done) => {
        if (!done.ok) toast(t('handoff.revealFailed'), undefined, { tone: 'warning' })
      })
      .catch((error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }))
  }
  return (
    <div
      className={cn('ks-botcard ks-botback', className)}
      data-selectable=""
      data-personal-result={senderIsPersonal ? '' : undefined}
    >
      <div className="ks-botback__head">
        <BotAvatar
          avatar={bot?.avatar ?? handoff.avatar ?? fallbackAvatar(name)}
          name={name}
          botId={handoff.botId}
          size={22}
        />
        <span className="min-w-0 truncate">
          <button type="button" className="ks-botback__name" onClick={() => openBot(handoff.botId)}>
            {name}
          </button>{' '}
          {ended
            ? `· ${t(`yuyu:personalAgent.ticket.status.${ended}`)}`
            : failed
              ? t('handoff.backFailed')
              : handoff.later
                ? t('handoff.backLater')
                : senderIsPersonal
                  ? t('yuyu:personalAgent.deliverables.back')
                  : t('handoff.back')}
          <span className="ks-botback__job">
            {t('handoff.ticketSep')}
            {handoff.title}
          </span>
        </span>
        {external && at !== undefined ? (
          <span className="ks-botback__took">{clockTime(at)}</span>
        ) : (
          handoff.tookMs > 0 && (
            <span className="ks-botback__took">
              {t('handoff.took', { time: runningFor(handoff.tookMs) })}
            </span>
          )
        )}
      </div>
      {displayResult ? (
        <div className={cn('ks-botback__body', failed && !ended && 'ks-botback__body--failed')}>
          <Markdown markdown={displayResult} />
        </div>
      ) : (
        !ended &&
        !reply && <p className="ks-botback__body ks-botback__body--none">{t('handoff.noResult')}</p>
      )}
      {senderIsPersonal && senderBot ? (
        <>
          {deliverables.length > 0 && (
            <PersonalDeliverablesList
              botId={senderBot.id}
              ownerBotId={handoff.botId}
              sessionId={sessionId}
              items={deliverables}
              variant="indent"
            />
          )}
          {!nothingToHandOn && (
            <PersonalResultFooter
              botId={senderBot.id}
              ownerBotId={handoff.botId}
              sessionId={sessionId}
              title={handoff.title}
              summary={displayResult}
              reply={reply}
              deliverables={deliverables}
              failed={failed}
              reassign={
                reassignContext && (
                  <PersonalReassignMenu
                    context={reassignContext}
                    reassign={reassign}
                    label={t('yuyu:personalAgent.ticket.giveToOther')}
                    variant="outline"
                    size="dialog"
                  />
                )
              }
            />
          )}
        </>
      ) : (
        <>
          {handoff.files && handoff.files.length > 0 && (
            <div className="ks-botback__files">
              {handoff.files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  className="ks-botfile"
                  title={canReveal ? t('handoff.revealFile', { name: file.name }) : file.name}
                  onClick={() => openHandoffFile(file)}
                >
                  <span className="ks-botfile__ic" aria-hidden>
                    <Glyph icon={IMAGE.test(file.name) ? Image01Icon : File02Icon} size={13} />
                  </span>
                  <span className="truncate">{file.name}</span>
                  <small>{bytes(file.bytes)}</small>
                </button>
              ))}
            </div>
          )}
          <div className="ks-botback__foot">
            <Glyph icon={SquareLock01Icon} size={11} />
            {external
              ? sender
                ? t('handoff.privacyExternal', { from: sender, name })
                : t('handoff.privacyExternalSession', { name })
              : sender
                ? t('handoff.privacy', { from: sender, name })
                : t('handoff.privacySession', { name })}
          </div>
        </>
      )}
    </div>
  )
}
