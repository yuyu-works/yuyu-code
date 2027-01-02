// New routine: a bar like the screens' heads, the settings cards on the left and its runs on the
// right. An existing routine's page is routine-detail.tsx.

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Alert02Icon,
  ArrowLeft01Icon,
  Calendar03Icon,
  Edit02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { Project } from '@shared/agent-host'
import { botRoutineGrantLevel } from '@shared/bot-routine-workspace'
import { sortBotsByPriority } from '@shared/bot-sidebar-dedupe'
import { ROUTINE_KEEP_ALL_RUNS_FEATURE } from '@shared/remote/protocol'
import { resolveCreateCompletion } from '@shared/form-draft-match'
import type { WorkflowPermissionMode } from '@shared/permission-modes'
import { resolveRoutineBot } from '@shared/routine-bot'
import { hostSendsRoutineResults, type RoutineDelivery } from '@shared/routine-delivery'
import type { RoutineSaveOutcome } from '@shared/routine-editing-draft'
import {
  applyNewRoutineProjectChange,
  newRoutineDraftKey,
  newRoutineHostScope,
  resolveInitialNewRoutineForm,
  resolveNewRoutineTargetHost,
  validateNewRoutineSubmission,
  type AgentAvailability,
} from '@shared/routine-new-draft'
import {
  keptRunFields,
  ROUTINE_NAME_CHARS,
  TIME_LIMITS,
  type KeptRuns,
  type PermissionScope,
  type RoutineReportPolicy,
  type Schedule,
  type TimeLimitMinutes,
} from '@shared/routines'
import type { ScheduleProblem } from '@shared/schedule'
import type { AgentId } from '@shared/thread'
import { backTo } from '@renderer/app/history'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { toast } from '@renderer/components/ui/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { isEditable } from '@renderer/features/artifacts/keys'
import { AgentMenu } from '@renderer/features/session/new-session/agent-menu'
import { useFilteredBotEntries } from '@renderer/features/bots/use-paused-bot-filter'
import { ProjectMenu } from '@renderer/features/session/new-session/project-menu'
import { useProjectHostVersion } from '@renderer/features/sidebar/project-menu-model'
import { TopBar } from '@renderer/features/shell/top-bar'
import {
  readHostDefaultAgent,
  resolveHostDefaultAgent,
} from '@renderer/features/session/new-session/default-agent'
import {
  applyMenuModelChoice,
  canStart,
  startValues,
} from '@renderer/features/session/new-session/start-options'
import { AwayContent, WindowHostAway } from '@renderer/features/shell/window-host-away'
import { basename } from '@renderer/lib/format'
import { botHost, errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { platform } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import {
  optionsOn,
  picksOf,
  useAgentOptionsStore,
  type OptionValues,
} from '@renderer/stores/agent-options'
import { agentsOn, useAgentsStore, type AgentsStore } from '@renderer/stores/agents'
import { botsOn, useBotsStore } from '@renderer/stores/bots'
import { dropFormDraftIfMatching, readFormDraft } from '@renderer/stores/form-drafts'
import { hostPlatformById, useHostPlatformsStore } from '@renderer/stores/host-platforms'
import { useHostDefaultAgent } from '@renderer/stores/host-scope'
import { otherHosts, useHostsStore, useHostWelcomes } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import {
  clearNewRoutineDraft,
  hostTimeZoneOf,
  setNewRoutineDraft,
  useRoutinesStore,
} from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import {
  openRoutine,
  openRoutines,
  returnedTo,
  useViewStore,
  type RoutinesSectionView,
} from '@renderer/stores/view'
import {
  useHostAway,
  useWindowHost,
  useWindowHostAway,
  windowHost,
} from '@renderer/stores/window-host'
import { DeliveryField } from './delivery-field'
import { useRoutineCreation, useRoutineDraft, type CreationDraft } from './use-routine-creation'
import { routineExample, type RoutineExampleId } from './examples'
import { Head, Notice, Row, Select, SettingsStyles } from './kit'
import {
  firstRunHint,
  keptRunsChosen,
  keptRunsOptions,
  minutesLabel,
  routineOptions,
  type RoutineDuplicateDraft,
} from './model'
import { PermissionField } from './permission-field'
import { PromptField } from './prompt-field'
import { RunsCard, RunsEmpty } from './run-history'
import { ScheduleField } from './schedule-field'

/** 最多记住多少个例程详情/新建页的滚动位置。 */
const REMEMBERED_SCROLL = 30
const routineScroll = new Map<string, number>()

function rememberRoutineScroll(key: string, top: number): void {
  routineScroll.delete(key)
  routineScroll.set(key, top)
  if (routineScroll.size > REMEMBERED_SCROLL) {
    routineScroll.delete(routineScroll.keys().next().value!)
  }
}

export default function RoutinePage({
  view,
  example,
  duplicate = null,
  botId: bot = null,
  projectPath: initialProjectPath = null,
}: {
  /** The history entry actually rendered by the deferred main area. */
  view?: RoutinesSectionView
  /** New routine's example to start from, when it opened from one. */
  example: RoutineExampleId | null
  /** Prefilled draft when duplicating an existing routine. */
  duplicate?: RoutineDuplicateDraft | null
  /** The Bot New routine starts named, when it opened from that Bot's settings. */
  botId?: string | null
  /** The project New routine pre-fills, when it opened from a project folder menu. */
  projectPath?: string | null
}) {
  const currentWindowHost = useWindowHost()
  // The host the window is narrowed to, whose projects and agents the routine takes; with every
  // host shown, the chosen project's.
  const fixedHost = currentWindowHost.kind === 'one' ? currentWindowHost.hostId : undefined
  const draftKey = newRoutineDraftKey({
    fixedHost,
    example,
    duplicateSourceId: duplicate?.sourceId ?? null,
    botId: bot,
    projectPath: initialProjectPath,
  })
  const page = useRoutineDraft(draftKey, fixedHost, view)
  return (
    <NewRoutineForm
      key={`${page.key}:${draftKey}`}
      page={page}
      fixedHost={fixedHost}
      draftKey={draftKey}
      example={example}
      duplicate={duplicate}
      bot={bot}
      initialProjectPath={initialProjectPath}
    />
  )
}

function NewRoutineForm({
  page,
  fixedHost,
  draftKey,
  example,
  duplicate,
  bot,
  initialProjectPath,
}: {
  page: ReturnType<typeof useRoutineDraft>
  fixedHost: string | null | undefined
  draftKey: string
  example: RoutineExampleId | null
  duplicate: RoutineDuplicateDraft | null
  bot: string | null
  initialProjectPath: string | null
}) {
  const { t } = useTranslation('routines')
  const away = useWindowHostAway() !== null
  const hostScope = newRoutineHostScope(fixedHost)
  const [copy] = useState(() => duplicate)
  const [initial] = useState(() => {
    const seed = example ? routineExample(example) : null
    const view = useViewStore.getState()
    const shown =
      view.main.kind === 'session'
        ? useSessionsStore.getState().byId[view.main.sessionId]
        : undefined
    const knownProjectPaths = new Set(
      useProjectsStore.getState().projects.map((project) => project.path),
    )
    const agentsState = useAgentsStore.getState()
    return resolveInitialNewRoutineForm({
      fixedHost,
      savedDraft: page.saved,
      seed,
      copy: duplicate,
      bot,
      projectPath: initialProjectPath,
      preferredProjectPaths: [shown && !shown.scratch ? shown.projectPath : null, view.projectPath],
      knownProjectPaths,
      resolveDefaultAgent: (targetHost) => readHostDefaultAgent(targetHost, agentsState),
      resolveInitialValues: initialValues,
      checkAgentAvailability: (candidateAgent, targetHost) =>
        checkHostAgentAvailability(agentsState, candidateAgent, targetHost),
      resolveBotHome,
      isHostKnown: isKnownRemoteHost,
      hostOfPath,
    })
  })
  const [name, setName] = useState(initial.form.name)
  const [prompt, setPrompt] = useState(initial.form.prompt)
  const [error, setError] = useState<string | null>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const nameBeforeEditRef = useRef(initial.form.name)
  const dirtyBeforeNameEditRef = useRef(initial.restored)
  const nameCancelledRef = useRef(false)
  const promptField = useRef<HTMLTextAreaElement>(null)
  const discardingRef = useRef(false)
  const dirtyRef = useRef(initial.restored)
  const [userPickedAgent, setUserPickedAgent] = useState(initial.form.userPickedAgent)
  const [projectPath, setProjectPath] = useState<string | null>(initial.form.projectPath)
  const [projectChosen, setProjectChosen] = useState(initial.form.projectChosen)
  const defaultHostId =
    fixedHost !== undefined
      ? fixedHost
      : copy && (copy.hostId === null || isKnownRemoteHost(copy.hostId))
        ? copy.hostId
        : null
  const { hostId, projectHostMismatch } = resolveNewRoutineTargetHost({
    fixedHost,
    projectPath,
    defaultHostId,
    hostOfPath,
  })
  const hostKnown = useHostsStore(
    (s) => hostId === null || s.status === null || otherHosts(s).some((h) => h.id === hostId),
  )
  const hostDefault = useHostDefaultAgent(hostId)
  const resolvedDefaultAgent = useAgentsStore((s) =>
    resolveHostDefaultAgent(hostId, s, hostDefault),
  )
  const [agentId, setAgentId] = useState<AgentId | null>(initial.form.agentId)
  const [values, setValues] = useState<OptionValues>(initial.form.values)
  const agentAvailability = useAgentsStore((s) =>
    agentId === null ? true : checkHostAgentAvailability(s, agentId, hostId),
  )
  if (agentId !== null && agentAvailability === false) {
    const nextAgent = resolvedDefaultAgent === agentId ? null : resolvedDefaultAgent
    setUserPickedAgent(false)
    setAgentId(nextAgent)
    setValues(initialValues(nextAgent, hostId))
  } else if (!userPickedAgent && agentId === null && resolvedDefaultAgent !== null) {
    setAgentId(resolvedDefaultAgent)
    setValues(initialValues(resolvedDefaultAgent, hostId))
  }
  const [timeLimit, setTimeLimit] = useState<TimeLimitMinutes>(initial.form.timeLimit)
  const [kept, setKept] = useState<KeptRuns>(initial.form.kept)
  const keepsAll = useHostWelcomes(hostId, ROUTINE_KEEP_ALL_RUNS_FEATURE)
  const effectiveKept: KeptRuns = !keepsAll && kept === 'all' ? 200 : kept
  const keptOptions = {
    value: `${effectiveKept}` as `${KeptRuns}`,
    options: keptRunsOptions(keepsAll),
    description: !keepsAll
      ? t('routine.keptRunsOlderHost')
      : effectiveKept === 'all'
        ? t('routine.keptRunsAllDescription')
        : t('routine.keptRunsDescription'),
  }
  const [scope, setScope] = useState<PermissionScope>(initial.form.scope)
  const [botFullAccess, setBotFullAccess] = useState(initial.form.botFullAccess === true)
  const [readRoots, setReadRoots] = useState<string[]>(initial.form.readRoots)
  const [permissionMode, setPermissionMode] = useState<WorkflowPermissionMode | null>(
    initial.form.permissionMode,
  )
  const [allowSubsessions, setAllowSubsessions] = useState(initial.form.allowSubsessions)
  const [botId, setBotId] = useState<string | null>(initial.form.botId)
  const [inheritBotAgent, setInheritBotAgent] = useState(initial.form.inheritBotAgent === true)
  const [reportPolicy, setReportPolicy] = useState<RoutineReportPolicy | undefined>(
    initial.form.reportPolicy,
  )
  const [deliverTo, setDeliverTo] = useState<RoutineDelivery | null>(initial.form.deliverTo ?? null)
  const [schedule, setSchedule] = useState<Schedule>(initial.form.schedule)
  const hostTimeZone = useRoutinesStore((s) => hostTimeZoneOf(s, hostId))
  const [scheduleProblem, setScheduleProblem] = useState<ScheduleProblem | null>(null)
  const [scheduleValidatedAt, setScheduleValidatedAt] = useState<number | undefined>(undefined)
  const now = useNow()
  const previewNow = scheduleValidatedAt !== undefined ? Math.max(now, scheduleValidatedAt) : now

  const markDirty = () => {
    dirtyRef.current = true
  }

  const creation = page.draftFor(hostId)
  const currentDraft = useMemo<CreationDraft>(
    () => ({
      ...page.identity,
      key: draftKey,
      hostScope,
      hostId,
      name,
      prompt,
      projectPath,
      projectChosen,
      agentId,
      userPickedAgent,
      values,
      timeLimit,
      kept,
      scope,
      botFullAccess,
      readRoots,
      permissionMode,
      allowSubsessions,
      botId,
      ...(botId !== null && inheritBotAgent ? { inheritBotAgent: true } : {}),
      ...(botId !== null && reportPolicy !== undefined ? { reportPolicy } : {}),
      deliverTo,
      schedule,
    }),
    [
      page.identity,
      draftKey,
      hostScope,
      hostId,
      name,
      prompt,
      projectPath,
      projectChosen,
      agentId,
      userPickedAgent,
      values,
      timeLimit,
      kept,
      scope,
      botFullAccess,
      readRoots,
      permissionMode,
      allowSubsessions,
      botId,
      inheritBotAgent,
      reportPolicy,
      deliverTo,
      schedule,
    ],
  )

  const { creating, noReply } = useRoutineCreation(creation, {
    view: page.view,
    draft: currentDraft,
    discarding: discardingRef,
    setError,
  })

  useEffect(() => {
    if (discardingRef.current || !dirtyRef.current || projectHostMismatch || !hostKnown) return
    setNewRoutineDraft(currentDraft)
  }, [currentDraft, projectHostMismatch, hostKnown])

  useBackOnEscape()
  useEffect(() => {
    if (copy) {
      const input = nameField.current
      if (!input) return
      input.focus()
      input.select()
      return
    }
    const field = promptField.current
    if (!field) return
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }, [copy])

  const missing = away
    ? t('routine.createHostAway')
    : !prompt.trim()
      ? t('routine.createMissingPrompt')
      : !projectChosen || projectHostMismatch || !hostKnown
        ? t('routine.createMissingProject')
        : !agentId || agentAvailability === false
          ? t('routine.createMissingAgent')
          : scheduleProblem
            ? t('routine.createMissingSchedule')
            : null

  const create = async () => {
    if (missing || !agentId || creating) return
    const liveWindowHost = windowHost()
    const liveFixedHost = liveWindowHost.kind === 'one' ? liveWindowHost.hostId : undefined
    const agentsState = useAgentsStore.getState()
    const submitNow = Date.now()
    const validation = validateNewRoutineSubmission({
      fixedHost,
      liveFixedHost,
      projectPath,
      projectChosen,
      agentId,
      botId,
      readRoots,
      defaultHostId,
      schedule,
      now: submitNow,
      ...(hostTimeZone ? { scheduleTimeZone: hostTimeZone } : {}),
      checkAgentAvailability: (candidateAgent, targetHost) =>
        checkHostAgentAvailability(agentsState, candidateAgent, targetHost),
      resolveBotHome,
      isHostKnown: isKnownRemoteHost,
      hostOfPath,
    })
    if (!validation.ok) {
      if (validation.reason === 'invalid_schedule') {
        setScheduleProblem(validation.scheduleProblem)
        setScheduleValidatedAt(submitNow)
        setError(t('routine.createMissingSchedule'))
      } else if (
        validation.reason === 'project_host_mismatch' ||
        validation.reason === 'missing_project'
      ) {
        setError(t('routine.createMissingProject'))
      } else if (
        validation.reason === 'agent_not_on_host' ||
        validation.reason === 'missing_agent'
      ) {
        setError(t('routine.createMissingAgent'))
      }
      return
    }
    const targetHostId = validation.hostId
    const submittedDraft = currentDraft
    if (!creation.begin()) return
    if (submittedDraft.draftId !== undefined) {
      // Even an untouched copy is a saved draft once submitted. Escape only cancels a rename.
      dirtyRef.current = true
      dirtyBeforeNameEditRef.current = true
      setNewRoutineDraft(submittedDraft)
    }
    setError(null)
    try {
      const entry = optionsOn(useAgentOptionsStore.getState(), targetHostId)[agentId]
      const routine = await useRoutinesStore.getState().create(
        {
          name: name.trim(),
          prompt,
          agentId,
          projectPath,
          ...(readRoots.length > 0 ? { readRoots } : {}),
          options: routineOptions(entry, values, agentId),
          trigger: { kind: 'schedule', schedule },
          scope,
          ...(botId && botFullAccess ? { botFullAccess: true } : {}),
          ...(permissionMode !== null ? { permissionMode } : {}),
          ...(allowSubsessions ? { allowSubsessions: true } : {}),
          ...(botId ? { botId } : {}),
          ...(botId && inheritBotAgent ? { inheritBotAgent: true } : {}),
          ...(botId && reportPolicy !== undefined ? { reportPolicy } : {}),
          timeLimitMinutes: timeLimit,
          ...keptRunFields(effectiveKept),
        },
        targetHostId,
        submittedDraft.draftId,
      )
      // A retried create returns the current routine, including delivery set elsewhere.
      if (botId && deliverTo && !routine.deliverTo) {
        // The Routine is made by now: finish wiring delivery even if the user left the form.
        await useRoutinesStore
          .getState()
          .setDelivery(routine.id, deliverTo)
          .catch((failure: unknown) => toast(errorMessage(failure), undefined, { tone: 'warning' }))
      }
      const form = creation.current()
      const completion = resolveCreateCompletion({
        mounted: form !== null && !form.discarding.current,
        submitted: submittedDraft,
        current: form?.draft ?? submittedDraft,
        storedDraft: readFormDraft<CreationDraft>(draftKey),
      })
      if (completion.navigate && form) {
        form.discarding.current = true
        clearNewRoutineDraft(draftKey)
        openRoutine(routine.id, { replace: true })
      } else {
        if (completion.clearStoredDraft) {
          dropFormDraftIfMatching(draftKey, submittedDraft)
        }
        toast(
          t('routine.createdToast', { name: routine.name.trim() || t('routine.untitled') }),
          {
            label: t('menu.open'),
            onClick: () => openRoutine(routine.id),
          },
          { tone: 'success' },
        )
      }
    } catch (failure) {
      const form = creation.current()
      if (creation.lostReply(failure)) {
        if (!form || useViewStore.getState().settings.open) {
          toast(
            t('routine.createNoReply'),
            { label: t('routine.openList'), onClick: () => openRoutines({ toList: true }) },
            { tone: 'warning' },
          )
        }
        return
      }
      if (form) form.setError(errorMessage(failure))
      else toast(errorMessage(failure), undefined, { tone: 'warning' })
    } finally {
      creation.progress.setState({ creating: false })
    }
  }

  const cancelNew = () => {
    discardingRef.current = true
    clearNewRoutineDraft(draftKey)
    openRoutines({ toList: true, restoreScroll: true })
  }

  return (
    <RoutineShell
      scrollKey={draftKey}
      currentView={{
        kind: 'routine',
        routineId: null,
        ...(example ? { example } : {}),
        ...(duplicate ? { duplicate } : {}),
        ...(bot ? { botId: bot } : {}),
        ...(initialProjectPath ? { projectPath: initialProjectPath } : {}),
      }}
      bar={
        <>
          <span className="k-routine__title">
            <RoutineMark agent={agentId} hostId={hostId} />
            <span className="k-routine__name-wrap">
              <input
                ref={nameField}
                className="k-routine__name"
                value={name}
                maxLength={ROUTINE_NAME_CHARS}
                placeholder={t('routine.untitled')}
                aria-label={t('routine.name')}
                title={t('routine.rename')}
                autoComplete="off"
                spellCheck={false}
                onFocus={() => {
                  nameBeforeEditRef.current = name
                  dirtyBeforeNameEditRef.current = dirtyRef.current
                  nameCancelledRef.current = false
                }}
                onChange={(event) => {
                  markDirty()
                  setName(event.target.value)
                }}
                onBlur={(event) => {
                  if (nameCancelledRef.current) {
                    nameCancelledRef.current = false
                    return
                  }
                  nameBeforeEditRef.current = event.currentTarget.value
                  dirtyBeforeNameEditRef.current = dirtyRef.current
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    nameBeforeEditRef.current = event.currentTarget.value
                    dirtyBeforeNameEditRef.current = dirtyRef.current
                    event.currentTarget.blur()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    nameCancelledRef.current = true
                    const previousName = nameBeforeEditRef.current
                    setName(previousName)
                    if (!dirtyBeforeNameEditRef.current) {
                      dirtyRef.current = false
                      clearNewRoutineDraft(draftKey)
                    }
                    event.currentTarget.blur()
                  }
                }}
              />
              <button
                type="button"
                className="k-routine__rename"
                aria-label={t('routine.rename')}
                title={t('routine.rename')}
                onMouseDown={(event) => {
                  if (document.activeElement === nameField.current) event.preventDefault()
                }}
                onClick={() => {
                  const input = nameField.current
                  if (!input) return
                  input.focus()
                  input.select()
                }}
              >
                <Icon icon={Edit02Icon} size={13} />
              </button>
            </span>
          </span>
          <span className="k-routine__state">
            <span>{t('routine.notSaved')}</span>
          </span>
          <span className="k-routine__acts">
            <Button size="md" variant="secondary" onClick={cancelNew}>
              {t('routine.cancel')}
            </Button>
            {/* Says what is missing; once nothing is, the button needs no words of its own. */}
            <Tooltip disabled={!missing}>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Button
                  size="md"
                  disabled={!!missing || creating}
                  loading={creating}
                  onClick={() => void create()}
                >
                  {t('routine.create')}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end">
                {missing}
              </TooltipContent>
            </Tooltip>
          </span>
        </>
      }
    >
      {away && <WindowHostAway read />}
      {(noReply || error) && (
        <Notice
          tone="red"
          mark={<Icon icon={Alert02Icon} size={16} />}
          action={
            noReply && (
              <Button onClick={() => openRoutines({ toList: true })}>
                {t('routine.openList')}
              </Button>
            )
          }
        >
          {noReply ? t('routine.createNoReply') : error}
        </Notice>
      )}
      <AwayContent away={away}>
        <div className="k-routine__grid">
          <RoutineFields
            isNew
            hostId={hostId}
            projectHost={fixedHost}
            prompt={prompt}
            onPrompt={(nextPrompt) => {
              markDirty()
              setPrompt(nextPrompt)
            }}
            promptField={promptField}
            projectPath={projectPath}
            noProject={projectChosen && projectPath === null}
            onProject={(path) => {
              const next = applyNewRoutineProjectChange({
                current: {
                  hostId,
                  agentId,
                  userPickedAgent,
                  values,
                  readRoots,
                  botId,
                },
                fixedHost,
                defaultHostId,
                nextProjectPath: path,
                resolveDefaultAgent: (on) => readHostDefaultAgent(on, useAgentsStore.getState()),
                resolveInitialValues: initialValues,
                isHostKnown: isKnownRemoteHost,
                hostOfPath,
              })
              if (!next) return
              markDirty()
              setProjectPath(next.projectPath)
              setProjectChosen(next.projectChosen)
              if (next.hostId !== hostId) {
                setUserPickedAgent(next.userPickedAgent)
                setAgentId(next.agentId)
                setValues(next.values)
                setReadRoots(next.readRoots)
                setBotId(next.botId)
                setInheritBotAgent(false)
                setReportPolicy(undefined)
                setBotFullAccess(false)
                setDeliverTo(null)
              }
            }}
            onProjectError={setError}
            agentId={agentId}
            values={values}
            onChoose={(id, model) => {
              markDirty()
              setInheritBotAgent(false)
              setUserPickedAgent(true)
              setAgentId(id)
              const entry = optionsOn(useAgentOptionsStore.getState(), hostId)[id]
              const seed =
                id === agentId
                  ? { ...values }
                  : { ...(picksOf(useAgentOptionsStore.getState(), hostId, id) ?? {}) }
              setValues(applyMenuModelChoice(entry, id, seed, model))
            }}
            onValues={(optionId, value) => {
              markDirty()
              setInheritBotAgent(false)
              setValues((current) => ({ ...current, [optionId]: value }))
            }}
            timeLimit={timeLimit}
            onTimeLimit={(nextTimeLimit) => {
              markDirty()
              setTimeLimit(nextTimeLimit)
            }}
            kept={{
              ...keptOptions,
              choose: (value) => {
                markDirty()
                setKept(keptRunsChosen(value))
              },
            }}
            scope={scope}
            botFullAccess={botFullAccess}
            onScope={(nextScope, full) => {
              markDirty()
              setScope(nextScope)
              if (full !== undefined) setBotFullAccess(full)
            }}
            readRoots={readRoots}
            onReadRoots={(nextReadRoots) => {
              markDirty()
              setReadRoots(nextReadRoots)
            }}
            onReadRootsError={setError}
            permissionMode={permissionMode}
            onPermissionMode={(nextPermissionMode) => {
              markDirty()
              setPermissionMode(nextPermissionMode)
            }}
            allowSubsessions={allowSubsessions}
            onAllowSubsessions={(nextAllowSubsessions) => {
              markDirty()
              setAllowSubsessions(nextAllowSubsessions)
            }}
            botId={botId}
            onBotId={(nextBotId) => {
              if (nextBotId !== null && resolveBotHome(nextBotId) !== hostId) return
              markDirty()
              setBotId(nextBotId)
              if (nextBotId !== botId) {
                setBotFullAccess(false)
                setInheritBotAgent(false)
                setReportPolicy(undefined)
              }
              setDeliverTo(null)
            }}
            deliverTo={deliverTo}
            onDeliverTo={(to) => {
              markDirty()
              setDeliverTo(to)
            }}
            schedule={schedule}
            savedSchedule={null}
            {...(hostTimeZone ? { timeZone: hostTimeZone } : {})}
            {...(scheduleValidatedAt !== undefined ? { scheduleValidatedAt } : {})}
            onSchedule={(nextSchedule) => {
              markDirty()
              setSchedule(nextSchedule)
            }}
            onScheduleProblem={(nextProblem) => {
              setScheduleProblem(nextProblem)
              if (nextProblem === null) {
                setError((current) =>
                  current === t('routine.createMissingSchedule') ? null : current,
                )
              }
            }}
          />
          <RunsCard>
            <RunsEmpty
              hint={
                scheduleProblem
                  ? t('runsHint.new')
                  : firstRunHint(schedule, previewNow, hostTimeZone)
              }
            />
          </RunsCard>
        </div>
      </AwayContent>
    </RoutineShell>
  )
}

