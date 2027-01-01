// One routine as a row of the Routines list: who does it, its name, what it said last, and when it
// runs next. What can be done with it comes up beside the time when the row is pointed at, and
// stays in sight on a row that needs the user.

import { useId, useState, type ReactNode } from 'react'
import { MoreHorizontalIcon, PlayIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { canRunRoutineNow, type RoutineView } from '@shared/routines'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { GlideList } from '@renderer/components/glide-list'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { mediumAgo } from '@renderer/lib/format'
import { i18n } from '@renderer/lib/i18n'
import { useNow } from '@renderer/lib/use-now'
import { openRoutine } from '@renderer/stores/view'
import { useHostName } from '@renderer/stores/window-host'
import { Toggle } from './kit'
import {
  lastEnded,
  routineState,
  routineUnseenCount,
  routineUnseenKind,
  runAt,
  stripRuns,
} from './model'
import { RoutineMenuItems } from './routine-menu'
import {
  paragraph,
  plainWords,
  roughDuration,
  roughWait,
  routineNeed,
  runSays,
  runSaysLine,
  stateSentences,
  whenWords,
  type RoutineNeed,
} from './rows-model'
import { useRunAsk } from './run-ask'
import { useRoutineActions } from './use-routine-actions'
import { useRoutineOwner, type RoutineOwner } from './use-routine-owner'
import './routine-rows.css'

export type ChipTone = 'run' | 'ask' | 'bad' | 'hold' | 'quiet'

/** A state in a word on a pale fill. */
export function Chip({ tone, children }: { tone: ChipTone; children: ReactNode }) {
  return (
    <span className="k-rl__chip" data-tone={tone}>
      {children}
    </span>
  )
}

/** Rows on one card, under what they have in common and how many there are. */
export function RowGroup({
  title,
  label,
  count,
  tone,
  children,
}: {
  title: string | null
  /** The list's name where it goes without a title. */
  label: string
  count?: number
  tone?: 'need'
  children: ReactNode
}) {
  return (
    <section className="k-rl__group" data-tone={tone}>
      {title !== null && (
        <header className="k-rl__group-head">
          <h3>{title}</h3>
          {count !== undefined && <span>{count}</span>}
        </header>
      )}
      <GlideList
        rows=".k-rl__row"
        role="list"
        aria-label={title ?? label}
        className="k-rl__card"
        glideClassName="k-rl__glide"
      >
        {children}
      </GlideList>
    </section>
  )
}

/** Who does it, as a picture: the Bot's, or its agent's mark. */
export function OwnerMark({ owner, size }: { owner: RoutineOwner; size: 36 | 44 }) {
  const { bot, agentId, hostId } = owner
  return (
    <span className="k-rl__mark" aria-hidden>
      {bot ? (
        <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={size} />
      ) : (
        <span className="k-rl__agent">
          <AgentMark
            agent={agentId}
            size={Math.round(size / 2) + (size < 40 ? 2 : 0)}
            hostId={hostId}
          />
        </span>
      )}
    </span>
  )
}

/** Where a routine came from, for one that cloud sync brought here. */
function syncedWords(routine: RoutineView, off: boolean): string | null {
  const from = routine.syncedFrom
  if (!from) return null
  if (from.name === null) {
    return i18n.t(off ? 'routines:rows.syncedOffOther' : 'routines:card.syncedFromOther')
  }
  return i18n.t(off ? 'routines:rows.syncedOff' : 'routines:card.syncedFrom', { host: from.name })
}

/** What a row that needs the user adds after who does it: how long it waits, or when it goes on. */
function needWords(routine: RoutineView, need: RoutineNeed, now: number): string | null {
  if (need.kind === 'waiting') {
    return need.since === null
      ? null
      : i18n.t('routines:rows.waited', { duration: roughWait(now - need.since) })
  }
  const resets = routine.pause?.resetsAt ?? null
  if (resets !== null) {
    return i18n.t('routines:rows.againAfter', { when: whenWords(resets, now, true) })
  }
  return routine.nextRunAt === null
    ? null
    : i18n.t('routines:rows.again', { when: whenWords(routine.nextRunAt, now, true) })
}

/** The row's second line: what is asked of the user, else what its last run said. */
function Said({
  routine,
  need,
  ask,
  now,
}: {
  routine: RoutineView
  need: RoutineNeed | null
  ask: string | null
  now: number
}) {
  const { t } = useTranslation('routines')
  const unseen = routineUnseenCount(routine)
  const fresh = unseen > 0 && (
    <span className="k-rl__fact" data-tone="new">
      {t('rows.fresh', { count: unseen })}
    </span>
  )
  if (need?.kind === 'waiting') {
    return (
      <>
        <Chip tone="ask">{t('rows.chip.ask')}</Chip>
        {ask && (
          <span className="k-rl__text" data-strong="">
            {ask}
          </span>
        )}
      </>
    )
  }
  if (need?.kind === 'failed') {
    const { word, line } = runSays(need.run)
    return (
      <>
        <Chip tone="bad">
          {need.streak > 1 ? t('rows.chip.failedTimes', { count: need.streak }) : word}
        </Chip>
        {unseen > need.streak && fresh}
        <span className="k-rl__text" data-strong="">
          {line}
        </span>
      </>
    )
  }
  const last = lastEnded(routine, stripRuns(routine))
  if (!last) {
    const synced = routine.state === 'off' ? syncedWords(routine, true) : null
    return (
      <span className="k-rl__text" data-faint={synced === null || undefined}>
        {synced ?? t('rows.never')}
      </span>
    )
  }
  const at = last.endedAt ?? runAt(last)
  const bad = runSays(last).tone === 'bad'
  return (
    <>
      {fresh}
      {routine.unseen.failed > 0 && (
        <span className="k-rl__fact" data-tone="bad">
          {t('rows.freshFailed', { count: routine.unseen.failed })}
        </span>
      )}
      {at !== null && <span className="k-rl__fact">{mediumAgo(at, now)}</span>}
      <span
        className="k-rl__text"
        data-bad={bad || undefined}
        data-strong={(unseen > 0 && !bad) || undefined}
      >
        {runSaysLine(last)}
      </span>
    </>
  )
}

/** When it runs next, or what it is doing instead. */
function Time({ routine, away, now }: { routine: RoutineView; away: boolean; now: number }) {
  const { t } = useTranslation('routines')
  const state = routineState(routine)
  const { schedule } = routine.trigger
  if (away) {
    return (
      <>
        <Chip tone="quiet">{t('rows.chip.offline')}</Chip>
        <small>{t('rows.backOnline')}</small>
      </>
    )
  }
  switch (state.kind) {
    case 'next':
      return (
        <>
          <b>{whenWords(state.at, now)}</b>
          <small>{plainWords(schedule)}</small>
        </>
      )
    case 'running':
      return (
        <>
          <Chip tone="run">
            {t(state.status === 'starting' ? 'rows.chip.starting' : 'rows.chip.running')}
          </Chip>
          <small>
            {state.since === null ? plainWords(schedule) : roughDuration(now - state.since)}
          </small>
        </>
      )
    case 'queued':
      return (
        <>
          <Chip tone="quiet">{t('rows.chip.queued')}</Chip>
          <small>{plainWords(schedule)}</small>
        </>
      )
    case 'paused': {
      const resets = state.pause?.resetsAt ?? null
      return (
        <>
          <Chip tone="hold">{t('rows.chip.held')}</Chip>
          <small>
            {resets !== null
              ? t('rows.resets', { when: whenWords(resets, now, true) })
              : t(state.pause?.usedPercent == null ? 'rows.limitReached' : 'rows.limitNear')}
          </small>
        </>
      )
    }
    case 'owed': {
      const resets = state.pause?.resetsAt ?? null
      return (
        <>
          <Chip tone="hold">
            <span className="max-w-[40vw] truncate">{t(`owed.${state.for}.title`)}</span>
          </Chip>
          <small>
            {resets !== null
              ? t('rows.resets', { when: whenWords(resets, now, true) })
              : plainWords(schedule)}
          </small>
        </>
      )
    }
    case 'done':
      return (
        <>
          <b data-quiet="">{t('rows.done')}</b>
          <small>{plainWords(schedule)}</small>
        </>
      )
    default:
      return <b data-quiet="">{plainWords(schedule, { withTime: true })}</b>
  }
}

export function RoutineRow({
  routine,
  host,
  tabbable,
  onFocus,
  onDelete,
  onError,
}: {
  routine: RoutineView
  /** The routine's computer by name, while the page lists those of several. */
  host: string | null
  /** The list is one Tab stop: this row's, whose controls Tab goes on to. */
  tabbable: boolean
  onFocus: () => void
  onDelete: () => void
  onError: (message: string | null) => void
}) {
  const { t } = useTranslation('routines')
  const id = useId()
  const now = useNow()
  const owner = useRoutineOwner(routine)
  const hostName = useHostName()
  const { away } = owner
  const state = routineState(routine)
  const need = routineNeed(routine)
  const calls = need !== null && !away
  const ask = useRunAsk(routine, away)
  const actions = useRoutineActions(routine, onError)
  const [menuOpen, setMenuOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const tabIndex = tabbable ? 0 : -1
  const open = () => openRoutine(routine.id)
  const { name } = routine

  const last = lastEnded(routine, stripRuns(routine))
  const who = [
    owner.name,
    owner.project,
    host ?? (away ? hostName(owner.hostId) : null),
    routine.state === 'off' && !last ? null : syncedWords(routine, false),
    calls ? needWords(routine, need, now) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const main = ((): ReactNode => {
    if (away || state.kind === 'queued') return null
    if (routine.activeRun && !canRunRoutineNow(routine)) {
      return (
        <Button
          size="sm"
          variant="secondary"
          className="k-rl__go"
          tabIndex={tabIndex}
          disabled={!routine.activeRun.sessionId || actions.opening}
          onClick={actions.viewActive}
        >
          {t(state.kind === 'waiting' ? 'rows.act.approve' : 'rows.act.look')}
        </Button>
      )
    }
    return (
      <Button
        size="sm"
        variant="secondary"
        className="k-rl__go"
        tabIndex={tabIndex}
        icon={<Icon icon={PlayIcon} size={12} />}
        disabled={actions.starting}
        onClick={actions.runNow}
      >
        {t(calls ? 'rows.act.runAgain' : 'routine.runNow')}
      </Button>
    )
  })()

  const menu = (
    <RoutineMenuItems
      routine={routine}
      onOpen={open}
      onMarkRead={routineUnseenKind(routine) === null ? undefined : actions.markRead}
      onViewRun={actions.viewActive}
      onViewLastRun={routine.lastRun?.sessionId ? actions.viewLast : undefined}
      onStopRun={actions.stop}
      onRunNow={actions.runNow}
      onDuplicate={actions.duplicate}
      onToggle={actions.toggle}
      onDelete={onDelete}
    />
  )
  const inFull = paragraph(stateSentences(routine, now, away ? hostName(owner.hostId) : null))

  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger
        role="listitem"
        className="k-rl__row"
        data-routine={routine.id}
        data-off={!routine.enabled || undefined}
        data-need={calls ? need.kind : undefined}
        data-brief={main === null || undefined}
        data-held={menuOpen || contextOpen || undefined}
      >
        <button
          type="button"
          className="k-rl__open"
          data-routine-row=""
          tabIndex={tabIndex}
          aria-label={t('page.open', { name })}
          aria-describedby={`${id}-who ${id}-said ${id}-full`}
          onClick={open}
          onFocus={onFocus}
          onKeyDown={(event) => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault()
              setMenuOpen(true)
            }
          }}
        />
        <OwnerMark owner={owner} size={36} />
        <div className="k-rl__main">
          <div className="k-rl__title">
            <h4>{name}</h4>
            <span id={`${id}-who`} className="k-rl__who">
              {who}
            </span>
          </div>
          <div id={`${id}-said`} className="k-rl__said">
            <Said routine={routine} need={need} ask={ask} now={now} />
          </div>
        </div>
        <div className="k-rl__end">
          <span id={`${id}-full`} className="sr-only">
            {inFull}
          </span>
          {!calls && (
            <Tooltip>
              <TooltipTrigger render={<div className="k-rl__time" aria-hidden onClick={open} />}>
                <Time routine={routine} away={away} now={now} />
              </TooltipTrigger>
              <TooltipContent>{inFull}</TooltipContent>
            </Tooltip>
          )}
          <div className="k-rl__acts">
            {main}
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="ui-as-icon-btn k-rl__more"
                    tabIndex={tabIndex}
                    aria-label={t('routine.more')}
                  />
                }
              >
                <Icon icon={MoreHorizontalIcon} size={16} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                {menu}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <span className="k-rl__switch">
          <Toggle
            on={routine.enabled}
            tabIndex={tabIndex}
            label={t(routine.enabled ? 'page.switchOff' : 'page.switchOn', { name })}
            onChange={actions.toggle}
          />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent side="bottom" align="start">
        {menu}
      </ContextMenuContent>
    </ContextMenu>
  )
}
