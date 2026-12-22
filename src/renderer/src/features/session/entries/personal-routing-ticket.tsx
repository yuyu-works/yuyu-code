// Routing receipt ticket card for the Personal Agent (#408): shows destination (specialist Bot
// or self session), computer & project, live state (including Needs you / Waiting for computer /
// Queued / Expired on handed-off jobs), one-click Reassign, expandable human-readable Details,
// and contextual footers for offline computers or failures.

import { lazy, Suspense, useMemo, useState } from 'react'
import {
  AlertCircleIcon,
  Clock01Icon,
  ComputerIcon,
  InformationCircleIcon,
  MoreHorizontalIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type {
  BotAvatar as BotAvatarSpec,
  BotGrantLevel,
  BotHandoffView,
  BotReassignRef,
  BotRequest,
  BotRequestStatus,
} from '@shared/bots'
import type { BotHandoffEntry, BotReceiptJob } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import {
  botDeliveryOutcome,
  botErrorOneLine,
  expiryHoursLeft,
} from '@renderer/features/bots/bot-tasks'
import {
  canMovePersonalRequestLocal,
  normalizeReassignProjectPath,
} from '@renderer/features/bots/personal-agent'
import {
  matchHandoffResultToEntry,
  pairHandoffEntriesWithLedger,
  readHandoffId,
  readHandoffTargetMeta,
  readReassignedFrom,
  readReassignedTo,
  readRoutingReason,
  resolveHandoffDisplayTarget,
  resolveHandoffEffectiveState,
  resolveLiveDeliverables,
} from '@renderer/features/bots/personal-deliverables'
import type { PersonalReassignContext } from '@renderer/features/bots/personal-reassign-dialog'
import { Glyph } from '@renderer/features/shell/glyph'
import { runningFor } from '@renderer/lib/format'
import { botHost, errorMessage } from '@renderer/lib/host'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import { openBot } from '@renderer/stores/view'
import { TurnDots } from '../turn-dots'
import { PersonalDeliverablesList } from './personal-deliverables-card'
import { useLiveJob } from './use-live-job'
import './bot-cards.css'
import '@renderer/features/bots/personal-agent.css'

const PersonalReassignDialog = lazy(() =>
  import('@renderer/features/bots/personal-reassign-dialog').then((m) => ({
    default: m.PersonalReassignDialog,
  })),
)

type TicketTone =
  | 'running'
  | 'queued'
  | 'waiting_host'
  | 'needs_you'
  | 'done'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'stopped'
  | 'reassigned'

function fallbackAvatar(name: string): BotAvatarSpec {
  return { kind: 'monogram', text: [...(name.trim() || 'B')][0]!, palette: 'slate' }
}

function ticketStateLabel(
  tone: TicketTone,
  reassignedTo: BotReassignRef | undefined,
  destName: string,
  t: ReturnType<typeof useTranslation<readonly ['yuyu', 'bots']>>['t'],
): string {
  switch (tone) {
    case 'reassigned':
      return reassignedTo?.kind === 'self'
        ? t('yuyu:personalAgent.ticket.status.reassignedSelf')
        : t('yuyu:personalAgent.ticket.status.reassignedTo', { name: destName })
    case 'running':
      return t('yuyu:personalAgent.ticket.status.running')
    case 'queued':
      return t('yuyu:personalAgent.ticket.status.queued')
    case 'waiting_host':
      return t('yuyu:personalAgent.ticket.status.waitingHost')
    case 'needs_you':
      return t('yuyu:personalAgent.ticket.status.needsYou')
    case 'done':
      return t('yuyu:personalAgent.ticket.status.done')
    case 'failed':
      return t('yuyu:personalAgent.ticket.status.failed')
    case 'expired':
      return t('yuyu:personalAgent.ticket.status.expired')
    case 'cancelled':
      return t('yuyu:personalAgent.ticket.status.cancelled')
    case 'stopped':
      return t('yuyu:personalAgent.ticket.status.stopped')
  }
}

function TicketStateBadge({
  tone,
  elapsed,
  reassignedTo,
}: {
  tone: TicketTone
  elapsed: string | null
  reassignedTo?: BotReassignRef
}) {
  const { t } = useTranslation('yuyu')
  const byId = useBotsStore((s) => s.byId)
  // Animate status transitions ONLY when `tone` changes after mount (never on initial paint when
  // reopening a cached chat).
  const [tracked, setTracked] = useState<{ tone: TicketTone; swapped: boolean }>({
    tone,
    swapped: false,
  })
  if (tracked.tone !== tone) {
    setTracked({ tone, swapped: true })
  }
  const swappedAttr = tracked.swapped ? '' : undefined

  if (tone === 'reassigned') {
    const destName = reassignedTo
      ? (byId[reassignedTo.botId]?.name ?? reassignedTo.botName ?? '')
      : ''
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state kpa-ticket__moved"
        data-tone="muted"
      >
        {reassignedTo?.kind === 'self'
          ? t('personalAgent.ticket.status.reassignedSelf')
          : t('personalAgent.ticket.status.reassignedTo', { name: destName })}
      </span>
    )
  }
  if (tone === 'running') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="run"
      >
        <TurnDots phase="working" className="text-(--thread-fox)" />
        <span>{t('personalAgent.ticket.status.running')}</span>
        {elapsed && <span className="kpa-ticket__time">· {elapsed}</span>}
      </span>
    )
  }
  if (tone === 'queued') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="muted"
      >
        {t('personalAgent.ticket.status.queued')}
      </span>
    )
  }
  if (tone === 'waiting_host') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="wait"
      >
        <Glyph icon={Clock01Icon} size={13} />
        {t('personalAgent.ticket.status.waitingHost')}
      </span>
    )
  }
  if (tone === 'needs_you') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="needs"
      >
        <span className="kpa-ticket__dot" aria-hidden />
        {t('personalAgent.ticket.status.needsYou')}
      </span>
    )
  }
  if (tone === 'done') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="done"
      >
        <Glyph icon={Tick02Icon} size={13} />
        {t('personalAgent.ticket.status.done')}
      </span>
    )
  }
  if (tone === 'failed') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="fail"
      >
        <Glyph icon={AlertCircleIcon} size={13} />
        {t('personalAgent.ticket.status.failed')}
      </span>
    )
  }
  if (tone === 'expired') {
    return (
      <span
        key={tone}
        data-swapped={swappedAttr}
        className="ks-botst kpa-ticket__state"
        data-tone="muted"
      >
        <Glyph icon={Clock01Icon} size={13} />
        {t('personalAgent.ticket.status.expired')}
      </span>
    )
  }
  return (
    <span
      key={tone}
      data-swapped={swappedAttr}
      className="ks-botst kpa-ticket__state"
      data-tone="muted"
    >
      {tone === 'cancelled'
        ? t('personalAgent.ticket.status.cancelled')
        : t('personalAgent.ticket.status.stopped')}
    </span>
  )
}

