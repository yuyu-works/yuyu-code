// One work-item row in the Overview list:
// - Single-line row for sessions, Bot work, and routines
// - Two-line row with horizontal flowchart strip for workflows
// - Expandable subsessions list underneath parent session rows
// - Lazy More dropdown mounted on hover, keyboard focus, or click

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Alert02Icon,
  Archive03Icon,
  ArrowDown01Icon,
  CheckmarkCircle02Icon,
  Delete02Icon,
  FlowIcon,
  LinkSquare02Icon,
  MessageAdd01Icon,
  MoreHorizontalIcon,
  PauseCircleIcon,
  PencilEdit02Icon,
  PlayIcon,
  StopCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { resolveInlineRenameValue } from '@shared/inline-rename'
import { canRunRoutineNow, type RoutineView } from '@shared/routines'
import { sessionPinScope } from '@shared/session-pin'
import { planPinMenu } from '@shared/sidebar-pin-model'
import type { SessionSummary } from '@shared/agent-host'
import type { TaskSummary } from '@shared/workflow'
import { markSessionUnread, renameSession } from '@renderer/app/actions'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { useRoutineActions } from '@renderer/features/routines/use-routine-actions'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { quickArchiveSession } from '@renderer/features/sidebar/archive-with-undo'
import { useHostLabel } from '@renderer/features/sidebar/host-label'
import { runPinSession, runPinTask, useHasHostLayer } from '@renderer/features/sidebar/pin-actions'
import { PinMenuEntry } from '@renderer/features/sidebar/pin-menu'
import { UnreadMenuItem } from '@renderer/features/sidebar/unread-menu-item'
import { useRenaming } from '@renderer/features/sidebar/use-renaming'
import { archiveTask, updateTask } from '@renderer/features/tasks/actions'
import { TaskTitleField } from '@renderer/features/tasks/task-menu'
import { errorMessage, taskHost } from '@renderer/lib/host'
import { hasNearObserver, observeNear } from '@renderer/lib/near'
import { useRenameSelection } from '@renderer/lib/rename-selection'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { hostSupportsSidebarPins, useProjectsStore } from '@renderer/stores/projects'
import { isMarkedUnread, resumeInterruptedSession, sessionTitle } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { openNewSubSession, openRoutine, openSession } from '@renderer/stores/view'
import { OverviewFlowGraph, ProgressPie, SegmentedFlowRing } from './overview-flow-graph'
import { estimateOverviewFlowHeight, stopOverviewItem } from './overview-round'
import { overviewRowStatusLine, type OverviewWorkItem } from './overview-model'

export type OverviewRowTranslator = ReturnType<typeof useTranslation<'overview'>>['t']

function SessionInlineRename({
  summary,
  onDone,
}: {
  summary: SessionSummary
  onDone: (restoreFocus: boolean) => void
}) {
  const { t } = useTranslation('sidebar')
  const [openedWith] = useState(() => sessionTitle(summary))
  const field = useRef<HTMLInputElement>(null)
  useRenameSelection(field)
  const settled = useRef(false)

  const finish = async (raw: string | null, restoreFocus: boolean) => {
    if (settled.current) return
    settled.current = true
    const resolved = resolveInlineRenameValue({
      value: raw,
      openedWith,
      current: sessionTitle(summary),
      allowEmpty: true,
    })
    if (!resolved.commit) {
      onDone(restoreFocus)
      return
    }
    try {
      await renameSession(summary.id, resolved.value)
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      onDone(restoreFocus)
    }
  }

  return (
    <input
      ref={field}
      autoFocus
      aria-label={t('row.rename')}
      defaultValue={openedWith}
      maxLength={120}
      autoComplete="off"
      spellCheck={false}
      className="k-ov-rename"
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => void finish(e.currentTarget.value, false)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          void finish(e.currentTarget.value, true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          void finish(null, true)
        }
      }}
    />
  )
}

