// What a round of a step came to, as a card, and the document it handed in.

import type { ReactNode } from 'react'
import { ArrowTurnBackwardIcon, File01Icon, Tick02Icon, UserIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { displayWorkflowToolName } from '@shared/yuyu/tool-labels'
import { isBackArrow, type RoundView, type TaskView } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Badge } from '@renderer/components/ui/badge'
import { useModelLine } from '@renderer/features/agents/model-line'
import { Markdown } from '@renderer/features/session/markdown'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { runningFor } from '@renderer/lib/format'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { useSessionsStore } from '@renderer/stores/sessions'
import { artifactShown, openArtifactTab, taskPanel, useViewStore } from '@renderer/stores/view'
import {
  openStepSession,
  outcomeTitle,
  pickedByText,
  pickLine,
  pickReason,
  stepTitle,
  useModelText,
} from './model'

/**
 * What you sent this round back with, when you did in its review. A send back by an agent is that
 * agent's own outcome, which its round shows.
 */
function reviewedBack(view: TaskView, round: RoundView) {
  const sent = view.rounds.find(
    (r) => r.sentBack?.by === 'person' && r.sentBack.roundId === round.id,
  )?.sentBack
  return sent ?? null
}

/** A round of a step as a card: its head opens the round's session. */
export function RoundCard({ view, round }: { view: TaskView; round: RoundView }) {
  const { t, i18n } = useTranslation('tasks')
  const now = useNow()
  const hostId = round.hostId ?? hostOfPath(view.projectPath)
  const models = useModelText(hostId, round.by)
  const line = useModelLine()
  const name = stepTitle(view.workflow, round.stepId)
  const several = view.rounds.filter((r) => r.stepId === round.stepId).length > 1
  const title = several ? t('timeline.round', { step: name, n: round.n }) : name
  const back = reviewedBack(view, round)
  const step = view.workflow.steps.find((x) => x.id === round.stepId)
  const outcome = step?.outcomes.find((o) => o.name === round.outcome)
  const backward = !!outcome && isBackArrow(view.workflow, round.stepId, outcome)
  const session = useSessionsStore((s) => (round.sessionId ? s.byId[round.sessionId] : undefined))
  const canOpen = Boolean(session || (round.sessionId && round.hostId))
  const time =
    round.startedAt !== null ? runningFor((round.endedAt ?? now) - round.startedAt) : null
  const reason = pickReason(round)
  const who = [
    round.by ? pickLine(line, round.by, hostId, models) : null,
    round.hostName ?? null,
    pickedByText(round.pickedBy, view),
  ]
    .filter(Boolean)
    .join(t('separator'))
  return (
    <article className="flex flex-col gap-2 rounded-xl bg-(--thread-card) px-3.5 py-3 shadow-(--thread-card-shadow)">
      <header className="flex min-w-0 items-center gap-2.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-(--thread-chip)">
          {round.by ? (
            <AgentMark agent={round.by.agentId} size={14} hostId={hostId} />
          ) : (
            <Glyph icon={UserIcon} size={14} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          {canOpen && round.sessionId ? (
            <button
              type="button"
              className="w-fit max-w-full truncate text-left text-label font-medium text-(--thread-ink) hover:underline"
              onClick={() =>
                openStepSession(round.sessionId!, view.projectPath, round.hostId, round.projectPath)
              }
            >
              {title}
            </button>
          ) : (
            <span className="truncate text-label font-medium text-(--thread-ink)">{title}</span>
          )}
          <span className="truncate text-hint text-(--thread-muted)">{who}</span>
        </span>
        <RoundState
          round={round}
          outcome={
            round.outcome === null ? null : outcomeTitle(view.workflow, round.stepId, round.outcome)
          }
          sentBack={!!back}
          backward={backward}
        />
        {time && (
          <span className="shrink-0 text-hint text-(--thread-text) tabular-nums">{time}</span>
        )}
      </header>
      {reason && (
        <p className="text-small text-(--thread-muted)" data-selectable="">
          {t('timeline.why', { reason })}
        </p>
      )}
      {round.missingTools && round.missingTools.length > 0 && (
        <p className="text-small text-warning" data-selectable="">
          {t('inspector.toolsNotCarried', {
            host: round.hostName ?? round.hostId ?? '',
            names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
              round.missingTools.map((tool) => displayWorkflowToolName(tool, i18n.language)),
            ),
            count: round.missingTools.length,
          })}
        </p>
      )}
      {back ? (
        <p className="text-small whitespace-pre-wrap text-(--thread-text)" data-selectable="">
          {t('timeline.youSaid', { note: back.note ?? t('timeline.noNote') })}
        </p>
      ) : (
        round.note && (
          <div data-selectable="">
            <Markdown markdown={round.note} className="markdown-compact" />
          </div>
        )
      )}
      {round.document && (
        <DocumentChip
          taskId={view.id}
          artifactId={round.document.artifactId}
          label={t('timeline.document', {
            title: round.document.title,
            version: round.document.version,
          })}
        />
      )}
    </article>
  )
}

/**
 * A round's state in a pill: its outcome, amber when it sends work back; sent back by you, stopped,
 * stuck, or at work.
 */
function RoundState({
  round,
  outcome,
  sentBack,
  backward,
}: {
  round: RoundView
  /** Its outcome's name in the language shown. */
  outcome: string | null
  sentBack: boolean
  backward: boolean
}) {
  const { t } = useTranslation('tasks')
  if (backward && round.state === 'done') {
    return (
      // color-role: a result that sends the work back, such as a review that did not pass
      <Badge variant="warning">
        <Glyph icon={ArrowTurnBackwardIcon} size={12} />
        {outcome}
      </Badge>
    )
  }
  if (sentBack) {
    return (
      <Badge variant="warning">
        <Glyph icon={ArrowTurnBackwardIcon} size={12} />
        {t('timeline.sentBack')}
      </Badge>
    )
  }
  switch (round.state) {
    case 'done':
      return (
        <Badge variant="success">
          <Glyph icon={Tick02Icon} size={12} />
          {outcome ?? t('state.done')}
        </Badge>
      )
    case 'stopped':
      return <Badge variant="neutral">{t('timeline.stopped')}</Badge>
    case 'stuck':
      return <Badge variant="error">{t('state.failed')}</Badge>
    case 'picking':
      return (
        <Badge variant="attention">
          <TurnDots phase="thinking" />
          {t('timeline.picking')}
        </Badge>
      )
    default:
      if (round.state === 'working' && round.awaitingUser) {
        return <Badge variant="attention">{t('state.needsYou')}</Badge>
      }
      return (
        <Badge variant="attention">
          <TurnDots phase="working" />
          {t('state.running')}
        </Badge>
      )
  }
}

/** A document a step handed in; it opens beside the page. */
export function DocumentChip({
  taskId,
  artifactId,
  label,
  className,
  children,
}: {
  taskId: string
  artifactId: string
  label: string
  className?: string
  children?: ReactNode
}) {
  const panel = taskPanel(taskId)
  const open = useViewStore((s) => artifactShown(s, panel, artifactId))
  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={() => openArtifactTab(panel, artifactId, { preview: true })}
      className={cn(
        'flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-(--thread-chip) px-2.5 py-1 text-hint text-(--thread-ink) hover:bg-(--shell-chip-hover) focus-visible:outline-[1.5px] focus-visible:outline-(--focus) aria-pressed:shadow-[inset_0_0_0_1px_var(--focus)]',
        className,
      )}
    >
      <Glyph icon={File01Icon} size={13} className="shrink-0" />
      {children ?? <span className="truncate">{label}</span>}
    </button>
  )
}
