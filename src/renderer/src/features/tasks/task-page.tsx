import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  Alert02Icon,
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowUp02Icon,
  Attachment01Icon,
  Cancel01Icon,
  File01Icon,
  FlowIcon,
  GitBranchIcon,
  Image01Icon,
  RefreshIcon,
  StopIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useDefaultLayout } from 'react-resizable-panels'
import { useShallow } from 'zustand/react/shallow'
import {
  canSubmitTaskStepDraft,
  EMPTY_TASK_STEP_DRAFT,
  getTaskStepDraft,
  getTaskStepDraftVersion,
  resolveFocusNeedDocumentId,
  resolveTaskComposerStepId,
  resolveTaskStepSendMode,
  resolveTaskWorkbenchLayout,
  TASK_INSPECTOR_DEFAULT_SIZE,
  TASK_INSPECTOR_MIN_WIDTH,
  TASK_INSPECTOR_PANEL_ID,
  TASK_MAIN_PANEL_ID,
  taskStepDraftKey,
} from '@shared/task-workbench'
import {
  MAX_STEP_INPUT_ATTACHMENTS,
  stepPrefixOf,
  type TaskSummary,
  type TaskView,
} from '@shared/workflow'
import { ChatComposer } from '@renderer/components/affect/chat-composer'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { ThemeRegionBackground } from '@renderer/components/theme-region-background'
import { useThemeComponent } from '@renderer/features/theme-components/hooks'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@renderer/components/ui/empty'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@renderer/components/ui/resizable'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { TrayStyles } from '@renderer/features/session/composer/affect-styles'
import { SendFace } from '@renderer/features/session/composer/send-face'
import { ThemedTools } from '@renderer/features/session/composer/themed-tools'
import { ThreadSkeleton } from '@renderer/features/session/session-states'
import { Glyph } from '@renderer/features/shell/glyph'
import { useNarrowWindow } from '@renderer/features/shell/narrow'
import { RowEndContext } from '@renderer/features/shell/corner'
import { SHEET, SHEET_PANEL } from '@renderer/features/shell/sheet'
import { TITLE_FIELD, TITLE_NAME } from '@renderer/features/shell/title-name'
import { BarGroup, BarRoom, TopBar } from '@renderer/features/shell/top-bar'
import { BAR_TITLE } from '@renderer/features/shell/top-bar-layout'
import { useRenaming } from '@renderer/features/sidebar/use-renaming'
import { host, hostAt, sessionHost, taskHost } from '@renderer/lib/host'
import { sendErrorMessage, sendOnce } from '@renderer/lib/send-once'
import { hostOfPath } from '@renderer/lib/host-paths'
import { layoutStorage } from '@renderer/lib/storage'
import { cn } from '@renderer/lib/utils'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { retryTaskLists, useTaskAbsence } from '@renderer/stores/task-absence'
import { useTasksStore } from '@renderer/stores/tasks'
import {
  openArtifact,
  openArtifactTab,
  openNewSession,
  setTaskFlow,
  taskPanel,
} from '@renderer/stores/view'
import { KeptWorktreesCard } from './kept-worktrees'
import { Flowchart } from './flowchart'
import { latestRound, needKey, progressText, stepTitle, workflowTitle } from './model'
import {
  ensureStepAttachmentsUploaded,
  readStepAttachments,
  removeStepAttachment,
  type StepAttachmentDraft,
} from './step-attachments'
import { CancelTaskDialog } from './cancel-task-dialog'
import { DeleteTasksDialog } from './delete-task-dialog'
import { TaskMenuItems, TaskTitleField } from './task-menu'
import { updateTask } from './actions'
import { useSaveWorkflow } from './save-workflow'
import { LostSource, Notice, SourceNotice } from './source-notice'
import { TaskInspector, type TaskInspectorTab } from './task-inspector'
import { TaskRing } from './task-ring'
import { useTaskSessions, useTaskView } from './use-task'
import { useSourceState, type SourceState } from './use-workflow-source'
import { SourceLine, WorkflowPage } from './workflow-page'
import { WorkflowTabs } from './workflow-tabs'

/** The step a page without a choice is about: one that waits or works, else the last one done. */
function defaultStepOf(view: TaskView): string {
  const active =
    view.needs[0]?.stepId ??
    view.steps.find((s) => s.state === 'running' || s.state === 'needs_you' || s.state === 'error')
      ?.id ??
    [...view.steps].reverse().find((s) => s.state === 'done')?.id ??
    view.workflow.steps[0]?.id ??
    ''
  return active
}

