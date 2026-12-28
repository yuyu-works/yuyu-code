// Receipts of the jobs the Personal Agent handed out (#408): one line says who has the job, what it
// is and where it stands, with Reassign and More at its end. Where it runs, why it went there and
// what it may see stay folded, and a footer comes only when the job needs a way on.

import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import {
  ArrowTurnDownIcon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  ComputerIcon,
  InformationCircleIcon,
  MoreHorizontalIcon,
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
  botQuotaReason,
  hostWaitEnds,
  isCutOffRequest,
} from '@renderer/features/bots/bot-tasks'
import {
  jobStateWord,
  useJobNote,
  useMovedTo,
  type JobTone,
} from '@renderer/features/bots/job-state'
import {
  canMovePersonalRequestLocal,
  expiredJobReason,
  formatPersonalActionError,
  lostPromptOf,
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
import { JobState } from '@renderer/features/bots/personal-job-state'
import {
  PersonalReassignMenu,
  PersonalReassignSub,
} from '@renderer/features/bots/personal-reassign-menu'
import {
  useReassign,
  type PersonalReassignContext,
  type Reassign,
} from '@renderer/features/bots/use-reassign'
import { dayTime } from '@renderer/features/routines/model'
import { Glyph } from '@renderer/features/shell/glyph'
import { botHost } from '@renderer/lib/host'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { revealMessage } from '@renderer/stores/reveal'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useThreadsStore } from '@renderer/stores/threads'
import { openBot } from '@renderer/stores/view'
import { PersonalDeliverablesList } from './personal-deliverables-card'
import { useLiveJob } from './use-live-job'
import './bot-cards.css'
import '@renderer/features/bots/personal-agent.css'

const OPEN: ReadonlySet<JobTone> = new Set(['running', 'queued', 'waiting_host', 'needs_you'])
const CANCELLABLE: ReadonlySet<JobTone> = new Set(['running', 'queued', 'waiting_host'])
const REPORTED: ReadonlySet<JobTone> = new Set(['done', 'failed', 'expired'])

function fallbackAvatar(name: string): BotAvatarSpec {
  return { kind: 'monogram', text: [...(name.trim() || 'B')][0]!, palette: 'slate' }
}

