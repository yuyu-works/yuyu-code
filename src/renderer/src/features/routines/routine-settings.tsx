// A routine's settings beside its results: the prompt on a card of its own, then a line for each
// of the others. In one column with the results they fold into a line that sums them up.

import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { sortBotsByPriority } from '@shared/bot-sidebar-dedupe'
import type { WorkflowPermissionMode } from '@shared/permission-modes'
import { ROUTINE_KEEP_ALL_RUNS_FEATURE } from '@shared/remote/protocol'
import { scopedRoutineBotId } from '@shared/routine-bot'
import { hostSendsRoutineResults, type RoutineDelivery } from '@shared/routine-delivery'
import {
  BOT_ROUTINE_LEVELS,
  keptRunsOf,
  routineLevelChange,
  selectedRoutineLevel,
  TIME_LIMITS,
  type KeptRuns,
  type RoutineView,
  type TimeLimitMinutes,
} from '@shared/routines'
import type { AgentId } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { GlideList } from '@renderer/components/glide-list'
import { ModelWords } from '@renderer/features/agents/model-words'
import { AgentMenu } from '@renderer/features/session/new-session/agent-menu'
import { ProjectMenu } from '@renderer/features/session/new-session/project-menu'
import { applyMenuModelChoice } from '@renderer/features/session/new-session/start-options'
import { useProjectHostVersion } from '@renderer/features/sidebar/project-menu-model'
import { basename } from '@renderer/lib/format'
import { errorMessage } from '@renderer/lib/host'
import {
  optionsOn,
  picksOf,
  useAgentOptionsStore,
  type OptionValues,
} from '@renderer/stores/agent-options'
import { botsOn, useBotsStore } from '@renderer/stores/bots'
import { useHostWelcomes } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { hostTimeZoneOf, useRoutinesStore } from '@renderer/stores/routines'
import { useHostName } from '@renderer/stores/window-host'
import { DeliveryField } from './delivery-field'
import { permissionCaption } from './detail-model'
import { useHoldText } from './hold-text'
import { keptRunsChosen, keptRunsOptions, minutesLabel, routineOptions } from './model'
import { PromptCard } from './prompt-card'
import { AddReadRoot, ReadRootField, ReadRootList } from './read-roots'
import { paragraph, plainWords } from './rows-model'
import { ScheduleField } from './schedule-field'
import { Choice, LockedLine, MenuLine, Panel, SwitchLine } from './setting-line'
import { useReadRoots } from './use-read-roots'
import type { RoutineEdits } from './use-routine-edits'
import type { RoutineOwner } from './use-routine-owner'
import { useRunAgent, type RunAgent } from './use-run-agent'

const GAP = 24

/** Keeps the column in sight beside the results: by its top, or by its end when it is too tall. */
function useKeptInSight(): RefObject<HTMLElement | null> {
  const column = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const side = column.current
    const view = side?.closest('.k-scroll')
    if (!side || !view) return
    const fit = () => {
      side.style.top = `${Math.min(GAP, view.clientHeight - side.offsetHeight - GAP)}px`
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(side)
    observer.observe(view)
    return () => observer.disconnect()
  }, [])
  return column
}

interface LineProps {
  routine: RoutineView
  owner: RoutineOwner
  edits: RoutineEdits
}

function ProjectLine({ routine, owner, edits }: LineProps) {
  const { t } = useTranslation('routines')
  const { t: tSession } = useTranslation('session')
  const hostName = useHostName()
  const { hostId } = owner
  const path = routine.projectPath
  const listed = useProjectsStore((s) => s.projects.find((project) => project.path === path))
  const project =
    path === null
      ? null
      : (listed ?? { path, name: basename(path), missing: false, lastOpenedAt: 0 })
  return (
    <MenuLine
      title={t('routine.project')}
      note={t('routine.projectDescription')}
      value={
        project === null ? (
          t('routine.noProject')
        ) : (
          <>
            {project.name}
            {hostId !== null && <small>{hostName(hostId)}</small>}
            {project.missing && <small data-danger="">{tSession('newSession.missing')}</small>}
          </>
        )
      }
    >
      {(trigger) => (
        <ProjectMenu
          project={project}
          noProject={project === null}
          host={hostId}
          trigger={trigger}
          align="end"
          onError={edits.setError}
          onChoose={(projectPath) => edits.save({ projectPath })}
        />
      )}
    </MenuLine>
  )
}