/** The page: its bar with Back, then the body under it. */
function RoutineShell({
  bar,
  children,
  scrollKey,
  currentView,
}: {
  bar: ReactNode
  children: ReactNode
  scrollKey?: string
  currentView?: RoutinesSectionView
}) {
  const { t } = useTranslation('routines')
  const scroller = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const view = scroller.current
    if (!view || !scrollKey || !currentView) return
    const saved = returnedTo(currentView) ? (routineScroll.get(scrollKey) ?? 0) : 0
    view.scrollTo({ top: saved })
    // 仅在切换例程或重新挂载时恢复滚动位置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey])

  return (
    <div data-kettu-region="routines" className="flex h-full flex-col">
      <SettingsStyles />
      <TopBar className="k-routine__bar">
        <button type="button" className="k-back" onClick={leaveRoutine}>
          <Icon icon={ArrowLeft01Icon} size={15} />
          {t('routine.back')}
        </button>
        {bar}
      </TopBar>
      <div
        ref={scroller}
        className="k-scroll"
        onScroll={(event) => {
          if (scrollKey) rememberRoutineScroll(scrollKey, event.currentTarget.scrollTop)
        }}
      >
        <div className="k-routine">
          <div className="k-routine__body">{children}</div>
        </div>
      </div>
    </div>
  )
}