/**
 * A workflow's own page: over it the switch between the conversation it started from and itself;
 * its steps or their flowchart, with a line for the step at work under them; and beside it, once a
 * step is picked, that step's details in a sheet of their own.
 */
export default function TaskPage({ taskId, flow }: { taskId: string; flow: boolean }) {
  const { t } = useTranslation('tasks')
  const task = useTasksStore((s) => s.summaries[taskId])
  const source = useSourceState(task)
  const away = source.kind === 'away'
  const { view, error, retry } = useTaskView(taskId, !!task && !away)
  const sessionIds = (task?.steps ?? []).flatMap((step) =>
    !step.hostId && step.sessionId ? [step.sessionId] : [],
  )
  const missing = useSessionsStore(useShallow((s) => sessionIds.filter((id) => !s.byId[id]))).join(
    ',',
  )
  useTaskSessions(taskId, missing, !!task && !away)

  const narrow = useNarrowWindow()
  const end = useContext(RowEndContext)
  const [inspectorPref, setInspectorPref] = useState<boolean | null>(null)
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  const [userTab, setUserTab] = useState<TaskInspectorTab | null>(null)
  const [focusNeed, setFocusNeed] = useState<{ key: string; nonce: number } | null>(null)
  // A step that is not at work, whose details asked for the line that runs it again.
  const [redoing, setRedoing] = useState<string | null>(null)
  // The switch went to a conversation that is gone.
  const [lost, setLost] = useState(false)

  const hasNeeds = !!view && view.status === 'running' && view.needs.length > 0
  const inspectorOpen = !away && (inspectorPref ?? hasNeeds)
  const inspectorTab: TaskInspectorTab = userTab ?? 'step'
  const workbenchLayout = resolveTaskWorkbenchLayout({
    hasView: !!view,
    inspectorOpen,
    narrow,
  })

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'kettu-task-workbench',
    panelIds: workbenchLayout.panelIds,
    storage: layoutStorage,
    onlySaveAfterUserInteractions: true,
  })

  const effectiveStepId = useMemo(() => {
    if (!view) return ''
    if (selectedStepId && view.workflow.steps.some((s) => s.id === selectedStepId)) {
      return selectedStepId
    }
    return defaultStepOf(view)
  }, [view, selectedStepId])

  // The step whose details are open. Pressed again, it closes them.
  const openStepId = inspectorOpen && view ? effectiveStepId : null
  const handleSelectStep = (stepId: string) => {
    const again = stepId === openStepId && (inspectorTab === 'step' || inspectorTab === 'pin')
    setSelectedStepId(again ? null : stepId)
    setInspectorPref(!again)
    setRedoing(null)
    if (inspectorTab !== 'pin') setUserTab('step')
  }

  const need = hasNeeds ? view.needs[0] : undefined
  const needShown =
    !!need &&
    inspectorOpen &&
    (need.kind === 'circuit_breaker'
      ? inspectorTab === 'needs'
      : inspectorTab === 'needs' || (inspectorTab === 'step' && openStepId === need.stepId))
  const handleFocusNeed = () => {
    if (!view || view.needs.length === 0) return
    const firstNeed = view.needs[0]!
    setFocusNeed((prev) => ({ key: needKey(firstNeed), nonce: (prev?.nonce ?? 0) + 1 }))
    if (firstNeed.kind === 'circuit_breaker') {
      if (!inspectorOpen) {
        setInspectorPref(true)
      }
      setUserTab('needs')
      return
    }
    setSelectedStepId(firstNeed.stepId)
    if (!inspectorOpen) {
      setInspectorPref(true)
    }
    setUserTab('step')
    const docId = resolveFocusNeedDocumentId(view, firstNeed, useArtifactsStore.getState().hidden)
    if (docId) {
      const hasSidePanel = Boolean(task && (task.worktreePath ?? task.projectPath))
      if (hasSidePanel) {
        openArtifactTab(taskPanel(view.id), docId, { preview: true })
      } else {
        openArtifact(docId)
      }
    }
  }

  // Shown, it counts as read, but for the user's own mark, which opening it took back already.
  const unread = task?.unread === true && !task.manualUnread
  useEffect(() => {
    if (unread && !away) void updateTask(taskId, { unread: false }).catch(() => {})
  }, [unread, taskId, away])

  if (!task) {
    return (
      <div data-kettu-region="task" className={cn(SHEET, 'flex h-full min-h-0 flex-1 flex-col')}>
        <Unlisted key={taskId} taskId={taskId} />
      </div>
    )
  }

  const gone = lost && (source.kind === 'deleted' || source.kind === 'missing')
  // The line under the page speaks to the step at work, whose details have one of their own once
  // they are open. Any other step's details ask for it to run that step again.
  const live =
    !!view &&
    resolveTaskStepSendMode({
      taskStatus: task.status,
      viewStatus: view.status,
      round: latestRound(view, effectiveStepId),
    }) === 'queue'
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  const writes =
    !gone &&
    !away &&
    (openStepId ? !live && redoing === openStepId : live || task.status !== 'running')