function AgentLine({ owner, edits, agent }: Omit<LineProps, 'routine'> & { agent: RunAgent }) {
  const { t } = useTranslation('routines')
  const { hostId } = owner
  // A change here is the routine's own from then on, whatever its Bot goes on to use.
  const save = (agentId: AgentId, change: (values: OptionValues) => OptionValues) => {
    const state = useAgentOptionsStore.getState()
    const values =
      agentId === agent.agentId ? agent.values : { ...(picksOf(state, hostId, agentId) ?? {}) }
    edits.save({
      agentId,
      options: routineOptions(optionsOn(state, hostId)[agentId], change(values), agentId),
      ...(agent.follows ? { inheritBotAgent: false } : {}),
    })
  }
  return (
    <MenuLine
      title={t('routine.agent')}
      note={paragraph([
        t('routine.agentDescription'),
        agent.follows ? t('detail.set.agentBot') : null,
      ])}
      value={
        agent.labels.model ? (
          <span className="flex min-w-0 items-center justify-end gap-1">
            {agent.name}
            <ModelWords
              name={agent.labels.model}
              effort={agent.labels.effort}
              origin={agent.labels.origin}
              speed={agent.speed}
            />
          </span>
        ) : (
          agent.words
        )
      }
    >
      {(trigger) => (
        <AgentMenu
          agentId={agent.agentId}
          values={agent.values}
          hostId={hostId}
          trigger={trigger}
          align="end"
          onChoose={(agentId, model) =>
            save(agentId, (values) =>
              applyMenuModelChoice(
                optionsOn(useAgentOptionsStore.getState(), hostId)[agentId],
                agentId,
                values,
                model,
              ),
            )
          }
          onValues={(optionId, value) =>
            save(agent.agentId, (values) => ({ ...values, [optionId]: value }))
          }
        />
      )}
    </MenuLine>
  )
}

/** Not there on a computer without Bots, unless the routine still names one. */
function BotLine({ routine, owner, edits }: LineProps) {
  const { t } = useTranslation('bots')
  const { hostId, bot } = owner
  const byId = useBotsStore((s) => s.byId)
  const homes = useBotsStore((s) => s.homes)
  const bots = sortBotsByPriority(botsOn(byId, homes, hostId))
  const value = scopedRoutineBotId(hostId, routine.botId) ?? routine.botId ?? ''
  if (bots.length === 0 && value === '') return null
  const unlisted = value !== '' && !bots.some(({ id }) => id === (bot?.id ?? value))
  return (
    <Choice
      title={t('channels.routineAssignTitle')}
      value={bot?.id ?? value}
      options={[
        { value: '', label: t('channels.routineAssignNone') },
        ...(unlisted ? [{ value: bot?.id ?? value, label: owner.name }] : []),
        ...bots.map(({ id, name, handle }) => ({ value: id, label: name, hint: `@${handle}` })),
      ]}
      foot={t('channels.routineAssignHint')}
      onChange={(botId) =>
        edits.save(
          botId === ''
            ? { botId: null, ...(routine.inheritBotAgent ? { inheritBotAgent: false } : {}) }
            : { botId },
        )
      }
    />
  )
}

/**
 * The level its runs work at. Without a Bot, Full access is the mode its sessions start in, which
 * holds whatever the scope stored beside it says.
 */
function levelOf(routine: RoutineView) {
  const bound = !!routine.botId
  const full = bound ? routine.botFullAccess === true : routine.permissionMode === 'full-access'
  return { bound, full, level: full && !bound ? 'full' : selectedRoutineLevel(routine.scope, full) }
}