function RowLeadIcon({
  item,
  pickMode,
  picked,
  runningLabel,
}: {
  item: OverviewWorkItem
  pickMode: boolean
  picked: boolean
  runningLabel: string
}) {
  if (pickMode) {
    return (
      <span className="k-ov-box" data-on={picked ? '' : undefined} aria-hidden="true">
        {picked && <Icon icon={Tick02Icon} size={11} stroke={3.2} />}
      </span>
    )
  }
  if (item.kind === 'flow' && item.activityTask && item.state !== 'done') {
    return (
      <SegmentedFlowRing
        steps={item.activityTask.task.steps}
        taskStatus={item.activityTask.task.status}
      />
    )
  }
  if (item.state === 'done') {
    return <Icon icon={CheckmarkCircle02Icon} size={16} stroke={1.8} />
  }
  if (item.state === 'cut') {
    const failed =
      item.kind === 'time' ||
      Boolean(item.activitySession?.status.failed && !item.activitySession.node.summary.interrupted)
    return failed ? (
      <Icon icon={Alert02Icon} size={16} stroke={1.85} />
    ) : (
      <Icon icon={PauseCircleIcon} size={16} stroke={1.8} />
    )
  }
  if (item.state === 'idle') {
    return null
  }
  if (item.stepProgress && item.stepProgress.total > 0) {
    return (
      <ProgressPie
        done={item.stepProgress.done}
        total={item.stepProgress.total}
        tone={item.state === 'wait' ? 'wait' : 'run'}
      />
    )
  }
  if (item.state === 'wait') {
    return <Icon icon={Alert02Icon} size={16} stroke={1.85} />
  }
  return (
    <span className="inline-flex" role="img" aria-label={runningLabel}>
      <Icon icon={PlayIcon} size={15} stroke={1.9} />
    </span>
  )
}

function RoutineAction({ routine }: { routine: RoutineView }) {
  const { t } = useTranslation('routines')
  const actions = useRoutineActions(routine, (error) => {
    if (error) toast(error, undefined, { tone: 'warning' })
  })
  const run = canRunRoutineNow(routine)
  return (
    <button
      type="button"
      className="k-ov-act"
      data-alternate={run ? t('routine.stopRun') : t('routine.runNow')}
      disabled={run ? actions.starting : actions.stopping}
      onClick={(e) => {
        e.stopPropagation()
        if (run) actions.runNow()
        else actions.stop()
      }}
    >
      <span>{run ? t('routine.runNow') : t('routine.stopRun')}</span>
    </button>
  )
}