=======
  const writes = !gone && !away && (live ? !openStepId : redoing === effectiveStepId)
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  const notices = (
    <>
      <SourceNotice task={task} view={view} source={source} />
      {error && !view && !away && (
        <Notice
          icon={Alert02Icon}
          tone="bad"
          title={t('page.unavailable')}
          body={error}
          action={
            <Button size="sm" variant="outline" className="k-wfn__btn" onClick={retry}>
              {t('page.retry')}
            </Button>
          }
        />
      )}
      {view && need && !away && !needShown && <NeedNotice view={view} onGo={handleFocusNeed} />}
      {view && <PendingRemoteStops view={view} />}
      {view && <KeptWorktreesCard view={view} />}
    </>
  )

  const leftSheet = (
    <div className={cn(SHEET, 'ks-session flex h-full min-h-0 flex-1 flex-col')}>
      <TaskBar
        task={task}
        view={view}
        source={source}
        flow={flow}
        lost={gone}
        onLost={setLost}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorPref(!inspectorOpen)}
      />
      <div className="k-wfp" data-look={flow ? 'flow' : 'list'}>
        {gone ? (
          <LostSource task={task} view={view} source={source} />
        ) : flow ? (
          <div className="k-wfp__flow relative z-0 isolate">
            {notices}
            <SourceLine task={task} source={source} />
            {view ? (
              <Flowchart
                view={view}
                source={source}
                selectedStepId={openStepId}
                onSelectStep={handleSelectStep}
              />
            ) : (
              !away && !error && <ThreadSkeleton />
            )}
          </div>
        ) : (
          <div className="k-wfp__scroll">
            <div className="k-wfp__grid">
              {notices}
              <WorkflowPage
                task={task}
                view={view}
                source={source}
                openStepId={openStepId}
                onSelectStep={handleSelectStep}
              />
            </div>
          </div>
        )}
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
        <div className="k-wfp__foot relative z-10" hidden={!writes}>
=======
        <div className="k-wfp__foot" hidden={!writes}>
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
          <StepActionComposer
            key={task.id}
            task={task}
            view={view}
            selectedStepId={effectiveStepId}
            disabled={away}
          />
        </div>
      </div>
    </div>
  )

  const rightSheet =
    workbenchLayout.showInspector && view && !away && !gone ? (
      <div className={cn(SHEET, 'flex h-full min-h-0 min-w-0 flex-1 flex-col')}>
        <TaskInspector
          overlay={workbenchLayout.showNarrowInspector}
          view={view}
          source={source}
          selectedStepId={effectiveStepId}
          tab={inspectorTab}
          redoing={writes && !workbenchLayout.showNarrowInspector}
          onTabChange={setUserTab}
          focusNeed={focusNeed}
          onRedo={(on) => {
            setRedoing(on ? effectiveStepId : null)
            if (on && workbenchLayout.showNarrowInspector) {
              // Uncover the page composer and keep its target even if the active step changes.
              setSelectedStepId(effectiveStepId)
              setInspectorPref(false)
            }
          }}
          onClose={() => {
            setInspectorPref(false)
            setSelectedStepId(null)
            setRedoing(null)
          }}
        />
      </div>
    ) : null

  // Keep leftSheet mounted in a single stable ResizablePanel slot across wide toggles, narrow
  // overlays, and width breakpoint transitions so local UI state (cursor, scroll, flowchart
  // viewport, and composer focus) never resets.
  return (
    <div data-kettu-region="task" className="relative flex h-full min-h-0 flex-1">
      <ResizablePanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        style={SHEET_PANEL}
        className="h-full min-h-0 flex-1"
      >
        <ResizablePanel
          id={TASK_MAIN_PANEL_ID}
          minSize={workbenchLayout.mainMinSize}
          style={SHEET_PANEL}
          className="flex min-w-0 flex-col"
        >
          <RowEndContext value={end && !(workbenchLayout.showWideInspector && rightSheet)}>
            {leftSheet}
          </RowEndContext>
        </ResizablePanel>
        {workbenchLayout.showWideInspector && rightSheet && (
          <>
            {/* Keep app-region-no-drag so the task workbench divider stays draggable across the title bar (#4110). */}
            <ResizableHandle className="app-region-no-drag w-2 bg-transparent after:hidden" />
            <ResizablePanel
              id={TASK_INSPECTOR_PANEL_ID}
              defaultSize={TASK_INSPECTOR_DEFAULT_SIZE}
              minSize={TASK_INSPECTOR_MIN_WIDTH}
              maxSize="48%"
              style={SHEET_PANEL}
              className="flex min-w-0 flex-col"
            >
              {rightSheet}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {workbenchLayout.showNarrowInspector && rightSheet && (
        <div className="absolute inset-0 z-20 flex bg-(--bg-desk)">{rightSheet}</div>
      )}
    </div>
  )
}

/** The page of a task on no list: its lists load, one failed, its computer is away, or it is gone. */
function Unlisted({ taskId }: { taskId: string }) {
  const { t } = useTranslation('tasks')
  const absence = useTaskAbsence(taskId)
  // Opening the task again tries a list again that failed before.
  useLayoutEffect(() => retryTaskLists(taskId), [taskId])
  if (absence.kind === 'gone') return <Missing />
  if (absence.kind === 'loading') {
    return (
      <>
        <TopBar>
          <Skeleton className="h-4 w-48" />
        </TopBar>
        <div className="ks-thread__column mx-auto w-full px-8 pt-8">
          <ThreadSkeleton />
        </div>
      </>
    )
  }
  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <span />
      </TopBar>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Glyph icon={FlowIcon} size={18} />
          </EmptyMedia>
          <EmptyTitle>{t('page.unavailable')}</EmptyTitle>
          <EmptyDescription>
            {absence.kind === 'away' ? t('page.hostAway') : absence.error}
          </EmptyDescription>
        </EmptyHeader>
        {absence.kind === 'failed' && (
          <Button size="sm" variant="outline" onClick={() => retryTaskLists(taskId)}>
            {t('page.retry')}
          </Button>
        )}
      </Empty>
    </div>
  )
}