function PermissionLine({ routine, edits, agent }: Omit<LineProps, 'owner'> & { agent: RunAgent }) {
  const { t } = useTranslation('routines')
  const { bound, full, level } = levelOf(routine)
  const holdText = useHoldText(routine)
  const fullWarning =
    level === 'full' ? t(bound ? 'detail.set.fullBot' : 'permission.mode.fullAccessWarning') : null
  return (
    <Choice
      title={t('routine.permissions')}
      value={level}
      options={BOT_ROUTINE_LEVELS.map((value) => ({
        value,
        label: t(`permission.level.${value}.name`),
        note:
          value === 'full' && !bound
            ? t('detail.set.fullNote')
            : t(`permission.level.${value}.description`),
        danger: value === 'full',
      }))}
      head={t('routine.permissionsHint')}
      warning={paragraph([holdText, fullWarning]) || null}
      also={
        full && !bound
          ? t('detail.set.fullLeave', {
              mode: t('permission.mode.name'),
              follow: t('detail.set.follow'),
            })
          : null
      }
      foot={bound ? t('permission.mode.botLimit') : permissionCaption(agent.agentId)}
      onChange={(next) => {
        const { scope, botFullAccess } = routineLevelChange(routine.scope, next)
        if (!full && !botFullAccess) edits.save({ scope })
        else if (bound) edits.save({ scope, botFullAccess })
        else edits.save({ scope, permissionMode: botFullAccess ? 'full-access' : null })
      }}
    />
  )
}

/** With a Bot, the folders it was granted are the ones its runs read. */
function FoldersLine(line: LineProps) {
  const { t } = useTranslation('routines')
  if (!line.routine.botId) return <Folders {...line} />
  return (
    <LockedLine
      title={t('permission.readRoots.name')}
      value={t('detail.set.foldersBot')}
      note={t('permission.readRoots.botLockedDescription')}
    />
  )
}

function Folders({ routine, owner, edits }: LineProps) {
  const { t } = useTranslation('routines')
  const roots = routine.readRoots ?? []
  const editor = useReadRoots({
    roots,
    hostId: owner.hostId,
    onChange: (readRoots) => edits.save({ readRoots }),
    onError: edits.setError,
  })
  return (
    <Panel
      title={t('permission.readRoots.name')}
      note={t('permission.readRoots.description')}
      value={
        roots.length === 0
          ? t('permission.readRoots.none')
          : t('detail.set.folders', { count: roots.length })
      }
    >
      <ReadRootList roots={roots} editor={editor} />
      <ReadRootField editor={editor} />
      <footer>
        <AddReadRoot editor={editor} />
      </footer>
    </Panel>
  )
}

const MODES = [
  ['ask', 'ask', 'askDesc'],
  ['accept-edits', 'acceptEdits', 'acceptEditsDesc'],
  ['auto', 'auto', 'autoDesc'],
  ['full-access', 'fullAccess', 'fullAccessDesc'],
] as const satisfies readonly (readonly [WorkflowPermissionMode, string, string])[]

function ModeLine({ routine, edits }: Omit<LineProps, 'owner'>) {
  const { t } = useTranslation('routines')
  const mode = routine.permissionMode ?? ''
  return (
    <Choice<WorkflowPermissionMode | ''>
      title={t('permission.mode.name')}
      value={mode}
      options={[
        { value: '', label: t('detail.set.follow'), note: t('detail.set.followNote') },
        ...MODES.map(([value, name, note]) => ({
          value,
          label: t(`permission.mode.${name}`),
          note: t(`permission.mode.${note}`),
          danger: value === 'full-access',
        })),
      ]}
      warning={mode === 'full-access' ? t('permission.mode.fullAccessWarning') : null}
      foot={t('permission.mode.description')}
      onChange={(next) => edits.save({ permissionMode: next === '' ? null : next })}
    />
  )
}