/** The routine's agent before its name, or a calendar before New routine has an agent. */
function RoutineMark({ agent, hostId }: { agent: AgentId | null; hostId: string | null }) {
  return agent ? (
    <AgentMark agent={agent} size={18} hostId={hostId} />
  ) : (
    <Icon icon={Calendar03Icon} size={16} />
  )
}

function RoutineFields({
  isNew,
  hostId,
  projectHost,
  prompt,
  savedPrompt,
  initialEditingPrompt = false,
  onPrompt,
  onPromptBlur,
  onPromptRevert,
  promptField,
  projectPath,
  noProject,
  onProject,
  onProjectError,
  agentId,
  values,
  onChoose,
  onValues,
  timeLimit,
  onTimeLimit,
  kept,
  holdText = null,
  scope,
  botFullAccess,
  onScope,
  readRoots,
  onReadRoots,
  onReadRootsError,
  permissionMode,
  onPermissionMode,
  allowSubsessions,
  onAllowSubsessions,
  botId,
  onBotId,
  deliverTo,
  onDeliverTo,
  schedule,
  savedSchedule,
  scheduleValidatedAt,
  done = false,
  timeZone,
  onSchedule,
  onScheduleProblem,
}: {
  /** Whether the form belongs to New routine (prompt starts in edit mode). */
  isNew: boolean
  /** The host the routine is on, whose agents it runs, null being this computer. */
  hostId: string | null
  /** The host whose projects the menu lists; undefined lists every host's. */
  projectHost: string | null | undefined
  prompt: string
  savedPrompt?: string
  initialEditingPrompt?: boolean
  onPrompt: (prompt: string) => void
  onPromptBlur?: () => void | RoutineSaveOutcome | Promise<RoutineSaveOutcome>
  onPromptRevert?: (previousValue: string) => void
  promptField?: RefObject<HTMLTextAreaElement | null>
  projectPath: string | null
  /** Whether the project row says No project now. */
  noProject: boolean
  onProject: (projectPath: string | null) => void
  onProjectError: (message: string | null) => void
  agentId: AgentId | null
  values: OptionValues
  onChoose: (agentId: AgentId, model: string | null) => void
  onValues: (optionId: string, value: string | boolean) => void
  timeLimit: TimeLimitMinutes
  onTimeLimit: (timeLimit: TimeLimitMinutes) => void
  kept: {
    value: `${KeptRuns}`
    options: { value: `${KeptRuns}`; label: string }[]
    description: string
    choose: (value: `${KeptRuns}`) => void
    disabled?: boolean
    review?: ReactNode
  }
  /** Why its runs go no further than the turn that asked for it. */
  holdText?: string | null
  scope: PermissionScope
  botFullAccess: boolean
  onScope: (scope: PermissionScope, botFullAccess?: boolean) => void
  readRoots: readonly string[]
  onReadRoots: (roots: string[]) => void
  onReadRootsError: (message: string | null) => void
  permissionMode: WorkflowPermissionMode | null
  onPermissionMode: (mode: WorkflowPermissionMode | null) => void
  allowSubsessions: boolean
  onAllowSubsessions: (allow: boolean) => void
  botId: string | null
  onBotId: (botId: string | null) => void
  deliverTo: RoutineDelivery | null
  onDeliverTo: (to: RoutineDelivery | null) => void
  schedule: Schedule
  savedSchedule: Schedule | null
  scheduleValidatedAt?: number
  /** A one-time routine that has run. */
  done?: boolean
  /** Host fallback IANA time zone for existing legacy schedules that store none. */
  timeZone?: string
  onSchedule: (schedule: Schedule) => void
  onScheduleProblem?: (problem: ScheduleProblem | null) => void
}) {
  const { t } = useTranslation('routines')
  const { t: tBots } = useTranslation('bots')
  const projects = useProjectsStore((s) => s.projects)
  const hostPlatform =
    useHostPlatformsStore((s) => hostPlatformById(s, hostId)) ??
    (hostId === null ? platform : 'linux')
  const hostOffline = useHostAway(hostId) !== null
  const delivers = hostSendsRoutineResults(useProjectHostVersion(hostId))
  const botsById = useBotsStore((s) => s.byId)
  const botHomes = useBotsStore((s) => s.homes)
  const botsLoaded = useBotsStore((s) => (hostId ?? '') in s.loadedHosts)
  const botsLoading = useBotsStore((s) => (hostId ?? '') in s.loadingHosts)
  const botsError = useBotsStore((s) =>
    hostId === null ? s.error !== null : hostId in s.remoteErrors,
  )
  useEffect(() => {
    if (hostOffline) return
    const state = useBotsStore.getState()
    const hostKey = hostId ?? ''
    if (hostKey in state.loadedHosts || hostKey in state.loadingHosts) return
    void state.load(hostId)
  }, [hostId, hostOffline])
  const allHostBots = useMemo(
    () =>
      sortBotsByPriority(botsOn(botsById, botHomes, hostId)).map((bot) => ({
        bot,
        away: hostOffline,
      })),
    [botsById, botHomes, hostId, hostOffline],
  )
  const resolvedBot = resolveRoutineBot({
    hostId,
    botId,
    byId: botsById,
    homes: botHomes,
    botsLoaded,
    botsLoading,
    botsError,
    hostOffline,
  })
  const hostBots = useFilteredBotEntries(allHostBots, {
    alwaysKeepId: resolvedBot.bot?.id ?? null,
  }).visible.map((entry) => entry.bot)
  const botGrantLevel =
    resolvedBot.bot !== null
      ? botRoutineGrantLevel(resolvedBot.bot, projects, hostId, projectPath, hostPlatform)
      : null
  const selectedBotValue = resolvedBot.scopedBotId ?? botId
  const hasSelectedBot =
    resolvedBot.bot !== null && hostBots.some((bot) => bot.id === resolvedBot.bot!.id)
  const botOptions = [
    { value: '', label: tBots('channels.routineAssignNone') },
    ...(selectedBotValue !== null && !hasSelectedBot
      ? [
          {
            value: selectedBotValue,
            label: resolvedBot.missingBot ? t('row.missingBot') : tBots('work.botFallback'),
          },
        ]
      : []),
    ...hostBots.map((bot) => ({
      value: bot.id,
      label: `${bot.name} (@${bot.handle})`,
    })),
  ]
  const project: Project | null =
    projectPath === null
      ? null
      : (projects.find((shown) => shown.path === projectPath) ?? {
          path: projectPath,
          name: basename(projectPath),
          missing: false,
          lastOpenedAt: 0,
        })
  const limitOptions = TIME_LIMITS.map((minutes) => ({
    value: String(minutes) as `${TimeLimitMinutes}`,
    label: minutesLabel(minutes),
  }))

  return (
    <div className="k-routine__form">
      <Head title={t('routine.task')} />
      <div className="ui-sg-card">
        <PromptField
          isNew={isNew}
          value={prompt}
          {...(savedPrompt !== undefined ? { savedValue: savedPrompt } : {})}
          initialEditing={initialEditingPrompt}
          {...(promptField !== undefined ? { textareaRef: promptField } : {})}
          onChange={onPrompt}
          {...(onPromptBlur !== undefined ? { onCommit: onPromptBlur } : {})}
          {...(onPromptRevert !== undefined ? { onRevert: onPromptRevert } : {})}
        />
        <Row title={t('routine.project')} note={t('routine.projectDescription')}>
          <span className="k-frame">
            <ProjectMenu
              project={project}
              noProject={noProject}
              onError={onProjectError}
              onChoose={onProject}
              {...(projectHost !== undefined ? { host: projectHost } : {})}
            />
          </span>
        </Row>
        <Row title={t('routine.agent')} note={t('routine.agentDescription')}>
          <span className="k-frame">
            <AgentMenu
              agentId={agentId}
              values={values}
              onChoose={onChoose}
              onValues={onValues}
              hostId={hostId}
            />
          </span>
        </Row>
        {(hostBots.length > 0 || selectedBotValue !== null) && (
          <Row
            title={tBots('channels.routineAssignTitle')}
            note={tBots('channels.routineAssignHint')}
          >
            <Select
              label={tBots('channels.routineAssignTitle')}
              value={selectedBotValue ?? ''}
              options={botOptions}
              onChange={(value) => onBotId(value ? value : null)}
            />
          </Row>
        )}
        {botId !== null && delivers && (
          <DeliveryField hostId={hostId} botId={botId} value={deliverTo} onChange={onDeliverTo} />
        )}
      </div>
      <Head title={t('routine.schedule')} note={t('routine.scheduleHint')} />
      <ScheduleField
        schedule={schedule}
        saved={savedSchedule}
        done={done}
        {...(timeZone ? { timeZone } : {})}
        {...(scheduleValidatedAt !== undefined ? { validatedAt: scheduleValidatedAt } : {})}
        onSchedule={onSchedule}
        {...(onScheduleProblem ? { onProblem: onScheduleProblem } : {})}
      />
      <Head title={t('routine.permissions')} note={t('routine.permissionsHint')} />
      {holdText && (
        <div className="ui-sg-card k-perm-extra">
          <div className="k-perm-notice" role="note">
            <Icon icon={Alert02Icon} size={15} />
            <span>{holdText}</span>
          </div>
        </div>
      )}
      <PermissionField
        scope={scope}
        botFullAccess={botFullAccess}
        agentId={agentId}
        onChange={onScope}
        readRoots={readRoots}
        onReadRoots={onReadRoots}
        onReadRootsError={onReadRootsError}
        hostId={hostId}
        permissionMode={permissionMode}
        onPermissionMode={onPermissionMode}
        allowSubsessions={allowSubsessions}
        onAllowSubsessions={onAllowSubsessions}
        botBound={botId !== null}
        botGrantLevel={botGrantLevel}
      />
      <Head title={t('routine.limits')} />
      <div className="ui-sg-card">
        <Row title={t('routine.timeLimit')} note={t('routine.timeLimitDescription')}>
          <Select
            label={t('routine.timeLimit')}
            value={String(timeLimit) as `${TimeLimitMinutes}`}
            options={limitOptions}
            onChange={(value) => onTimeLimit(Number(value) as TimeLimitMinutes)}
          />
        </Row>
        <Row title={t('routine.keptRuns')} note={kept.description}>
          {kept.review}
          <Select
            label={t('routine.keptRuns')}
            value={kept.value}
            options={kept.options}
            disabled={kept.disabled}
            onChange={kept.choose}
          />
        </Row>
      </div>
    </div>
  )
}