function Missing() {
  const { t } = useTranslation('tasks')
  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <span />
      </TopBar>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Glyph icon={FlowIcon} size={18} />
          </EmptyMedia>
          <EmptyTitle>{t('page.missing')}</EmptyTitle>
          <EmptyDescription>{t('page.missingBody')}</EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" onClick={() => openNewSession(null, null)}>
          {t('page.newSession')}
        </Button>
      </Empty>
    </div>
  )
}

/**
 * The top bar: the switch between the conversation a workflow came from and itself, or for one that
 * never had one its ring, its name, which a click renames, and how it stands; then the chevron of
 * its More menu. On the right, how the page shows it, and stopping it while it runs.
 */
function TaskBar({
  task,
  view,
  source,
  flow,
  lost,
  onLost,
  inspectorOpen,
  onToggleInspector,
}: {
  task: TaskSummary
  view: TaskView | undefined
  source: SourceState
  flow: boolean
  lost: boolean
  onLost: (shown: boolean) => void
  inspectorOpen: boolean
  onToggleInspector: () => void
}) {
  const { t } = useTranslation('tasks')
  const titleRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const rename = useRenaming(() => titleRef.current ?? moreRef.current)
  const [width, setWidth] = useState(0)
  const measure = () => setWidth(titleRef.current?.getBoundingClientRect().width ?? 0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const saveWorkflow = useSaveWorkflow(view)
  const progress = progressText(task)
  const away = source.kind === 'away'
  const tabbed = task.from !== null
  return (
    <TopBar>
      <BarGroup className={cn('overflow-x-clip', BAR_TITLE, tabbed ? 'k-tabbed gap-1' : 'gap-1.5')}>
        {tabbed && !rename.renaming ? (
          <WorkflowTabs
            task={task}
            source={source}
            selected={lost ? 'source' : 'workflow'}
            onLost={onLost}
          />
        ) : (
          <span className={cn('grid w-4 shrink-0 place-items-center', tabbed && 'ml-2.25')}>
            <TaskRing task={task} size={16} />
          </span>
        )}
        {rename.renaming ? (
          <TaskTitleField
            task={task}
            caretAt={rename.caretAt}
            onDone={rename.finish}
            style={{ minWidth: width }}
            className={cn(TITLE_FIELD, tabbed && 'ml-0.5')}
          />
        ) : (
          !tabbed && (
            <Button
              ref={titleRef}
              variant="ghost"
              title={task.title}
              className={cn(TITLE_NAME, 'min-w-16')}
              onClick={(event) => {
                measure()
                rename.start(event)
              }}
            >
              <span className="truncate">{task.title}</span>
            </Button>
          )
        )}
        {!away && !lost && (
          <DropdownMenu
            open={moreOpen}
            onOpenChange={setMoreOpen}
            onOpenChangeComplete={rename.menu.onOpenChangeComplete}
          >
            <DropdownMenuTrigger
              render={
                <button
                  ref={moreRef}
                  type="button"
                  aria-label={t('page.more')}
                  title={t('page.more')}
                  className="ks-title-more"
                />
              }
            >
              <Glyph icon={ArrowDown01Icon} size={12} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" finalFocus={rename.menu.finalFocus}>
              <TaskMenuItems
                task={task}
                place="page"
                details={view && { open: inspectorOpen, onToggle: onToggleInspector }}
                onSaveWorkflow={saveWorkflow}
                onRename={() => {
                  measure()
                  rename.menu.onRename()
                }}
                onCancel={() => setCancelling(true)}
                onDelete={() => setDeleting(true)}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!tabbed && (
          <>
            <span className="ks-chip shrink-1000" title={workflowTitle(task, view)}>
              <Glyph icon={FlowIcon} size={13} />
              <span className="ks-chip__text truncate @max-[44rem]/top-bar:hidden">
                {workflowTitle(task, view)}
              </span>
              {progress && <span className="ks-chip__dim tabular-nums">{progress}</span>}
            </span>
            <TaskState task={task} />
          </>
        )}
      </BarGroup>
      <BarRoom />
      {!lost && (
        <BarGroup className="flex shrink-0 items-center gap-2">
          <SegmentedControl
            aria-label={t('page.view')}
            variant="tray"
            size="sm"
            value={flow ? 'flow' : 'timeline'}
            onChange={(value) => setTaskFlow(task.id, value === 'flow')}
            options={[
              { value: 'flow', label: t('page.flowchart') },
              { value: 'timeline', label: t('page.timeline') },
            ]}
          />
          {task.status === 'running' && !away && (
            <Button
              size="sm"
              variant="outline"
              className="rounded-(--button-radius-sm)"
              title={t('menu.cancelConfirm')}
              onClick={() => setCancelling(true)}
            >
              <Glyph icon={StopIcon} size={15} />
              <span className="@max-[44rem]/top-bar:sr-only">{t('menu.cancelConfirm')}</span>
            </Button>
          )}
        </BarGroup>
      )}
      <CancelTaskDialog task={task} open={cancelling} onOpenChange={setCancelling} />
      <DeleteTasksDialog
        tasks={[task]}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => openNewSession(null, null)}
      />
    </TopBar>
  )
}

/** Needs you while something waits for the person, Stuck for a stuck step, or how it ended. */
export function TaskState({ task }: { task: TaskSummary }) {
  const { t } = useTranslation('tasks')
  if (task.status === 'running') {
    if (task.error) {
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-hint font-medium text-danger">
          <Glyph icon={Alert02Icon} size={14} />
          {t('page.stuck')}
        </span>
      )
    }
    if (!task.needsYou) return null
    return <Badge variant="attention">{t('page.needsYou')}</Badge>
  }
  return (
    <span
      className={cn(
        'shrink-0 text-hint',
        task.status === 'done' ? 'text-success' : 'text-(--shell-muted)',
      )}
    >
      {t(`ended.${task.status}`)}
    </span>
  )
}