function requestTone(
  status: BotRequestStatus,
  request: BotRequest | undefined,
  reassignedTo: BotReassignRef | undefined,
): TicketTone {
  if (reassignedTo) return 'reassigned'
  if (status === 'running' || status === 'received') return 'running'
  if (status === 'queued') return 'queued'
  if (status === 'waiting_host') return 'waiting_host'
  if (status === 'waiting_user' || status === 'approval_timeout') return 'needs_you'
  if (status === 'delivered') {
    const outcome = botDeliveryOutcome(request?.delivery)
    if (outcome?.kind === 'choose') return 'needs_you'
    return 'done'
  }
  if (status === 'failed') return 'failed'
  if (status === 'expired') return 'expired'
  if (status === 'cancelled' && request && request.startedAt === null) return 'cancelled'
  return 'stopped'
}

/** Routing receipt card for a Personal Agent self-work job (`bot_receipt` entry). */
export function PersonalWorkTicket({
  botId,
  sessionId,
  job: stored,
}: {
  botId: string
  sessionId?: string
  job: BotReceiptJob
}) {
  const { t } = useTranslation(['yuyu', 'bots'])
  const { job, request } = useLiveJob(stored)
  const now = useNow()
  const byId = useBotsStore((s) => s.byId)
  const bot = byId[botId]
  const botHome = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const targets = useBotsStore((s) => s.targets)
  const targetsHome = useBotsStore((s) => s.targetsHome)
  const cancelRequest = useBotsStore((s) => s.cancelRequest)
  const retryPending = useBotsStore((s) => s.retryPending)
  const moveRequest = useBotsStore((s) => s.moveRequest)
  const targetHostName = useResolvedHostLabel(job.targetHostId, job.targetHostName, botHome)

  const [detailsOpen, setDetailsOpen] = useState(false)
  const [reassignOpen, setReassignOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const reassignedTo = request?.reassignedTo ?? readReassignedTo(stored)
  const reassignedFrom = request?.reassignedFrom ?? readReassignedFrom(stored)
  const tone = requestTone(job.status, request, reassignedTo)
  const elapsed =
    tone === 'running' && request?.startedAt
      ? runningFor(Math.max(60_000, now - request.startedAt))
      : null
  const botName = bot?.name ?? ''
  const place = job.workspace
    ? t('yuyu:personalAgent.ticket.details.workspace', { name: botName })
    : job.projectName
  const metaLine = job.workspace ? place : [place, targetHostName].filter(Boolean).join(' · ')
  const canReassign =
    !reassignedTo && !request?.supersededBy && tone !== 'reassigned' && tone !== 'cancelled'
  // Keep a single Reassign trigger when the failed/expired footer already provides one.
  const showHeaderReassign = canReassign && !(request && (tone === 'expired' || tone === 'failed'))
  const canCancel = tone === 'running' || tone === 'queued' || tone === 'waiting_host'
  const isOriginalActive =
    tone === 'running' || tone === 'queued' || tone === 'waiting_host' || tone === 'needs_you'

  // Determine whether the Bot's Home Host also has this project for the "Run on this computer" action.
  const canMoveLocal = useMemo(
    () =>
      canMovePersonalRequestLocal({
        request,
        workspace: job.workspace,
        targets,
        targetsHome,
        botHome,
      }),
    [request, job.workspace, targets, targetsHome, botHome],
  )

  const deliverables = useMemo(
    () =>
      tone === 'reassigned'
        ? []
        : resolveLiveDeliverables({
            liveRecord: request,
            liveRecordAuthoritative: true,
            fallback: stored,
          }),
    [tone, request, stored],
  )

  const routingReason =
    readRoutingReason(request) ??
    readRoutingReason(stored) ??
    (reassignedFrom
      ? t('yuyu:personalAgent.ticket.details.whyReassigned')
      : t('yuyu:personalAgent.ticket.details.whySelf'))

  const levelLabel = (level: BotGrantLevel | undefined): string =>
    level ? t(`bots:grants.levels.${level}`) : ''

  const accessSummary = job.workspace
    ? t('yuyu:personalAgent.ticket.details.accessWorkspace')
    : job.level
      ? t('yuyu:personalAgent.ticket.details.accessProject', {
          project: job.projectName,
          level: levelLabel(job.level),
        })
      : job.projectName

  const runAction = (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    void fn()
      .catch((err: unknown) => toast(errorMessage(err), undefined, { tone: 'warning' }))
      .finally(() => setBusy(false))
  }

  const reassignContext: PersonalReassignContext = {
    originBotId: botId,
    requestId: job.requestId,
    title: job.title,
    currentTargetBotId: botId,
    currentTargetKind: 'self',
    currentHostId: job.workspace ? null : job.targetHostId,
    currentProjectPath: job.workspace ? null : normalizeReassignProjectPath(job.projectPath),
    isOriginalActive,
  }

  const waitHours = request ? expiryHoursLeft(request, now) : null
  const failText = request?.error ? botErrorOneLine(request.error) : null
  const destName = reassignedTo
    ? (byId[reassignedTo.botId]?.name ?? reassignedTo.botName ?? '')
    : ''
  const srState = ticketStateLabel(tone, reassignedTo, destName, t)
  const leadAriaLabel = [
    `${t('yuyu:personalAgent.ticket.selfPrefix')}${t('yuyu:personalAgent.ticket.sep')}${job.title}`,
    metaLine,
    srState,
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <>
      <div
        className="ks-botcard kpa-ticket"
        data-personal-ticket="self"
        data-state={tone}
        data-attn={tone === 'needs_you' ? '' : undefined}
      >
        <div className="kpa-ticket__row">
          <button
            type="button"
            className="kpa-ticket__lead"
            aria-label={leadAriaLabel}
            onClick={() => openBotTask(botId, 'request', job.requestId)}
          >
            <BotAvatar
              avatar={bot?.avatar ?? fallbackAvatar(botName)}
              name={botName}
              botId={botId}
              size={26}
            />
            <span className="kpa-ticket__main">
              <span className="kpa-ticket__title" title={job.title}>
                <b>{t('yuyu:personalAgent.ticket.selfPrefix')}</b>
                {t('yuyu:personalAgent.ticket.sep')}
                {job.title}
              </span>
              {metaLine && <span className="kpa-ticket__meta">{metaLine}</span>}
            </span>
          </button>

          <span className="kpa-ticket__end">
            <TicketStateBadge tone={tone} elapsed={elapsed} reassignedTo={reassignedTo} />
            <span className="kpa-ticket__acts">
              {showHeaderReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-personal-reassign=""
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.reassign')}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-personal-ticket-more=""
                      aria-label={t('yuyu:personalAgent.ticket.moreNamed', { title: job.title })}
                    />
                  }
                >
                  <Glyph icon={MoreHorizontalIcon} size={14} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setDetailsOpen((open) => !open)}>
                    <Glyph icon={InformationCircleIcon} size={14} />
                    {detailsOpen
                      ? t('yuyu:personalAgent.ticket.hideDetails')
                      : t('yuyu:personalAgent.ticket.showDetails')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openBotTask(botId, 'request', job.requestId)}>
                    {t('yuyu:personalAgent.ticket.openTask')}
                  </DropdownMenuItem>
                  {canCancel && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={busy}
                        onClick={() => runAction(() => cancelRequest(job.requestId))}
                      >
                        {t('yuyu:personalAgent.ticket.cancelJob')}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </span>
        </div>

        {detailsOpen && (
          <dl className="kpa-facts" data-personal-ticket-details="">
            <dt>{t('yuyu:personalAgent.ticket.details.target')}</dt>
            <dd>{t('yuyu:personalAgent.ticket.details.selfTarget', { name: botName })}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.where')}</dt>
            <dd>{metaLine || targetHostName}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.why')}</dt>
            <dd>{routingReason}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.access')}</dt>
            <dd>{accessSummary}</dd>
          </dl>
        )}

        {tone === 'waiting_host' && request && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text">
              {t('yuyu:personalAgent.ticket.waitingHostNote', { host: targetHostName })}
              {waitHours !== null &&
                ` · ${t('yuyu:personalAgent.ticket.waitingHostExpiry', { hours: waitHours })}`}
              {!canMoveLocal &&
                job.projectName &&
                ` · ${t('yuyu:personalAgent.ticket.switchComputerUnavailable', {
                  project: job.projectName,
                })}`}
            </span>
            <span className="kpa-ticket__foot-acts">
              <Button
                type="button"
                variant="outline"
                size="dialog"
                disabled={busy || !canMoveLocal}
                onClick={() => runAction(() => moveRequest(job.requestId, null))}
              >
                <Glyph icon={ComputerIcon} size={13} />
                {t('yuyu:personalAgent.ticket.switchComputer')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="dialog"
                disabled={busy}
                onClick={() => runAction(() => cancelRequest(job.requestId))}
              >
                {t('yuyu:personalAgent.ticket.cancelJob')}
              </Button>
            </span>
          </div>
        )}

        {tone === 'failed' && request && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text" data-tone="danger">
              {failText || t('yuyu:personalAgent.ticket.status.failed')}
            </span>
            <span className="kpa-ticket__foot-acts">
              <Button
                type="button"
                variant="outline"
                size="dialog"
                disabled={busy}
                onClick={() => runAction(() => retryPending(job.requestId))}
              >
                {t('yuyu:personalAgent.ticket.retryJob')}
              </Button>
              {canReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="dialog"
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.giveToOther')}
                </Button>
              )}
            </span>
          </div>
        )}

        {tone === 'expired' && request && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text">
              {t('yuyu:personalAgent.ticket.expiredNote', { host: targetHostName })}
            </span>
            <span className="kpa-ticket__foot-acts">
              <Button
                type="button"
                variant="outline"
                size="dialog"
                disabled={busy}
                onClick={() => runAction(() => retryPending(job.requestId))}
              >
                {t('yuyu:personalAgent.ticket.retryJob')}
              </Button>
              {canReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="dialog"
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.reassign')}
                </Button>
              )}
            </span>
          </div>
        )}

        {deliverables.length > 0 && (
          <PersonalDeliverablesList
            botId={botId}
            ownerBotId={botId}
            sessionId={sessionId}
            items={deliverables}
            variant="standalone"
          />
        )}
      </div>

      {reassignOpen && (
        <Suspense fallback={null}>
          <PersonalReassignDialog
            context={reassignContext}
            open={reassignOpen}
            onOpenChange={setReassignOpen}
          />
        </Suspense>
      )}
    </>
  )
}