export function RoutineSettings({
  routine,
  owner,
  edits,
  onKept,
}: LineProps & {
  /** Fewer kept sessions than there are now remove some, which the page asks about first. */
  onKept: (kept: KeptRuns) => void
}) {
  const { t } = useTranslation('routines')
  const { hostId } = owner
  const id = useId()
  const column = useKeptInSight()
  const [open, setOpen] = useState(false)
  const agent = useRunAgent(routine, hostId, owner.bot)
  const { bound, level } = levelOf(routine)
  const timeZone = useRoutinesStore((s) => hostTimeZoneOf(s, hostId))
  const kept = keptRunsOf(routine)
  const keepsAll = useHostWelcomes(hostId, ROUTINE_KEEP_ALL_RUNS_FEATURE) || kept === 'all'
  const { schedule } = routine.trigger
  const when = plainWords(schedule, { withTime: true })
  const delivers = hostSendsRoutineResults(useProjectHostVersion(hostId))
  const deliveryBotId = scopedRoutineBotId(hostId, routine.botId) ?? routine.botId ?? null
  const saveDelivery = (next: RoutineDelivery | null) => {
    edits.setError(null)
    useRoutinesStore
      .getState()
      .setDelivery(routine.id, next)
      .catch((error: unknown) => edits.setError(errorMessage(error)))
  }
  const line = { routine, owner, edits }

  return (
    <aside
      ref={column}
      className="k-ro__side"
      data-open={open || undefined}
      aria-label={t('detail.set.title')}
    >
      <button
        type="button"
        className="k-rl__card k-ro__brief"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span>{t('detail.set.title')}</span>
        <b>{[when, agent.words, t(`permission.level.${level}.name`)].join(' \u00b7 ')}</b>
        <Icon icon={ArrowDown01Icon} size={13} />
      </button>
      <h3 className="k-set__title">{t('detail.set.title')}</h3>
      <div id={id} className="k-ro__cards">
        <PromptCard routine={routine} edits={edits} />
        <GlideList
          rows=".k-set__line:not([data-locked])"
          className="k-rl__card"
          glideClassName="k-rl__glide"
        >
          <div className="k-set__group">
            <Panel title={t('routine.schedule')} note={t('routine.scheduleHint')} value={when}>
              <ScheduleField
                schedule={schedule}
                saved={schedule}
                done={routine.state === 'done'}
                {...(timeZone ? { timeZone } : {})}
                onSchedule={(next) => edits.save({ trigger: { kind: 'schedule', schedule: next } })}
              />
            </Panel>
            <ProjectLine {...line} />
            <AgentLine owner={owner} edits={edits} agent={agent} />
            <BotLine {...line} />
            {deliveryBotId !== null && (delivers || routine.deliverTo) && (
              <DeliveryField
                variant="line"
                hostId={hostId}
                botId={deliveryBotId}
                value={routine.deliverTo ?? null}
                onChange={saveDelivery}
              />
            )}
          </div>
          <div className="k-set__group">
            <PermissionLine routine={routine} edits={edits} agent={agent} />
            <SwitchLine
              title={t('permission.web.name')}
              note={t('permission.web.description')}
              on={routine.scope.web}
              onChange={(web) => edits.save({ scope: { ...routine.scope, web } })}
            />
            <FoldersLine {...line} />
            {!bound && <ModeLine routine={routine} edits={edits} />}
            <SwitchLine
              title={t('permission.allowSubsessions.name')}
              note={t('permission.allowSubsessions.description')}
              on={routine.allowSubsessions === true}
              onChange={(allowSubsessions) => edits.save({ allowSubsessions })}
            />
          </div>
          <div className="k-set__group">
            <Choice
              title={t('routine.timeLimit')}
              value={`${routine.timeLimitMinutes}`}
              options={TIME_LIMITS.map((minutes) => ({
                value: `${minutes}` as const,
                label: minutesLabel(minutes),
              }))}
              foot={t('routine.timeLimitDescription')}
              onChange={(minutes) =>
                edits.save({ timeLimitMinutes: Number(minutes) as TimeLimitMinutes })
              }
            />
            <Choice
              title={t('routine.keptRuns')}
              value={`${kept}`}
              options={keptRunsOptions(keepsAll)}
              foot={t(
                kept === 'all' ? 'routine.keptRunsAllDescription' : 'routine.keptRunsDescription',
              )}
              onChange={(value) => onKept(keptRunsChosen(value))}
            />
          </div>
        </GlideList>
      </div>
    </aside>
  )
}