/** The first thing that waits for the user, while no open details show it. */
function NeedNotice({ view, onGo }: { view: TaskView; onGo: () => void }) {
  const { t, i18n } = useTranslation('tasks')
  const first = view.needs[0]!
  const bad = first.kind === 'stuck' || first.kind === 'end_merge'
  const step =
    first.kind === 'circuit_breaker'
      ? t('circuitBreaker.badgeLabel')
      : stepPrefixOf(view.workflow, first.stepId, i18n.language)
  return (
    <Notice
      icon={bad ? Alert02Icon : AlertCircleIcon}
      tone={bad ? 'bad' : 'wait'}
      title={
        view.needs.length > 1
          ? t('workbench.needsBannerMulti', { count: view.needs.length, step })
          : t('workbench.needsBannerSingle', { step })
      }
      action={
        <Button size="sm" variant="outline" className="k-wfn__btn" onClick={onGo}>
          {t('workbench.needsBannerGo')}
        </Button>
      }
    />
  )
}

/** Says which steps on other computers still wait to be stopped, and whether that needs one back. */
function PendingRemoteStops({ view }: { view: TaskView }) {
  const { t, i18n } = useTranslation('tasks')
  const pending = view.pendingRemoteStops ?? []
  const fmt = new Intl.ListFormat(i18n.language, { type: 'conjunction' })
  const line = (
    items: typeof pending,
    key: 'inspector.pendingRemoteStop' | 'inspector.pendingRemoteStopRetry',
  ) =>
    items.length > 0 && (
      <Notice
        icon={Alert02Icon}
        title={t(key, {
          hosts: fmt.format([...new Set(items.map((item) => item.hostName ?? item.hostId))]),
          steps: fmt.format([
            ...new Set(
              items.map((item) => stepPrefixOf(view.workflow, item.stepId, i18n.language)),
            ),
          ]),
          count: items.length,
        })}
      />
    )
  return (
    <>
      {line(
        pending.filter((item) => (item.reason ?? 'offline') === 'offline'),
        'inspector.pendingRemoteStop',
      )}
      {line(
        pending.filter((item) => item.reason === 'failed'),
        'inspector.pendingRemoteStopRetry',
      )}
    </>
  )
}