function RowMoreMenu({
  item,
  open,
  stopping,
  autoFocusTrigger,
  onOpenFull,
  renameMenu,
  onRequestStop,
  onRequestDelete,
  onOpenChange,
  onTriggerFocused,
}: {
  item: OverviewWorkItem
  open: boolean
  stopping: boolean
  autoFocusTrigger: boolean
  onOpenFull: () => void
  renameMenu: ReturnType<typeof useRenaming>['menu']
  onRequestStop: (item: OverviewWorkItem) => void
  onRequestDelete: (item: OverviewWorkItem) => void
  onOpenChange: (open: boolean) => void
  onTriggerFocused: () => void
}) {
  const { t } = useTranslation(['overview', 'sidebar', 'tasks', 'routines'])
  const hasHostLayer = useHasHostLayer()
  const hostId = item.hostId
  const hostLabel = useHostLabel(hostId)
  const away = isAway(useOtherHost(hostId)?.connection ?? null)
  const supportsSidebarPins = useProjectsStore((s) => hostSupportsSidebarPins(s.noProjects, hostId))
  const triggerRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (!autoFocusTrigger) return
    onTriggerFocused()
    triggerRef.current?.focus()
  }, [autoFocusTrigger, onTriggerFocused])

  const task: TaskSummary | null = item.activityTask?.task ?? null
  const session: SessionSummary | null =
    item.activitySession?.node.summary ?? item.idleNode?.summary ?? null

  const pinPlan =
    task !== null
      ? planPinMenu({
          kind: 'task',
          scope: sessionPinScope(task),
          hasHostLayer,
          hostSupportsSidebarPins: supportsSidebarPins,
          canProjectPin: true,
          away,
        })
      : session !== null && session.origin !== 'bot_main'
        ? planPinMenu({
            kind: 'session',
            scope: sessionPinScope(session),
            hasHostLayer,
            hostSupportsSidebarPins: supportsSidebarPins,
            canProjectPin: !session.scratch,
            away,
          })
        : null

  const handleStopDirect = async () => {
    if (item.kind === 'flow') {
      onRequestStop(item)
      return
    }
    if (!session) return
    try {
      await stopOverviewItem(item)
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    }
  }

  const handleArchiveDirect = () => {
    if (task) {
      archiveTask(task)
    } else if (session) {
      quickArchiveSession(session)
    }
  }

  const handleContinue = async () => {
    if (!session) return
    try {
      await resumeInterruptedSession(session.id)
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    }
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={renameMenu.onOpenChangeComplete}
    >
      <DropdownMenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            className="k-ov-act"
            data-ic=""
            aria-label={t('overview.actions.more')}
            onClick={(e) => e.stopPropagation()}
          />
        }
      >
        <Icon icon={MoreHorizontalIcon} size={17} stroke={2.4} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        finalFocus={renameMenu.finalFocus}
        onClick={(e) => e.stopPropagation()}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onOpenFull}>
            <MenuGlyph icon={LinkSquare02Icon} />
            {item.kind === 'flow'
              ? t('overview.menu.openFlow')
              : item.kind === 'time'
                ? t('overview.menu.openRoutine')
                : t('overview.menu.openSession')}
          </DropdownMenuItem>

          {pinPlan && task && (
            <PinMenuEntry
              plan={pinPlan}
              hostName={hostLabel}
              onChoose={(nextPlace) => void runPinTask(task, nextPlace, hasHostLayer)}
            />
          )}
          {pinPlan && session && (
            <PinMenuEntry
              plan={pinPlan}
              hostName={hostLabel}
              onChoose={(nextPlace) => void runPinSession(session, nextPlace, hasHostLayer)}
            />
          )}

          {task && (
            <UnreadMenuItem
              targets={[{ hostId: taskHost(task.id), shown: false }]}
              unread={!task.unread}
              onMark={() => void updateTask(task.id, { unread: !task.unread }).catch(() => {})}
            />
          )}
          {session && (
            <UnreadMenuItem
              targets={[{ hostId, shown: false }]}
              unread={!isMarkedUnread(session)}
              onMark={() =>
                void markSessionUnread(session.id, !isMarkedUnread(session)).catch(() => {})
              }
            />
          )}

          {(task ||
            (session && session.origin !== 'bot_main' && session.origin !== 'bot_work')) && (
            <DropdownMenuItem onClick={renameMenu.onRename}>
              <MenuGlyph icon={PencilEdit02Icon} />
              {t('sidebar:row.rename')}
            </DropdownMenuItem>
          )}

          {session && session.origin !== 'bot_main' && session.origin !== 'bot_work' && (
            <DropdownMenuItem onClick={() => openNewSubSession(session, session.agentId)}>
              <MenuGlyph icon={MessageAdd01Icon} />
              {t('overview.menu.newSubsession')}
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>

        {item.kind !== 'time' && (
          <DropdownMenuGroup>
            <DropdownMenuSeparator />
            {item.canContinue && (
              <DropdownMenuItem onClick={() => void handleContinue()}>
                <MenuGlyph icon={PlayIcon} />
                {t('overview.menu.continue')}
              </DropdownMenuItem>
            )}
            {item.canStop ? (
              <DropdownMenuItem
                variant="destructive"
                disabled={stopping}
                onClick={() => void handleStopDirect()}
              >
                <Glyph icon={StopCircleIcon} size={15} />
                {item.kind === 'flow' ? t('overview.menu.stopFlow') : t('overview.actions.stop')}
              </DropdownMenuItem>
            ) : (
              <>
                {item.canArchive && (
                  <DropdownMenuItem onClick={handleArchiveDirect}>
                    <MenuGlyph icon={Archive03Icon} />
                    {t('sidebar:row.archive')}
                  </DropdownMenuItem>
                )}
                {(task || (session && session.origin !== 'bot_main')) && (
                  <DropdownMenuItem variant="destructive" onClick={() => onRequestDelete(item)}>
                    <Glyph icon={Delete02Icon} size={15} />
                    {t('sidebar:row.deleteMenu')}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type RowMenuState = 'idle' | 'armed' | 'open'

function OverviewRowFilled({
  item,
  getRowEl,
  onRenamingChange,
  menuState,
  onMenuStateChange,
  selected,
  selectedStepId,
  pickMode,
  picked,
  subsExpanded,
  paneOpen,
  narrow,
  showHost,
  pcLabel,
  expandedFlowMode,
  flowStripWidth,
  stopping,
  t,
  timeText,
  onSelectStep,
  onToggleSubs,
  onRequestStop,
  onRequestDelete,
}: {
  item: OverviewWorkItem
  getRowEl: () => HTMLDivElement | null
  onRenamingChange: (renaming: boolean) => void
  menuState: RowMenuState
  onMenuStateChange: (next: RowMenuState) => void
  selected: boolean
  selectedStepId: string | null
  pickMode: boolean
  picked: boolean
  subsExpanded: boolean
  paneOpen: boolean
  narrow: boolean
  showHost: boolean
  pcLabel: string | null
  expandedFlowMode: boolean
  flowStripWidth?: number
  stopping: boolean
  t: OverviewRowTranslator
  timeText: string
  onSelectStep: (item: OverviewWorkItem, stepId: string) => void
  onToggleSubs: (key: string) => void
  onRequestStop: (item: OverviewWorkItem) => void
  onRequestDelete: (item: OverviewWorkItem) => void
}) {
  const [focusTriggerOnMount, setFocusTriggerOnMount] = useState(false)
  const [continuing, setContinuing] = useState(false)
  const rename = useRenaming(getRowEl)

  useLayoutEffect(() => {
    onRenamingChange(rename.renaming)
    return () => onRenamingChange(false)
  }, [rename.renaming, onRenamingChange])

  const menuMounted = menuState !== 'idle'
  const menuOpen = !pickMode && menuState === 'open'

  const armMenu = () => {
    if (menuState === 'idle') onMenuStateChange('armed')
  }

  const openMenuNow = () => {
    onMenuStateChange('open')
  }

  const openFullTarget = () => {
    if (item.kind === 'flow') {
      openTaskOn(item.id, item.hostId)
      return
    }
    if (item.kind === 'time') {
      openRoutine(item.id)
      return
    }
    const summary = item.activitySession?.node.summary ?? item.idleNode?.summary
    if (!summary) return
    if (summary.origin === 'bot_main' && summary.bot?.botId) {
      openBotChat(summary.bot.botId, summary.id, null)
      return
    }
    openSession(summary.id, summary.projectPath)
  }

  const handleQuickStop = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (item.kind === 'flow') {
      onRequestStop(item)
      return
    }
    try {
      await stopOverviewItem(item)
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    }
  }

  const handleQuickArchive = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (item.activityTask) {
      archiveTask(item.activityTask.task)
      return
    }
    const summary = item.activitySession?.node.summary ?? item.idleNode?.summary
    if (summary) quickArchiveSession(summary)
  }

  const handleContinueBtn = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (continuing) return
    setContinuing(true)
    try {
      const res = await resumeInterruptedSession(item.id)
      if (!res.resumed) setContinuing(false)
    } catch (caught) {
      setContinuing(false)
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    }
  }

  const statusLine = overviewRowStatusLine(item, t)
  const isFlow = item.kind === 'flow' && item.activityTask !== undefined
  const task = item.activityTask?.task
  const session = item.activitySession?.node.summary ?? item.idleNode?.summary
  const stripWidth =
    flowStripWidth && flowStripWidth > 120 ? flowStripWidth : narrow ? 560 : paneOpen ? 488 : 850
  const flowExpanded = expandedFlowMode && !paneOpen && !narrow

  const stepCountText =
    !isFlow && item.stepProgress ? `${item.stepProgress.done}/${item.stepProgress.total}` : ''

  const showQuickStop = !pickMode && item.canStop && item.state === 'run'
  const showQuickArchive =
    !pickMode && item.canArchive && (item.state === 'done' || item.state === 'idle' || item.ended)

  const lineContent = (
    <>
      <span className="k-ov-lead" data-s={item.state}>
        <RowLeadIcon
          item={item}
          pickMode={pickMode}
          picked={picked}
          runningLabel={t('overview.status.running')}
        />
      </span>

      {rename.renaming && task ? (
        <TaskTitleField task={task} onDone={rename.finish} className="k-ov-rename" />
      ) : rename.renaming && session ? (
        <SessionInlineRename summary={session} onDone={rename.finish} />
      ) : (
        <b className="k-ov-title" dir="auto" title={item.title}>
          {item.unread && <i className="k-ov-dot" aria-label={t('inbox.status.unread')} />}
          {item.title}
        </b>
      )}

      {isFlow && task && (
        <span className="k-ov-kind-badge">
          <Icon icon={FlowIcon} size={13} stroke={1.8} />
          <span>{task.workflowShortName || task.workflowName}</span>
        </span>
      )}

      {item.bot && (
        <span className="k-ov-by">
          <BotAvatar
            avatar={item.bot.avatar}
            name={item.bot.name}
            botId={item.bot.id}
            size={16}
            surface="sidebar"
          />
          {item.botName && item.botName !== item.title && <span>{item.botName}</span>}
        </span>
      )}

      {item.subsessions.length > 0 && (
        <button
          type="button"
          className="k-ov-more"
          aria-expanded={subsExpanded}
          onClick={(e) => {
            e.stopPropagation()
            onToggleSubs(item.key)
          }}
        >
          <span>{t('overview.row.subsessions', { count: item.subsessions.length })}</span>
          <Icon icon={ArrowDown01Icon} size={12} stroke={2.1} />
        </button>
      )}

      <span className="k-ov-summary">
        <span className="k-ov-now" dir="auto" title={statusLine}>
          {statusLine}
        </span>
      </span>

      <span className="k-ov-tag">
        {item.state === 'wait' ? (
          <em>{t('overview.tag.waiting')}</em>
        ) : item.ended ? (
          <small className="k-ov-end">{t('overview.tag.stopped')}</small>
        ) : item.canContinue ? (
          <button
            type="button"
            className="k-ov-go"
            disabled={continuing}
            onClick={(e) => void handleContinueBtn(e)}
          >
            {t('overview.actions.continue')}
          </button>
        ) : null}
      </span>

      {!paneOpen && !narrow && <span className="k-ov-n">{stepCountText}</span>}
      <span className="k-ov-tail">
        <span className="k-ov-meta">
          {!paneOpen && !narrow && showHost && (
            <span className="k-ov-pc" title={pcLabel ?? undefined}>
              {pcLabel}
            </span>
          )}
          <time className="k-ov-time">{timeText}</time>
        </span>

        {!pickMode && (
          <span className="k-ov-acts" data-on={menuOpen ? '' : undefined}>
            {item.routine && <RoutineAction routine={item.routine} />}
            {showQuickStop && (
              <button
                type="button"
                className="k-ov-act"
                disabled={stopping}
                aria-label={
                  isFlow
                    ? t('overview.stopDialog.singleFlowTitle', { title: item.title })
                    : undefined
                }
                onClick={(e) => void handleQuickStop(e)}
              >
                {t('overview.actions.stop')}
              </button>
            )}
            {showQuickArchive && (
              <button type="button" className="k-ov-act" onClick={handleQuickArchive}>
                {t('overview.actions.archive')}
              </button>
            )}
            {menuMounted ? (
              <RowMoreMenu
                item={item}
                open={menuOpen}
                stopping={stopping}
                autoFocusTrigger={focusTriggerOnMount}
                onOpenFull={openFullTarget}
                renameMenu={rename.menu}
                onRequestStop={onRequestStop}
                onRequestDelete={onRequestDelete}
                onOpenChange={(nextOpen) => onMenuStateChange(nextOpen ? 'open' : 'armed')}
                onTriggerFocused={() => setFocusTriggerOnMount(false)}
              />
            ) : (
              <button
                type="button"
                className="k-ov-act"
                data-ic=""
                data-slot="dropdown-menu-trigger"
                aria-label={t('overview.actions.more')}
                aria-haspopup="menu"
                aria-expanded="false"
                onPointerEnter={armMenu}
                onFocus={(e) => {
                  e.stopPropagation()
                  setFocusTriggerOnMount(true)
                  armMenu()
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  openMenuNow()
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' ||
                    e.key === ' ' ||
                    e.key === 'ArrowDown' ||
                    e.key === 'ArrowUp'
                  ) {
                    e.preventDefault()
                    e.stopPropagation()
                    openMenuNow()
                  }
                }}
              >
                <Icon icon={MoreHorizontalIcon} size={17} stroke={2.4} />
              </button>
            )}
          </span>
        )}
      </span>
    </>
  )

  if (isFlow && task) {
    return (
      <>
        <div className="k-ov-l1">{lineContent}</div>
        <div className="k-ov-strip" data-expanded={flowExpanded ? '' : undefined}>
          <OverviewFlowGraph
            steps={task.steps}
            edges={task.edges}
            sendBackLimit={task.sendBackLimit}
            taskStatus={task.status}
            mode={flowExpanded ? 'expanded' : 'compact'}
            availableWidth={stripWidth}
            hostId={item.hostId}
            selectedStepId={selected ? selectedStepId : null}
            onSelectStep={(stepId) => onSelectStep(item, stepId)}
          />
        </div>
      </>
    )
  }

  return lineContent
}

export const OverviewRow = memo(function OverviewRow({
  item,
  eager,
  selected,
  selectedStepId,
  pickMode,
  picked,
  pickPrev,
  pickNext,
  subsExpanded,
  paneOpen,
  narrow,
  showHost,
  pcLabel,
  expandedFlowMode,
  flowStripWidth,
  stopping,
  t,
  timeText,
  onSelect,
  onSelectStep,
  onTogglePick,
  onToggleSubs,
  onRequestStop,
  onRequestDelete,
}: {
  item: OverviewWorkItem
  eager: boolean
  selected: boolean
  selectedStepId: string | null
  pickMode: boolean
  picked: boolean
  pickPrev: boolean
  pickNext: boolean
  subsExpanded: boolean
  paneOpen: boolean
  narrow: boolean
  showHost: boolean
  pcLabel: string | null
  expandedFlowMode: boolean
  flowStripWidth?: number
  stopping: boolean
  t: OverviewRowTranslator
  timeText: string
  onSelect: (item: OverviewWorkItem) => void
  onSelectStep: (item: OverviewWorkItem, stepId: string) => void
  onTogglePick: (key: string) => void
  onToggleSubs: (key: string) => void
  onRequestStop: (item: OverviewWorkItem) => void
  onRequestDelete: (item: OverviewWorkItem) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const renamingRef = useRef(false)
  const [filled, setFilled] = useState(() => eager || selected || !hasNearObserver())
  const [menuState, setMenuState] = useState<RowMenuState>('idle')

  if (!filled && (eager || selected)) {
    setFilled(true)
  }
  if (pickMode && menuState === 'open') {
    setMenuState('armed')
  }

  useEffect(() => {
    if (filled) return
    const el = rowRef.current
    if (!el) return
    return observeNear(el, () => setFilled(true))
  }, [filled])

  const getRowEl = useCallback(() => rowRef.current, [])
  const handleRenamingChange = useCallback((next: boolean) => {
    renamingRef.current = next
  }, [])

  const handleRowActivate = () => {
    if (renamingRef.current) return
    if (!filled) setFilled(true)
    if (pickMode) {
      onTogglePick(item.key)
      return
    }
    onSelect(item)
  }

  const isFlow = item.kind === 'flow' && item.activityTask !== undefined
  const flowExpanded = expandedFlowMode && !paneOpen && !narrow
  const stripMinHeight =
    !filled && isFlow && item.activityTask
      ? estimateOverviewFlowHeight({
          steps: item.activityTask.task.steps,
          edges: item.activityTask.task.edges,
          sendBackLimit: item.activityTask.task.sendBackLimit,
          taskStatus: item.activityTask.task.status,
          mode: flowExpanded ? 'expanded' : 'compact',
          availableWidth:
            flowStripWidth && flowStripWidth > 120
              ? flowStripWidth
              : narrow
                ? 560
                : paneOpen
                  ? 488
                  : 850,
        })
      : undefined
  const isMenuOpen = filled && !pickMode && menuState === 'open'

  return (
    <>
      <div
        ref={rowRef}
        role="button"
        tabIndex={0}
        className={isFlow ? 'k-ov-row k-ov-row--flow' : 'k-ov-row'}
        data-overview-row={item.key}
        data-flow={isFlow ? '' : undefined}
        data-menu={isMenuOpen ? '' : undefined}
        data-pick-prev={pickPrev ? '' : undefined}
        data-pick-next={pickNext ? '' : undefined}
        aria-current={selected ? 'true' : undefined}
        aria-pressed={pickMode ? picked : undefined}
        onPointerEnter={
          !filled
            ? () => setFilled(true)
            : !pickMode && menuState === 'idle'
              ? () => setMenuState('armed')
              : undefined
        }
        onFocus={
          !filled
            ? () => setFilled(true)
            : !pickMode && menuState === 'idle'
              ? () => setMenuState('armed')
              : undefined
        }
        onClick={handleRowActivate}
        onKeyDown={(e) => {
          if (renamingRef.current) return
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            if (!e.repeat) handleRowActivate()
          }
        }}
      >
        {filled ? (
          <OverviewRowFilled
            item={item}
            getRowEl={getRowEl}
            onRenamingChange={handleRenamingChange}
            menuState={menuState}
            onMenuStateChange={setMenuState}
            selected={selected}
            selectedStepId={selectedStepId}
            pickMode={pickMode}
            picked={picked}
            subsExpanded={subsExpanded}
            paneOpen={paneOpen}
            narrow={narrow}
            showHost={showHost}
            pcLabel={pcLabel}
            expandedFlowMode={expandedFlowMode}
            flowStripWidth={flowStripWidth}
            stopping={stopping}
            t={t}
            timeText={timeText}
            onSelectStep={onSelectStep}
            onToggleSubs={onToggleSubs}
            onRequestStop={onRequestStop}
            onRequestDelete={onRequestDelete}
          />
        ) : isFlow ? (
          <>
            <div className="k-ov-l1">
              <b className="k-ov-title" dir="auto" title={item.title}>
                {item.title}
              </b>
            </div>
            <div
              className="k-ov-strip"
              data-expanded={flowExpanded ? '' : undefined}
              style={stripMinHeight ? { minHeight: stripMinHeight } : undefined}
            />
          </>
        ) : (
          <b className="k-ov-title" dir="auto" title={item.title}>
            {item.title}
          </b>
        )}
      </div>

      {subsExpanded && item.subsessions.length > 0 && (
        <div className="k-ov-kids" data-kettu-region="overview-subsessions">
          {item.subsessions.map((sub) => (
            <button
              key={sub.id}
              type="button"
              className="k-ov-kid"
              onClick={() => openSession(sub.id, sub.summary.projectPath)}
            >
              <i aria-hidden="true">
                <AgentMark agent={sub.agentId} size={15} hostId={sub.hostId} />
              </i>
              <span dir="auto">{sub.title}</span>
              <small data-s={sub.state}>
                {sub.state === 'wait'
                  ? t('overview.tag.waiting')
                  : sub.state === 'run'
                    ? t('overview.status.running')
                    : sub.state === 'cut'
                      ? t('overview.status.interrupted')
                      : t('overview.status.done')}
              </small>
            </button>
          ))}
        </div>
      )}
    </>
  )
})