/** The page's Back: to the Routines list. */
function leaveRoutine(): void {
  backTo({ kind: 'routines' }, () => openRoutines({ toList: true, restoreScroll: true }))
}

/** Esc leaves the page for the Routines list, as the back link does. */
function useBackOnEscape(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isEditable(event.target)) return
      if (document.querySelector('[data-open][data-slot$="-content"]')) return
      if (useViewStore.getState().settings.open) return
      event.preventDefault()
      leaveRoutine()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

function checkHostAgentAvailability(
  agentsState: Pick<AgentsStore, 'loaded' | 'order' | 'byId' | 'hosts' | 'hostsLoaded'>,
  agentId: AgentId,
  hostId: string | null,
): AgentAvailability {
  const candidate = agentsOn(agentsState, hostId).byId[agentId]
  if (candidate) return canStart(candidate) && !candidate.hidden
  const loaded = hostId === null ? agentsState.loaded : agentsState.hostsLoaded[hostId] === true
  return loaded ? false : 'unknown'
}

function resolveBotHome(botId: string): string | null {
  const { homes } = useBotsStore.getState()
  return Object.hasOwn(homes, botId) ? (homes[botId] ?? null) : botHost(botId)
}

function isKnownRemoteHost(hostId: string): boolean {
  const state = useHostsStore.getState()
  if (state.status === null) return true
  return otherHosts(state).some((h) => h.id === hostId)
}

function initialValues(agentId: AgentId | null, hostId: string | null): OptionValues {
  if (!agentId) return {}
  const store = useAgentOptionsStore.getState()
  const entry = optionsOn(store, hostId)[agentId]
  return entry ? startValues(entry, picksOf(store, hostId, agentId)) : {}
}