/**
 * Direct step intervention composer:
 * - When the selected step is currently running locally with a session, sends directly into that
 *   step's live conversation (`sessions.queue`).
 * - When the selected step is completed, waiting, stuck, input, or the task has ended, retriggers
 *   that step with the user's new input and optional attachments (`tasks.retriggerStep`).
 */
function StepActionComposer({
  task,
  view,
  selectedStepId,
  disabled,
}: {
  task: TaskSummary
  view: TaskView | undefined
  selectedStepId: string
  disabled: boolean
}) {
  const { t, i18n } = useTranslation('tasks')
  const { t: tc } = useTranslation('composer')
  const [uploadingByKey, setUploadingByKey] = useState<Record<string, number>>({})
  const [sendingByKey, setSendingByKey] = useState<Record<string, true>>({})
  const field = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const toolsTheme = useThemeComponent('composer.tools')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const targetHostId =
    taskHost(task.id) ??
    useTasksStore.getState().hosts[task.id] ??
    hostOfPath(task.projectPath) ??
    null
  const activeStepId = resolveTaskComposerStepId(view, selectedStepId)
  const step = activeStepId ? view?.workflow.steps.find((s) => s.id === activeStepId) : undefined
  const round = view && step ? latestRound(view, step.id) : undefined
  const stepLabel = view && step ? stepTitle(view.workflow, step.id) : task.title
  const sendMode = resolveTaskStepSendMode({
    taskStatus: task.status,
    viewStatus: view?.status,
    round,
  })
  const isSelectedRunningLocal = sendMode === 'queue'
  const draftKey = activeStepId ? taskStepDraftKey(task.id, activeStepId) : null
  const draft = useTasksStore((s) =>
    activeStepId ? getTaskStepDraft(s.stepDrafts, task.id, activeStepId) : EMPTY_TASK_STEP_DRAFT,
  )
  const text = draft.text
  const attachments = draft.attachments
  const error = draft.error
  const uploading = draftKey !== null && (uploadingByKey[draftKey] ?? 0) > 0
  const sending = draftKey !== null && sendingByKey[draftKey] === true
  const off = disabled || !view || !step
  const canSend = !off && !sending && !uploading && canSubmitTaskStepDraft(sendMode, draft)

  const handleFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (isSelectedRunningLocal || picked.length === 0 || !activeStepId || !draftKey) return
    const targetTaskId = task.id
    const targetStepId = activeStepId
    const targetKey = draftKey
    setUploadingByKey((prev) => ({ ...prev, [targetKey]: (prev[targetKey] ?? 0) + 1 }))
    useTasksStore.getState().setStepDraftError(targetTaskId, targetStepId, null)
    try {
      const existingCount = getTaskStepDraft(
        useTasksStore.getState().stepDrafts,
        targetTaskId,
        targetStepId,
      ).attachments.length
      const result = await readStepAttachments(picked, existingCount, {
        hostId: targetHostId,
      })
      if (!useTasksStore.getState().summaries[targetTaskId]) {
        for (const item of result.drafts) {
          void removeStepAttachment(item, { hostId: targetHostId })
        }
        return
      }
      if (result.drafts.length > 0) {
        const overflow = useTasksStore
          .getState()
          .appendStepDraftAttachments(
            targetTaskId,
            targetStepId,
            result.drafts,
            MAX_STEP_INPUT_ATTACHMENTS,
          )
        for (const item of overflow) {
          void removeStepAttachment(item, { hostId: targetHostId })
        }
      }
      if (result.errors.length > 0) {
        useTasksStore
          .getState()
          .setStepDraftError(targetTaskId, targetStepId, result.errors.join(' · '))
      }
    } finally {
      if (mountedRef.current) {
        setUploadingByKey((prev) => {
          const nextCount = Math.max(0, (prev[targetKey] ?? 0) - 1)
          if (nextCount === 0) {
            if (!(targetKey in prev)) return prev
            const next = { ...prev }
            delete next[targetKey]
            return next
          }
          return { ...prev, [targetKey]: nextCount }
        })
      }
    }
  }

  const handleRemoveAttachment = (item: StepAttachmentDraft) => {
    if (!activeStepId || sending) return
    void removeStepAttachment(item, { hostId: targetHostId })
    useTasksStore.getState().removeStepDraftAttachment(task.id, activeStepId, item.id)
  }

  const send = async () => {
    if (!canSend || !view || !step || !draftKey) return
    const targetTaskId = task.id
    const targetStepId = step.id
    const targetKey = draftKey
    const targetStepLabel = stepLabel
    const liveState = useTasksStore.getState()
    const liveTask = liveState.summaries[targetTaskId] ?? task
    const liveView = liveState.views[targetTaskId] ?? view
    const liveRound = liveView ? latestRound(liveView, targetStepId) : round
    const targetSendMode = resolveTaskStepSendMode({
      taskStatus: liveTask.status,
      viewStatus: liveView?.status,
      round: liveRound,
    })
    const targetSessionId = liveRound?.sessionId ?? null
    const liveDraft = getTaskStepDraft(liveState.stepDrafts, targetTaskId, targetStepId)
    const sentText = liveDraft.text
    const sentTextVersion = getTaskStepDraftVersion(
      liveState.stepDraftVersions,
      targetTaskId,
      targetStepId,
    )
    if (!canSubmitTaskStepDraft(targetSendMode, liveDraft)) return
    const trimmed = sentText.trim()
    setSendingByKey((prev) => ({ ...prev, [targetKey]: true }))
    const forgetError = () =>
      useTasksStore.getState().setStepDraftError(targetTaskId, targetStepId, null)
    forgetError()
    try {
      if (targetSendMode === 'queue' && targetSessionId) {
        const clearSent = () =>
          useTasksStore.getState().clearStepDraft(targetTaskId, targetStepId, {
            mode: 'text-only',
            onlyIfTextEquals: sentText,
            onlyIfTextVersion: sentTextVersion,
          })
        const language = i18n.language
        await sendOnce({
          place: 'task-step',
          hostId: sessionHost(targetSessionId),
          scope: targetSessionId,
          sent: [trimmed, language],
          send: (requestId) =>
            host('sessions.queue', {
              sessionId: targetSessionId,
              content: [{ type: 'text', text: trimmed }],
              ...(language ? { language } : {}),
              requestId,
            }),
          onArrived: () => {
            clearSent()
            forgetError()
          },
        })
        clearSent()
      } else {
        const currentDrafts = liveDraft.attachments
        const submittedAttachmentIds = new Set(currentDrafts.map((item) => item.id))
        let readyAttachments: StepAttachmentDraft['attachment'][] = []
        if (currentDrafts.length > 0) {
          const prepared = await ensureStepAttachmentsUploaded(currentDrafts, {
            hostId: targetHostId,
          })
          if (useTasksStore.getState().summaries[targetTaskId]) {
            useTasksStore
              .getState()
              .mergeStepDraftAttachments(targetTaskId, targetStepId, prepared.drafts)
          }
          if (!prepared.ok) {
            if (useTasksStore.getState().summaries[targetTaskId]) {
              useTasksStore.getState().setStepDraftError(targetTaskId, targetStepId, prepared.error)
            }
            return
          }
          readyAttachments = prepared.attachments
        }
        const clearSent = () =>
          useTasksStore.getState().clearStepDraft(targetTaskId, targetStepId, {
            mode: 'all',
            onlyIfTextEquals: sentText,
            onlyIfTextVersion: sentTextVersion,
            onlyAttachmentIds: submittedAttachmentIds,
          })
        await sendOnce({
          place: 'task-retrigger',
          hostId: targetHostId,
          scope: targetTaskId,
          sent: [targetStepId, trimmed, readyAttachments],
          send: (requestId) =>
            useTasksStore.getState().request(targetHostId, () =>
              hostAt(targetHostId, 'tasks.retriggerStep', {
                taskId: targetTaskId,
                stepId: targetStepId,
                ...(trimmed ? { text: trimmed } : {}),
                ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
                requestId,
              }),
            ),
          onArrived: () => {
            clearSent()
            forgetError()
          },
        })
        clearSent()
        toast(t('workbench.retriggerSuccess', { step: targetStepLabel }), undefined, {
          tone: 'success',
        })
      }
    } catch (reason) {
      if (useTasksStore.getState().summaries[targetTaskId]) {
        useTasksStore
          .getState()
          .setStepDraftError(targetTaskId, targetStepId, sendErrorMessage(reason))
      }
    } finally {
      if (mountedRef.current) {
        setSendingByKey((prev) => {
          if (!(targetKey in prev)) return prev
          const next = { ...prev }
          delete next[targetKey]
          return next
        })
      }
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      {error && (
        <p role="alert" className="px-1 text-xs text-danger">
          {error}
        </p>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-1">
          {attachments.map((item) => (
            <span
              key={item.id}
              title={item.error}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-[calc(11px*var(--ui-scale))]',
                item.error
                  ? 'border border-danger/40 bg-(--danger-tint) text-danger'
                  : 'bg-subtle text-primary',
              )}
            >
              <Glyph
                icon={
                  item.error
                    ? Alert02Icon
                    : item.attachment.kind === 'image'
                      ? Image01Icon
                      : File01Icon
                }
                size={11}
                className={cn('shrink-0', item.error ? 'text-danger' : 'text-secondary')}
              />
              <span className="max-w-36 truncate">{item.attachment.name}</span>
              <button
                type="button"
                aria-label={tc('attachments.remove', { name: item.attachment.name })}
                disabled={sending}
                onClick={() => handleRemoveAttachment(item)}
                className="text-tertiary hover:text-danger disabled:opacity-45"
              >
                <Glyph icon={Cancel01Icon} size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div data-kettu-region="composer" className="kettu-composer">
        <ThemeRegionBackground region="composer" />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => void handleFiles(event)}
        />
        <ChatComposer
          approvalModes={[]}
          addSections={[]}
          models={[]}
          voice={false}
          tools={toolsTheme && ((controls) => <ThemedTools of={toolsTheme} controls={controls} />)}
          onFieldFocus={() => field.current?.focus()}
          field={
            <textarea
              ref={field}
              value={text}
              disabled={off}
              rows={2}
              aria-label={
                isSelectedRunningLocal
                  ? t('workbench.sendToStepPlaceholder', { step: stepLabel })
                  : t('workbench.retriggerPlaceholder', { step: stepLabel })
              }
              placeholder={
                isSelectedRunningLocal
                  ? t('workbench.sendToStepPlaceholder', { step: stepLabel })
                  : t('workbench.retriggerPlaceholder', { step: stepLabel })
              }
              onChange={(event) => {
                if (!activeStepId) return
                useTasksStore.getState().setStepDraftText(task.id, activeStepId, event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void send()
                }
              }}
              className="ui-ccc__message field-sizing-content max-h-[36vh] min-h-[calc(var(--thread-prose-size,14px)*2.6)] w-full resize-none bg-transparent outline-none disabled:cursor-default"
            />
          }
          send={
            <SendFace
              state="send"
              aria-label={
                isSelectedRunningLocal ? t('workbench.sendToStep') : t('workbench.retriggerButton')
              }
              title={
                isSelectedRunningLocal ? t('workbench.sendToStep') : t('workbench.retriggerButton')
              }
              disabled={!canSend}
              onClick={() => void send()}
            >
              <Glyph icon={isSelectedRunningLocal ? ArrowUp02Icon : RefreshIcon} size={16} />
            </SendFace>
          }
          labels={{
            composer: t('composer.label'),
            add: t('workbench.inputAttach'),
            voiceInput: tc('controls.voiceInput'),
            discardRecording: tc('controls.discardRecording'),
            useRecording: tc('controls.useRecording'),
          }}
          foot={
            <div className="ui-as-composer__tray kettu-tray">
              <TrayStyles />
              <span className="kettu-tray__group">
                {!isSelectedRunningLocal && (
                  <button
                    type="button"
                    disabled={
                      off ||
                      sending ||
                      uploading ||
                      attachments.length >= MAX_STEP_INPUT_ATTACHMENTS
                    }
                    onClick={() => fileInputRef.current?.click()}
                    className="ui-as-tray-link text-secondary hover:text-primary disabled:opacity-45"
                  >
                    <Glyph icon={Attachment01Icon} size={13} />
                    <span>{t('workbench.inputAttach')}</span>
                  </button>
                )}
                {task.branch && (
                  <span className="ui-as-tray-link pointer-events-none">
                    <Glyph icon={GitBranchIcon} size={13} />
                    <span className="truncate font-mono">{task.branch}</span>
                  </span>
                )}
              </span>
              <span className="kettu-tray__group ml-auto">
                <span className="truncate px-1.5 text-hint text-(--shell-muted)">
                  {isSelectedRunningLocal
                    ? t(task.from === null ? 'return.stepOnlyPlain' : 'return.stepOnly', {
                        step: stepLabel,
                      })
                    : t('workbench.retriggerHint', { step: stepLabel })}
                </span>
              </span>
            </div>
          }
        />
      </div>
    </div>
  )
}