function requestTone(
  status: BotRequestStatus,
  request: BotRequest | undefined,
  reassignedTo: BotReassignRef | undefined,
): JobTone {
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

interface Act {
  busy: boolean
  disabled: boolean
  run: (action: () => Promise<unknown>) => void
}

/** Runs one action of a receipt at a time and says what the host refused. */
function useAct(sessionId?: string): Act {
  const kept = useKeptPage(sessionId ?? '')
  const [busy, setBusy] = useState(false)
  return {
    busy,
    disabled: busy || kept,
    run: (action) => {
      if (busy || (sessionId && pageIsKept(sessionId))) return
      setBusy(true)
      void action()
        .catch((error: unknown) =>
          toast(formatPersonalActionError(error), undefined, { tone: 'warning' }),
        )
        .finally(() => setBusy(false))
    },
  }
}

interface Job {
  title: string
  /** The Bot that does it; the assistant itself for its own work. */
  bot: { id: string; name: string; avatar: BotAvatarSpec | undefined }
  /** The request behind it, once the host has sent it. */
  request: BotRequest | undefined
  tone: JobTone
  startedAt: number | null
  reassignedTo: BotReassignRef | undefined
  /** The project it runs in; empty in the Bot's own workspace. */
  project: string
  hostName: string
  /** Whether it runs on another computer than the assistant's. */
  elsewhere: boolean
  why: string
  level: BotGrantLevel | undefined
}

function Receipt({
  job,
  own = false,
  hint = job.title,
  open,
  openLabel,
  resultAt,
  context,
  reassign,
  act,
  footed,
  children,
  className,
  ...props
}: {
  job: Job
  /** Whether the assistant does it itself. */
  own?: boolean
  hint?: string
  open: () => void
  openLabel: string
  /** The card that brought the result back. */
  resultAt: { sessionId: string; entryId: string } | null
  /** Null when the job can no longer be reassigned. */
  context: PersonalReassignContext | null
  reassign: Reassign
  act: Act
  /** Whether the footer already offers to give the job to another. */
  footed: boolean
  children?: ReactNode
} & Omit<ComponentProps<'div'>, 'children' | 'title'>) {
  const { t } = useTranslation(['yuyu', 'bots'])
  const cancelRequest = useBotsStore((s) => s.cancelRequest)
  const [detailed, setDetailed] = useState(false)
  const { title, bot, tone, project, request, reassignedTo } = job
  const note = useJobNote(tone, request, job.startedAt)
  const movedTo = useMovedTo(reassignedTo)
  const place = project
    ? [project, job.hostName].filter(Boolean).join(' · ')
    : t('yuyu:personalAgent.ticket.details.workspace', { name: bot.name })
  const placed = job.elsewhere || tone === 'waiting_host' || tone === 'expired'
  const lead = own
    ? t('yuyu:personalAgent.ticket.selfPrefix')
    : `${t('yuyu:personalAgent.ticket.handoffPrefix')} ${bot.name}`
  const sep = t('yuyu:personalAgent.ticket.sep')
  const active = OPEN.has(tone)
  const cutOff = request !== undefined && isCutOffRequest(request)
  const words = cutOff ? t('yuyu:personalAgent.ticket.cutOff') : undefined

  return (
    <div
      {...props}
      className={cn('ks-botcard kpa-ticket', className)}
      data-state={tone}
      data-attn={tone === 'needs_you' ? '' : undefined}
    >
      <div className="kpa-ticket__row">
        <button
          type="button"
          className="kpa-ticket__lead"
          aria-label={[
            `${lead}${sep}${title}`,
            place,
            words ?? jobStateWord(tone, reassignedTo, movedTo, t),
          ].join(', ')}
          onClick={open}
        >
          <BotAvatar
            avatar={bot.avatar ?? fallbackAvatar(bot.name)}
            name={bot.name}
            botId={bot.id}
            size={26}
          />
          <span className="kpa-ticket__main">
            <span className="kpa-ticket__title" title={hint}>
              {own ? (
                <b>{lead}</b>
              ) : (
                <>
                  {t('yuyu:personalAgent.ticket.handoffPrefix')} <b>{bot.name}</b>
                </>
              )}
              {sep}
              {title}
            </span>
            {placed && !detailed && <span className="kpa-ticket__meta">{place}</span>}
          </span>
        </button>

        <span className="kpa-ticket__end">
          {resultAt && REPORTED.has(tone) ? (
            <button
              type="button"
              className="kpa-ticket__jump"
              aria-label={t('yuyu:personalAgent.ticket.toResult', { title })}
              onClick={() => revealMessage({ ...resultAt, pos: null })}
            >
              <JobState tone={tone} />
              <Glyph icon={ArrowTurnDownIcon} size={12} />
            </button>
          ) : (
            <JobState tone={tone} words={words} note={note} reassignedTo={reassignedTo} />
          )}
          <span className="kpa-ticket__acts">
            {context && active && (
              <PersonalReassignMenu
                context={context}
                reassign={reassign}
                label={t('yuyu:personalAgent.ticket.reassign')}
              />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-personal-ticket-more=""
                    aria-label={t('yuyu:personalAgent.ticket.moreNamed', { title })}
                  />
                }
              >
                <Glyph icon={MoreHorizontalIcon} size={14} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setDetailed((shown) => !shown)}>
                  <Glyph icon={InformationCircleIcon} size={14} />
                  {detailed
                    ? t('yuyu:personalAgent.ticket.hideDetails')
                    : t('yuyu:personalAgent.ticket.showDetails')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={open}>
                  <Glyph icon={ArrowUpRight01Icon} size={14} />
                  {openLabel}
                </DropdownMenuItem>
                {context && !active && !footed && (
                  <PersonalReassignSub context={context} reassign={reassign} />
                )}
                {request && CANCELLABLE.has(tone) && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={act.disabled}
                      onClick={() => act.run(() => cancelRequest(request.id))}
                    >
                      <Glyph icon={Cancel01Icon} size={14} />
                      {t('yuyu:personalAgent.ticket.cancelJob')}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </span>
      </div>

      {detailed && (
        <dl className="kpa-facts" data-personal-ticket-details="">
          <dt>{t('yuyu:personalAgent.ticket.details.where')}</dt>
          <dd>{place}</dd>
          <dt>{t('yuyu:personalAgent.ticket.details.why')}</dt>
          <dd>{job.why}</dd>
          <dt>{t('yuyu:personalAgent.ticket.details.access')}</dt>
          <dd>
            {project && job.level
              ? t('yuyu:personalAgent.ticket.details.accessProject', {
                  project,
                  level: t(`bots:grants.levels.${job.level}`),
                })
              : t('yuyu:personalAgent.ticket.details.accessWorkspace')}
          </dd>
        </dl>
      )}
      {cutOff && <CutOffFoot request={request} act={act} />}
      {children}
    </div>
  )
}

function Foot({ text, danger, children }: { text: string; danger?: boolean; children: ReactNode }) {
  return (
    <div className="kpa-ticket__foot">
      <span className="kpa-ticket__foot-text" data-tone={danger ? 'danger' : undefined}>
        {text}
      </span>
      <span className="kpa-ticket__foot-acts">{children}</span>
    </div>
  )
}

/** Work a restart cut off while it waited for the user, which goes on when they say so. */
function CutOffFoot({ request, act }: { request: BotRequest; act: Act }) {
  const { t } = useTranslation(['yuyu', 'bots'])
  const retryPending = useBotsStore((s) => s.retryPending)
  const cancelRequest = useBotsStore((s) => s.cancelRequest)
  return (
    <Foot text={t('yuyu:personalAgent.ticket.cutOffNote')}>
      <Button
        type="button"
        variant="outline"
        size="dialog"
        disabled={act.disabled}
        onClick={() => act.run(() => retryPending(request.id))}
      >
        {t('bots:tasks.resumeShort')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="dialog"
        disabled={act.disabled}
        onClick={() => act.run(() => cancelRequest(request.id))}
      >
        {t('yuyu:personalAgent.ticket.cancelJob')}
      </Button>
    </Foot>
  )
}

/** Until when a job waits for its computer, and the ways not to wait. */
function WaitingFoot({ job, request, act }: { job: Job; request: BotRequest; act: Act }) {
  const { t } = useTranslation('yuyu')
  const now = useNow()
  const home = useBotsStore((s) => s.homes[request.botId] ?? null) ?? botHost(request.botId)
  const targets = useBotsStore((s) => s.targets)
  const targetsHome = useBotsStore((s) => s.targetsHome)
  const cancelRequest = useBotsStore((s) => s.cancelRequest)
  const moveRequest = useBotsStore((s) => s.moveRequest)
  const { project, hostName: host } = job
  const canMove = canMovePersonalRequestLocal({
    request,
    workspace: !project,
    targets,
    targetsHome,
    botHome: home,
  })
  const ends = hostWaitEnds(request)
  const waits =
    ends === null
      ? t('personalAgent.ticket.waitingHostNote', { host })
      : t('personalAgent.ticket.waitingHostUntil', { host, when: dayTime(ends, now) })
  return (
    <Foot
      text={
        canMove || !project
          ? waits
          : `${waits} · ${t('personalAgent.ticket.switchComputerUnavailable', { project })}`
      }
    >
      <Button
        type="button"
        variant="outline"
        size="dialog"
        disabled={act.disabled || !canMove}
        onClick={() => act.run(() => moveRequest(request.id, null))}
      >
        <Glyph icon={ComputerIcon} size={13} />
        {t('personalAgent.ticket.switchComputer')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="dialog"
        disabled={act.disabled}
        onClick={() => act.run(() => cancelRequest(request.id))}
      >
        {t('personalAgent.ticket.cancelJob')}
      </Button>
    </Foot>
  )
}

/** Receipt of a job the assistant does in a session of its own (`bot_receipt` entry). */
export function PersonalWorkTicket({
  botId,
  sessionId,
  job: stored,
}: {
  botId: string
  sessionId?: string
  job: BotReceiptJob
}) {
  const { t } = useTranslation('yuyu')
  const { job: live, request } = useLiveJob(botId, stored)
  const bot = useBotsStore((s) => s.byId[botId])
  const home = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const retryPending = useBotsStore((s) => s.retryPending)
  const hostName = useResolvedHostLabel(live.targetHostId, live.targetHostName, home)
  const act = useAct(sessionId)

  const reassignedTo = request?.reassignedTo ?? readReassignedTo(stored)
  const reassignedFrom = request?.reassignedFrom ?? readReassignedFrom(stored)
  const tone = requestTone(live.status, request, reassignedTo)
  const job: Job = {
    title: live.title,
    bot: { id: botId, name: bot?.name ?? '', avatar: bot?.avatar },
    request,
    tone,
    startedAt: request?.startedAt ?? null,
    reassignedTo,
    project: live.workspace ? '' : live.projectName,
    hostName,
    elsewhere: !live.workspace && live.targetHostId !== null,
    why:
      readRoutingReason(request) ??
      readRoutingReason(stored) ??
      (reassignedFrom
        ? t('personalAgent.ticket.details.whyReassigned')
        : t('personalAgent.ticket.details.whySelf')),
    level: live.level,
  }
  const context: PersonalReassignContext | null =
    reassignedTo || request?.supersededBy || tone === 'cancelled'
      ? null
      : {
          originBotId: botId,
          requestId: live.requestId,
          title: live.title,
          currentTargetBotId: botId,
          currentTargetKind: 'self',
          currentHostId: live.workspace ? null : live.targetHostId,
          currentProjectPath: live.workspace
            ? null
            : normalizeReassignProjectPath(live.projectPath),
          isOriginalActive: OPEN.has(tone),
        }
  const reassign = useReassign(context, sessionId)
  const stuck = request && (tone === 'failed' || tone === 'expired') ? tone : null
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

  return (
    <Receipt
      own
      job={job}
      open={() => openBotTask(botId, 'request', live.requestId)}
      openLabel={t('personalAgent.ticket.openTask')}
      resultAt={null}
      context={context}
      reassign={reassign}
      act={act}
      footed={stuck !== null}
      data-personal-ticket="self"
      data-personal-request-id={live.requestId}
    >
      {tone === 'waiting_host' && request && <WaitingFoot job={job} request={request} act={act} />}
      {stuck && request && (
        <Foot
          danger={stuck === 'failed'}
          text={
            (stuck === 'failed' ? botErrorOneLine(request) : expiredJobReason(request, hostName)) ||
            t(`personalAgent.ticket.status.${stuck}`)
          }
        >
          <Button
            type="button"
            variant="outline"
            size="dialog"
            disabled={act.disabled}
            onClick={() => act.run(() => retryPending(live.requestId))}
          >
            {t('personalAgent.ticket.retryJob')}
          </Button>
          {context && (
            <PersonalReassignMenu
              context={context}
              reassign={reassign}
              label={t('personalAgent.ticket.giveToOther')}
              size="dialog"
            />
          )}
        </Foot>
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
    </Receipt>
  )
}

/** Receipt of a job handed to another Bot (`bot_handoff` entry). */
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
  const { t } = useTranslation('yuyu')
  const requestsById = useBotsStore((s) => s.requestsById)
  const originBot = useBotsStore((s) => s.byId[originBotId])
  const targetBot = useBotsStore((s) => s.byId[entry.botId])
  const home = useBotsStore((s) => s.homes[originBotId] ?? null) ?? botHost(originBotId)
  const act = useAct(sessionId)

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
  const { tone, linkedRequest, primaryDispatch } = useMemo(
    () => resolveHandoffEffectiveState({ handoff: liveHandoff, entry, requestsById }),
    [liveHandoff, entry, requestsById],
  )

  const target = resolveHandoffDisplayTarget({
    entryMeta: readHandoffTargetMeta(entry),
    primaryDispatch,
    linkedRequest,
    defaultTarget: targetBot?.routing?.defaultTarget ?? null,
  })
  const hostName = useResolvedHostLabel(target.targetHostId, target.targetHostFallbackName, home)
  const handoffId = liveHandoff?.id ?? readHandoffId(entry) ?? undefined

  // The card that brought this very job back, if the thread shows one: it then holds the files and
  // the reason of a failure, and the receipt leads to it.
  const resultId = useMemo(() => {
    if (!threadReplicaState) return null
    for (const id of threadReplicaState.order) {
      const item = threadReplicaState.byId[id]
      if (item?.kind !== 'user' || !item.from?.handoff) continue
      const h = item.from.handoff
      if (handoffId) {
        if (h.id === handoffId) return id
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
      if (matched?.id === entry.id) return id
    }
    return null
  }, [
    threadReplicaState,
    handoffId,
    handoffEntriesInOrder,
    originBot?.handoffs,
    sessionId,
    entry.id,
  ])

  const reassignedTo = liveHandoff?.reassignedTo ?? readReassignedTo(entry)
  const reassignedFrom = liveHandoff?.reassignedFrom ?? readReassignedFrom(entry)
  const project = target.isWorkspace ? '' : target.projectName
  const scope = linkedRequest?.scope.level
  const job: Job = {
    title: entry.title,
    bot: { id: entry.botId, name: targetBot?.name ?? entry.botName, avatar: targetBot?.avatar },
    request: linkedRequest,
    tone,
    startedAt: linkedRequest?.startedAt ?? liveHandoff?.createdAt ?? null,
    reassignedTo,
    project,
    hostName,
    elsewhere: project !== '' && target.targetHostId !== null,
    why:
      readRoutingReason(entry) ??
      readRoutingReason(liveHandoff) ??
      (reassignedFrom
        ? t('personalAgent.ticket.details.whyReassigned')
        : project
          ? t('personalAgent.ticket.details.whyDefaultProject', { project })
          : t('personalAgent.ticket.details.whyMatched')),
    level: scope === 'edit' ? 'write' : scope,
  }
  const context: PersonalReassignContext | null =
    !handoffId || reassignedTo || tone === 'reassigned' || tone === 'cancelled'
      ? null
      : {
          originBotId,
          handoffId,
          title: entry.title,
          prompt: lostPromptOf(liveHandoff, entry.prompt),
          currentTargetBotId: entry.botId,
          currentTargetKind: 'bot',
          currentHostId: target.isWorkspace ? null : target.targetHostId,
          currentProjectPath: target.isWorkspace
            ? null
            : normalizeReassignProjectPath(target.projectPath),
          isOriginalActive: OPEN.has(tone),
        }
  const reassign = useReassign(context, sessionId)

  const failure =
    tone === 'failed'
      ? ((linkedRequest ? botErrorOneLine(linkedRequest) : null) ??
        botQuotaReason(entry.summary) ??
        entry.summary)
      : tone === 'expired'
        ? (expiredJobReason(linkedRequest, hostName) ?? t('personalAgent.ticket.status.expired'))
        : null
  const stuck = resultId === null && failure ? failure : null
  const deliverables = useMemo(
    () =>
      tone === 'reassigned' || (tone === 'done' && resultId !== null)
        ? []
        : resolveLiveDeliverables({ entry, liveRecord: liveHandoff }),
    [tone, resultId, entry, liveHandoff],
  )

  return (
    <Receipt
      job={job}
      hint={entry.prompt || entry.title}
      open={() => openBot(entry.botId)}
      openLabel={t('personalAgent.ticket.openBot', { name: job.bot.name })}
      resultAt={resultId === null ? null : { sessionId, entryId: resultId }}
      context={context}
      reassign={reassign}
      act={act}
      footed={stuck !== null}
      className={className}
      data-entry-id={entry.id}
      data-bot-handoff=""
      data-personal-ticket="handoff"
      data-personal-handoff-id={handoffId}
    >
      {tone === 'waiting_host' && linkedRequest && (
        <WaitingFoot job={job} request={linkedRequest} act={act} />
      )}
      {stuck && (
        <Foot danger={tone === 'failed'} text={stuck}>
          {context && (
            <PersonalReassignMenu
              context={context}
              reassign={reassign}
              label={t('personalAgent.ticket.giveToOther')}
              variant="outline"
              size="dialog"
            />
          )}
        </Foot>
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
    </Receipt>
  )
}