/** Routing receipt card for a Personal Agent handoff to a specialist Bot (`bot_handoff` entry). */
export function PersonalHandoffTicket({
  originBotId,
  sessionId,
  entry,
  className,
}: {
  originBotId: string
  sessionId: string
  entry: BotHandoffEntry & { title: string }
  className?: string
}) {
  const { t } = useTranslation(['yuyu', 'bots'])
  const now = useNow()
  const byId = useBotsStore((s) => s.byId)
  const requestsById = useBotsStore((s) => s.requestsById)
  const targets = useBotsStore((s) => s.targets)
  const targetsHome = useBotsStore((s) => s.targetsHome)
  const cancelRequest = useBotsStore((s) => s.cancelRequest)
  const retryPending = useBotsStore((s) => s.retryPending)
  const moveRequest = useBotsStore((s) => s.moveRequest)
  const originBot = byId[originBotId]
  const targetBot = byId[entry.botId]
  const home = useBotsStore((s) => s.homes[originBotId] ?? null) ?? botHost(originBotId)
  const explicitHandoffId = readHandoffId(entry)

  // Resolve the live BotHandoffView via 1-to-1 tail-aligned pairing against the thread's handoff
  // entries so reassign + undo or recurring same-title runs never cross-bind to another ticket.
  const threadReplicaState = useThreadsStore((s) => s.replicas[sessionId]?.state)
  const handoffEntriesInOrder = useMemo(() => {
    if (!threadReplicaState) return [entry]
    const list: BotHandoffEntry[] = []
    for (const id of threadReplicaState.order) {
      const item = threadReplicaState.byId[id]
      if (item?.kind === 'bot_handoff') list.push(item)
    }
    if (!list.some((item) => item.id === entry.id)) list.push(entry)
    return list
  }, [threadReplicaState, entry])

  const liveHandoff: BotHandoffView | undefined = useMemo(
    () =>
      pairHandoffEntriesWithLedger(
        handoffEntriesInOrder,
        originBot?.handoffs,
        sessionId,
      ).entryToHandoff.get(entry.id),
    [handoffEntriesInOrder, originBot?.handoffs, sessionId, entry.id],
  )

  const effective = useMemo(
    () =>
      resolveHandoffEffectiveState({
        handoff: liveHandoff,
        entry,
        requestsById,
      }),
    [liveHandoff, entry, requestsById],
  )
  const linkedRequest = effective.linkedRequest
  const primaryDispatch = effective.primaryDispatch

  const entryMeta = readHandoffTargetMeta(entry)
  const defaultTarget = targetBot?.routing?.defaultTarget ?? null
  const displayTarget = useMemo(
    () =>
      resolveHandoffDisplayTarget({
        entryMeta,
        primaryDispatch,
        linkedRequest,
        defaultTarget,
      }),
    [entryMeta, primaryDispatch, linkedRequest, defaultTarget],
  )
  const targetHostName = useResolvedHostLabel(
    displayTarget.targetHostId,
    displayTarget.targetHostFallbackName,
    home,
  )

  const [detailsOpen, setDetailsOpen] = useState(false)
  const [reassignOpen, setReassignOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const targetName = targetBot?.name ?? entry.botName
  const reassignedTo = liveHandoff?.reassignedTo ?? readReassignedTo(entry)
  const reassignedFrom = liveHandoff?.reassignedFrom ?? readReassignedFrom(entry)
  const tone: TicketTone = effective.tone

  const startedAt = linkedRequest?.startedAt ?? liveHandoff?.createdAt ?? null
  const elapsed =
    tone === 'running' && startedAt ? runningFor(Math.max(60_000, now - startedAt)) : null
  const place = displayTarget.isWorkspace
    ? t('yuyu:personalAgent.ticket.details.workspace', { name: targetName })
    : displayTarget.projectName
  const metaLine = displayTarget.isWorkspace
    ? place
    : [place, targetHostName].filter(Boolean).join(' · ')
  const handoffId = liveHandoff?.id ?? explicitHandoffId ?? undefined
  const canReassign = Boolean(handoffId && !reassignedTo && tone !== 'reassigned')

  // Check whether the thread already shows a separate HandoffResultCard paired specifically to
  // THIS ticket entry so deliverables and failure footers are never rendered twice.
  const hasResultCard = useMemo(() => {
    if (!threadReplicaState) return false
    for (const id of threadReplicaState.order) {
      const item = threadReplicaState.byId[id]
      if (item?.kind !== 'user' || !item.from?.handoff) continue
      const h = item.from.handoff
      if (handoffId) {
        if (h.id === handoffId) return true
        continue
      }
      const matched = matchHandoffResultToEntry({
        entries: handoffEntriesInOrder,
        orderIds: threadReplicaState.order,
        resultEntryId: id,
        handoff: h,
        ledger: originBot?.handoffs,
        sessionId,
      })
      if (matched?.id === entry.id) return true
    }
    return false
  }, [
    threadReplicaState,
    handoffId,
    handoffEntriesInOrder,
    originBot?.handoffs,
    sessionId,
    entry.id,
  ])

  const canMoveLocal = useMemo(
    () =>
      canMovePersonalRequestLocal({
        request: linkedRequest,
        workspace: displayTarget.isWorkspace,
        targets,
        targetsHome,
        botHome: home,
      }),
    [linkedRequest, displayTarget.isWorkspace, targets, targetsHome, home],
  )

  const showFailedFooter =
    tone === 'failed' && !hasResultCard && Boolean(entry.summary || linkedRequest?.error)
  const showExpiredFooter = tone === 'expired' && !hasResultCard
  const showHeaderReassign = canReassign && !showFailedFooter && !showExpiredFooter

  const deliverables = useMemo(
    () =>
      tone === 'reassigned' || (tone === 'done' && hasResultCard)
        ? []
        : resolveLiveDeliverables({
            entry,
            liveRecord: liveHandoff,
          }),
    [tone, hasResultCard, entry, liveHandoff],
  )

  const routingReason =
    readRoutingReason(entry) ??
    readRoutingReason(liveHandoff) ??
    (reassignedFrom
      ? t('yuyu:personalAgent.ticket.details.whyReassigned')
      : !displayTarget.isWorkspace && displayTarget.projectName
        ? t('yuyu:personalAgent.ticket.details.whyDefaultProject', {
            project: displayTarget.projectName,
          })
        : t('yuyu:personalAgent.ticket.details.whyMatched'))

  const scopeLevelLabel = (level: BotRequest['scope']['level']): string => {
    const grantLevel: BotGrantLevel = level === 'edit' ? 'write' : level
    return t(`bots:grants.levels.${grantLevel}`)
  }

  const accessSummary =
    displayTarget.isWorkspace || !displayTarget.projectName
      ? t('yuyu:personalAgent.ticket.details.accessWorkspace')
      : linkedRequest?.scope.level
        ? t('yuyu:personalAgent.ticket.details.accessProject', {
            project: displayTarget.projectName,
            level: scopeLevelLabel(linkedRequest.scope.level),
          })
        : displayTarget.projectName

  const isOriginalActive =
    tone === 'running' || tone === 'queued' || tone === 'waiting_host' || tone === 'needs_you'

  const reassignContext: PersonalReassignContext | null = handoffId
    ? {
        originBotId,
        handoffId,
        title: entry.title,
        currentTargetBotId: entry.botId,
        currentTargetKind: 'bot',
        currentHostId: displayTarget.isWorkspace ? null : displayTarget.targetHostId,
        currentProjectPath: displayTarget.isWorkspace
          ? null
          : normalizeReassignProjectPath(displayTarget.projectPath),
        isOriginalActive,
      }
    : null

  const runAction = (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    void fn()
      .catch((err: unknown) => toast(errorMessage(err), undefined, { tone: 'warning' }))
      .finally(() => setBusy(false))
  }

  const waitHours = linkedRequest ? expiryHoursLeft(linkedRequest, now) : null
  const failText =
    (linkedRequest?.error ? botErrorOneLine(linkedRequest.error) : null) ?? entry.summary ?? null
  const destName = reassignedTo
    ? (byId[reassignedTo.botId]?.name ?? reassignedTo.botName ?? '')
    : ''
  const srState = ticketStateLabel(tone, reassignedTo, destName, t)
  const leadAriaLabel = [
    `${t('yuyu:personalAgent.ticket.handoffPrefix')} ${targetName}${t('yuyu:personalAgent.ticket.sep')}${entry.title}`,
    metaLine,
    srState,
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <>
      <div
        data-entry-id={entry.id}
        data-bot-handoff=""
        data-personal-ticket="handoff"
        data-state={tone}
        data-attn={tone === 'needs_you' ? '' : undefined}
        className={cn('ks-botcard kpa-ticket', className)}
      >
        <div className="kpa-ticket__row">
          <button
            type="button"
            className="kpa-ticket__lead"
            aria-label={leadAriaLabel}
            onClick={() => openBot(entry.botId)}
          >
            <BotAvatar
              avatar={targetBot?.avatar ?? fallbackAvatar(targetName)}
              name={targetName}
              botId={entry.botId}
              size={26}
            />
            <span className="kpa-ticket__main">
              <span className="kpa-ticket__title" title={entry.prompt || entry.title}>
                {t('yuyu:personalAgent.ticket.handoffPrefix')} <b>{targetName}</b>
                {t('yuyu:personalAgent.ticket.sep')}
                {entry.title}
              </span>
              {metaLine && <span className="kpa-ticket__meta">{metaLine}</span>}
            </span>
          </button>

          <span className="kpa-ticket__end">
            <TicketStateBadge tone={tone} elapsed={elapsed} reassignedTo={reassignedTo} />
            <span className="kpa-ticket__acts">
              {showHeaderReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-personal-reassign=""
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.reassign')}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-personal-ticket-more=""
                      aria-label={t('yuyu:personalAgent.ticket.moreNamed', { title: entry.title })}
                    />
                  }
                >
                  <Glyph icon={MoreHorizontalIcon} size={14} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setDetailsOpen((open) => !open)}>
                    <Glyph icon={InformationCircleIcon} size={14} />
                    {detailsOpen
                      ? t('yuyu:personalAgent.ticket.hideDetails')
                      : t('yuyu:personalAgent.ticket.showDetails')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openBot(entry.botId)}>
                    {t('yuyu:personalAgent.ticket.openBot', { name: targetName })}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </span>
        </div>

        {detailsOpen && (
          <dl className="kpa-facts" data-personal-ticket-details="">
            <dt>{t('yuyu:personalAgent.ticket.details.target')}</dt>
            <dd>{targetName}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.where')}</dt>
            <dd>{metaLine || targetHostName}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.why')}</dt>
            <dd>{routingReason}</dd>
            <dt>{t('yuyu:personalAgent.ticket.details.access')}</dt>
            <dd>{accessSummary}</dd>
          </dl>
        )}

        {tone === 'waiting_host' && linkedRequest && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text">
              {t('yuyu:personalAgent.ticket.waitingHostNote', { host: targetHostName })}
              {waitHours !== null &&
                ` · ${t('yuyu:personalAgent.ticket.waitingHostExpiry', { hours: waitHours })}`}
              {!canMoveLocal &&
                displayTarget.projectName &&
                ` · ${t('yuyu:personalAgent.ticket.switchComputerUnavailable', {
                  project: displayTarget.projectName,
                })}`}
            </span>
            <span className="kpa-ticket__foot-acts">
              <Button
                type="button"
                variant="outline"
                size="dialog"
                disabled={busy || !canMoveLocal}
                onClick={() => runAction(() => moveRequest(linkedRequest.id, null))}
              >
                <Glyph icon={ComputerIcon} size={13} />
                {t('yuyu:personalAgent.ticket.switchComputer')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="dialog"
                disabled={busy}
                onClick={() => runAction(() => cancelRequest(linkedRequest.id))}
              >
                {t('yuyu:personalAgent.ticket.cancelJob')}
              </Button>
            </span>
          </div>
        )}

        {showExpiredFooter && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text">
              {targetHostName
                ? t('yuyu:personalAgent.ticket.expiredNote', { host: targetHostName })
                : t('yuyu:personalAgent.ticket.status.expired')}
            </span>
            <span className="kpa-ticket__foot-acts">
              {linkedRequest && (
                <Button
                  type="button"
                  variant="outline"
                  size="dialog"
                  disabled={busy}
                  onClick={() => runAction(() => retryPending(linkedRequest.id))}
                >
                  {t('yuyu:personalAgent.ticket.retryJob')}
                </Button>
              )}
              {canReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="dialog"
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.reassign')}
                </Button>
              )}
            </span>
          </div>
        )}

        {showFailedFooter && (
          <div className="kpa-ticket__foot">
            <span className="kpa-ticket__foot-text" data-tone="danger">
              {failText || t('yuyu:personalAgent.ticket.status.failed')}
            </span>
            <span className="kpa-ticket__foot-acts">
              {linkedRequest && (
                <Button
                  type="button"
                  variant="outline"
                  size="dialog"
                  disabled={busy}
                  onClick={() => runAction(() => retryPending(linkedRequest.id))}
                >
                  {t('yuyu:personalAgent.ticket.retryJob')}
                </Button>
              )}
              {canReassign && (
                <Button
                  type="button"
                  variant="ghost"
                  size="dialog"
                  onClick={() => setReassignOpen(true)}
                >
                  {t('yuyu:personalAgent.ticket.giveToOther')}
                </Button>
              )}
            </span>
          </div>
        )}

        {deliverables.length > 0 && (
          <PersonalDeliverablesList
            botId={originBotId}
            ownerBotId={entry.botId}
            sessionId={sessionId}
            items={deliverables}
            variant="standalone"
          />
        )}
      </div>

      {reassignOpen && reassignContext && (
        <Suspense fallback={null}>
          <PersonalReassignDialog
            context={reassignContext}
            open={reassignOpen}
            onOpenChange={setReassignOpen}
          />
        </Suspense>
      )}
    </>
  )
}
