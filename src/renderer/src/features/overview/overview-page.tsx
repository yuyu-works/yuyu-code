// Main Overview & Inbox page (`main.kind === 'overview'`):
// - Segmented title-bar switcher between Overview (project-grouped live work) and Inbox
// - Kind filter tabs (collapsing to dropdown on narrow windows) and multi-select batch bar
// - Lazy right detail pane (440px for workflows, 392px for sessions/Bots/routines)

import '@renderer/features/inbox/inbox.css'
import './overview.css'
import './overview-list.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive03Icon,
  ArrowDown01Icon,
  CheckmarkCircle02Icon,
  Folder01Icon,
  InboxIcon,
  StopCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { PartBoundary } from '@renderer/components/part-boundary'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { useInboxSenders } from '@renderer/features/inbox/senders-model'
import { useInboxRequests } from '@renderer/features/inbox/use-requests'
import { useNarrowWindow } from '@renderer/features/shell/narrow'
import { TopBar } from '@renderer/features/shell/top-bar'
import { HostCardSlot } from '@renderer/features/slots/card-slot'
import { archivePickedWithUndo } from '@renderer/features/sidebar/archive-with-undo'
import { DeleteSessionDialog } from '@renderer/features/sidebar/session-menu'
import { DeleteTasksDialog } from '@renderer/features/tasks/delete-task-dialog'
import { errorMessage } from '@renderer/lib/host'
import { eagerRowCount } from '@renderer/lib/near'
import { rowGlide } from '@renderer/lib/row-glide'
import { useNow } from '@renderer/lib/use-now'
import { useHostName } from '@renderer/stores/window-host'
import { OverviewAwayCard } from './overview-away-card'
import { OverviewDetailPane } from './overview-detail-pane'
import {
  formatOverviewRowTime,
  sameOverviewRound,
  useStoppingKeys,
  type OverviewRowTimeLabels,
} from './overview-round'
import { useOverviewInboxModel } from './overview-inbox-model'
import { OverviewInboxView } from './overview-inbox-view'
import {
  useOverviewAwayCard,
  useOverviewModel,
  type OverviewAwaySummaryItem,
  type OverviewWorkItem,
} from './overview-model'
import { OverviewNoticeActions } from './overview-notice-actions'
import { OverviewRow } from './overview-row'
import { OverviewStopDialog } from './overview-stop-dialog'
import { useOverviewUiStore, type OverviewFilterKind, type OverviewTab } from './overview-store'

const OVERVIEW_ROWS_GLIDE = rowGlide(
  '.k-ov-row',
  '[aria-current="true"]',
  (target, list) => target !== list && target.matches('.k-ov-group'),
)

const FILTER_ORDER: readonly OverviewFilterKind[] = ['all', 'flow', 'chat', 'bot', 'time']
const MIN_OVERVIEW_ROW_HEIGHT = 40

export default function OverviewPage() {
  const { t, i18n } = useTranslation('overview')
  const eagerRows = eagerRowCount(MIN_OVERVIEW_ROW_HEIGHT)
  const narrow = useNarrowWindow()
  const now = useNow()
  const hostName = useHostName()
  const stoppingKeys = useStoppingKeys()

  const tab = useOverviewUiStore((s) => s.tab)
  const kind = useOverviewUiStore((s) => s.kind)
  const inboxProjectFilter = useOverviewUiStore((s) => s.inboxProjectFilter)
  const foldedProjects = useOverviewUiStore((s) => s.foldedProjects)
  const expandedSubs = useOverviewUiStore((s) => s.expandedSubs)
  const idleExpanded = useOverviewUiStore((s) => s.idleExpanded)
  const selectedKey = useOverviewUiStore((s) => s.selectedKey)
  const selectedStepId = useOverviewUiStore((s) => s.selectedStepId)
  const pickMode = useOverviewUiStore((s) => s.pickMode)
  const pickedKeys = useOverviewUiStore((s) => s.pickedKeys)
  const returnedAt = useOverviewUiStore((s) => s.returnedAt)

  const setTab = useOverviewUiStore((s) => s.setTab)
  const setKind = useOverviewUiStore((s) => s.setKind)
  const setInboxProjectFilter = useOverviewUiStore((s) => s.setInboxProjectFilter)
  const toggleProject = useOverviewUiStore((s) => s.toggleProject)
  const toggleSubs = useOverviewUiStore((s) => s.toggleSubs)
  const setIdleExpanded = useOverviewUiStore((s) => s.setIdleExpanded)
  const selectItem = useOverviewUiStore((s) => s.selectItem)
  const selectStep = useOverviewUiStore((s) => s.selectStep)
  const enterPickMode = useOverviewUiStore((s) => s.enterPickMode)
  const exitPickMode = useOverviewUiStore((s) => s.exitPickMode)
  const togglePicked = useOverviewUiStore((s) => s.togglePicked)
  const setPicked = useOverviewUiStore((s) => s.setPicked)
  const dismissAwayBatch = useOverviewUiStore((s) => s.dismissAwayBatch)

  const [stopTargets, setStopTargets] = useState<OverviewWorkItem[] | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<OverviewWorkItem | null>(null)
  const [archivingBatch, setArchivingBatch] = useState(false)
  // Keep finished unread items in place after opening them during this Overview visit
  // so marking them read clears their dot without yanking the row or closing the detail pane.
  const [visitedDoneKeys, setVisitedDoneKeys] = useState<ReadonlySet<string>>(() => new Set())

  const model = useOverviewModel(kind, visitedDoneKeys)
  const { badge: inboxBadge } = useInboxSenders()
  const requests = useInboxRequests(i18n.language)
  const inboxModel = useOverviewInboxModel(model, requests, inboxProjectFilter)
  const awayCard = useOverviewAwayCard(model)

  // If the selected filter kind empties out (except `chat` when idle sessions exist), reset to `all`.
  useEffect(() => {
    if (kind === 'all') return
    if (model.counts[kind] > 0) return
    if (kind === 'chat' && model.idleSessions.length > 0) return
    setKind('all')
  }, [kind, model.counts, model.idleSessions.length, setKind])

  const selectedItem = useMemo(() => {
    if (pickMode || !selectedKey) return null
    return model.byKey.get(selectedKey) ?? null
  }, [pickMode, selectedKey, model.byKey])

  // Visible rows for Select All in pick mode.
  const selectableItems = useMemo(() => {
    const out: OverviewWorkItem[] = []
    for (const group of model.groups) {
      if (foldedProjects[group.key]) continue
      out.push(...group.items)
    }
    if (kind === 'chat' && idleExpanded) {
      out.push(...model.idleSessions)
    }
    return out
  }, [model.groups, foldedProjects, kind, idleExpanded, model.idleSessions])

  const pickedSet = useMemo(() => new Set(pickedKeys), [pickedKeys])

  // Filtering or folding after Select all must not leave hidden targets in the batch.
  const pickedItems = useMemo(
    () => selectableItems.filter((item) => pickedSet.has(item.key)),
    [pickedSet, selectableItems],
  )
  useEffect(() => {
    if (!archivingBatch && pickedItems.length !== pickedKeys.length) {
      setPicked(pickedItems.map((item) => item.key))
    }
  }, [archivingBatch, pickedItems, pickedKeys.length, setPicked])
  const pickedStoppable = useMemo(() => pickedItems.filter((item) => item.canStop), [pickedItems])
  const visiblePicks = useRef(new Set<string>())
  useLayoutEffect(() => {
    visiblePicks.current = new Set(pickedItems.map((item) => item.key))
  }, [pickedItems])
  const clearSucceeded = (keys: readonly string[]) => {
    const ui = useOverviewUiStore.getState()
    if (!ui.pickMode || !keys.length) return
    const succeeded = new Set(keys)
    const remaining = ui.pickedKeys.filter((key) => !succeeded.has(key))
    if (remaining.length) ui.setPicked(remaining)
    else ui.exitPickMode()
  }
  const pickedArchivable = useMemo(
    () => pickedItems.filter((item) => item.canArchive),
    [pickedItems],
  )

  const rememberDoneVisit = useCallback((item: OverviewWorkItem | undefined) => {
    if (!item || (item.state !== 'done' && !item.unread)) return
    setVisitedDoneKeys((prev) => {
      if (prev.has(item.key)) return prev
      const next = new Set(prev)
      next.add(item.key)
      return next
    })
  }, [])

  const handleSelectRow = useCallback(
    (item: OverviewWorkItem) => {
      const currentKey = useOverviewUiStore.getState().selectedKey
      if (currentKey !== item.key) rememberDoneVisit(item)
      selectItem(currentKey === item.key ? null : item.key)
    },
    [selectItem, rememberDoneVisit],
  )

  const handleRequestStop = useCallback((target: OverviewWorkItem) => {
    setStopTargets([target])
  }, [])

  const rowTimeLabels = useMemo<OverviewRowTimeLabels>(() => {
    const minutesCache = new Map<number, string>()
    const hoursCache = new Map<number, string>()
    return {
      justNow: t('overview.time.justNow'),
      minutes: (count) => {
        let label = minutesCache.get(count)
        if (label === undefined) {
          label = t('overview.time.minutes', { count })
          minutesCache.set(count, label)
        }
        return label
      },
      hours: (count) => {
        let label = hoursCache.get(count)
        if (label === undefined) {
          label = t('overview.time.hours', { count })
          hoursCache.set(count, label)
        }
        return label
      },
    }
  }, [t])

  const hasFlowRows = useMemo(
    () =>
      model.groups.some(
        (group) => !foldedProjects[group.key] && group.items.some((item) => item.kind === 'flow'),
      ),
    [model.groups, foldedProjects],
  )

  const hasRoutineActions = useMemo(
    () =>
      !pickMode &&
      model.groups.some(
        (group) =>
          !foldedProjects[group.key] && group.items.some((item) => item.routine !== undefined),
      ),
    [pickMode, model.groups, foldedProjects],
  )

  const [listInnerEl, setListInnerEl] = useState<HTMLDivElement | null>(null)
  const [flowStripWidth, setFlowStripWidth] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (!listInnerEl || !hasFlowRows || typeof ResizeObserver === 'undefined') return
    const updateWidth = (contentWidth: number) => {
      // `.k-ov-row` has 12px horizontal padding on both sides (24px) and `.k-ov-strip` has 28px left margin.
      const next = Math.floor(contentWidth - 52)
      if (next > 120) {
        setFlowStripWidth((prev) => (prev === next ? prev : next))
      }
    }
    const obs = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) updateWidth(entry.contentRect.width)
    })
    obs.observe(listInnerEl)
    return () => obs.disconnect()
  }, [listInnerEl, hasFlowRows])

  const attachListInner = useCallback((el: HTMLDivElement | null) => {
    setListInnerEl(el)
    if (!el) return
    const clean = OVERVIEW_ROWS_GLIDE(el)
    return () => {
      clean?.()
      setListInnerEl(null)
    }
  }, [])

  const handleSelectStep = useCallback(
    (item: OverviewWorkItem, stepId: string) => {
      rememberDoneVisit(item)
      selectItem(item.key, stepId)
    },
    [selectItem, rememberDoneVisit],
  )

  const handleOpenInboxSender = useCallback(
    (senderKey: string) => {
      setInboxProjectFilter(null)
      useInboxUiStore.getState().selectSender(senderKey, {
        narrowOpen: true,
        showAllClear: false,
      })
      setTab('inbox')
    },
    [setTab, setInboxProjectFilter],
  )

  const handleAwayWaiting = useCallback(() => {
    setInboxProjectFilter(null)
    const firstInboxWaiting = inboxModel.waiting[0]
    const firstWorkWaiting = model.waitingItems[0]
    const firstKey = firstInboxWaiting?.key ?? firstWorkWaiting?.key ?? null
    if (firstKey) {
      const senderKey = firstInboxWaiting?.senderKey ?? firstWorkWaiting?.inboxSender?.key ?? null
      useInboxUiStore.getState().selectInboxItem(firstKey, {
        senderKey,
        narrowOpen: true,
        showAllClear: false,
      })
    } else {
      useInboxUiStore.getState().selectInboxItem(null, {
        senderKey: null,
        narrowOpen: false,
        showAllClear: false,
      })
    }
    setTab('inbox')
  }, [inboxModel.waiting, model.waitingItems, setInboxProjectFilter, setTab])

  const handleAwaySummary = useCallback(
    (summary: OverviewAwaySummaryItem) => {
      if (summary.itemKey && model.byKey.has(summary.itemKey)) {
        rememberDoneVisit(model.byKey.get(summary.itemKey))
        selectItem(summary.itemKey)
        return
      }
      handleOpenInboxSender(summary.senderKey)
    },
    [model.byKey, rememberDoneVisit, selectItem, handleOpenInboxSender],
  )

  const handleBatchArchive = async () => {
    if (archivingBatch || pickedArchivable.length === 0) return
    setArchivingBatch(true)
    try {
      const sessionIds = pickedArchivable
        .filter((item) => item.kind !== 'flow')
        .map((item) => item.id)
      const taskIds = pickedArchivable.filter((item) => item.kind === 'flow').map((item) => item.id)
      // Child sessions in the detail list are not selectable rows.
      const shown = new Map(pickedArchivable.map((item) => [item.key, item]))
      const changed: string[] = []
      await archivePickedWithUndo(sessionIds, taskIds, false, {
        keep: (kind, id) => {
          const item = shown.get(`${kind}:${id}`)
          if (!item || !visiblePicks.current.has(item.key)) return false
          if (sameOverviewRound(item)) return true
          changed.push(item.title)
          return false
        },
        archived: (sessions, tasks) =>
          clearSucceeded([
            ...sessions.map((id) => `session:${id}`),
            ...tasks.map((id) => `task:${id}`),
          ]),
      })
      if (changed.length) {
        toast(
          t('overview.toast.roundChanged', { names: changed.join(t('overview.away.sep')) }),
          undefined,
          { tone: 'warning' },
        )
      }
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      setArchivingBatch(false)
    }
  }

  const visibleFilterKinds = useMemo(
    () =>
      FILTER_ORDER.filter(
        (k) =>
          k === 'all' || model.counts[k] > 0 || (k === 'chat' && model.idleSessions.length > 0),
      ),
    [model.counts, model.idleSessions.length],
  )

  const filterLabel = (k: OverviewFilterKind): string => {
    switch (k) {
      case 'all':
        return t('overview.filters.all')
      case 'flow':
        return t('overview.filters.flow')
      case 'chat':
        return t('overview.filters.chat')
      case 'bot':
        return t('overview.filters.bot')
      case 'time':
        return t('overview.filters.time')
    }
  }

  const switchTab = (next: OverviewTab) => {
    if (next !== tab) {
      setTab(next)
    }
  }

  const activeInboxProject =
    inboxProjectFilter && inboxModel.projects.some((p) => p.key === inboxProjectFilter)
      ? inboxModel.projects.find((p) => p.key === inboxProjectFilter)!
      : null
  const activeInboxProjectLabel = activeInboxProject
    ? activeInboxProject.isNoProject
      ? t('overview.noProject')
      : (activeInboxProject.name ?? t('overview.noProject'))
    : t('inbox.filter.allProjects')

  const hasAnySelectable = selectableItems.length > 0
  const allSelected =
    selectableItems.length > 0 && selectableItems.every((item) => pickedSet.has(item.key))

  const showQuietEmpty =
    model.groups.length === 0 && !(kind === 'chat' && model.idleSessions.length > 0)
  const unread = Math.max(inboxModel.totalUnreadNewsCount, inboxBadge.unread)
  const waiting = inboxModel.totalWaitingCount
  const inboxHint =
    waiting > 0
      ? t('badge.waiting', { count: waiting })
      : unread > 0
        ? t('badge.unread', { count: unread })
        : null

  return (
    <div className="k-ov-page" data-kettu-region="overview" data-narrow={narrow ? '' : undefined}>
      <TopBar className="k-ov-top">
        <SegmentedControl<OverviewTab>
          variant="tray"
          kind="tabs"
          size="md"
          value={tab}
          onChange={switchTab}
          className="k-ov-seg app-region-no-drag"
          aria-label={t('overview.switcherLabel')}
          options={[
            { value: 'overview', label: t('overview.tabs.overview') },
            {
              value: 'inbox',
              label: (
                <span className="k-ov-seg__inbox">
                  <span>{t('overview.tabs.inbox')}</span>
                  {inboxModel.totalWaitingCount > 0 ? (
                    <span className="k-ov-seg__pill">{inboxModel.totalWaitingCount}</span>
                  ) : unread > 0 ? (
                    <i className="k-ov-dot" aria-label={t('inbox.status.unread')} />
                  ) : null}
                </span>
              ),
            },
          ]}
        />

        <span className="flex-1" />

        {tab === 'inbox' && inboxModel.totalCount > 0 && (
          <div className="k-ov-top__right app-region-no-drag">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="k-ov-pick"
                    aria-label={t('inbox.filter.ariaLabel')}
                    data-overview-inbox-project=""
                  />
                }
              >
                <span className="max-w-40 truncate" dir="auto">
                  {activeInboxProjectLabel}
                </span>
                <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setInboxProjectFilter(null)}>
                  <span className="flex-1">{t('inbox.filter.allProjects')}</span>
                  <span className="text-tertiary tabular-nums">{inboxModel.totalCount}</span>
                  {activeInboxProject === null && (
                    <span className="ml-1.5 inline-flex text-ink">
                      <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                    </span>
                  )}
                </DropdownMenuItem>
                {inboxModel.projects.map((proj) => {
                  const label = proj.isNoProject
                    ? t('overview.noProject')
                    : (proj.name ?? t('overview.noProject'))
                  const selected = activeInboxProject?.key === proj.key
                  return (
                    <DropdownMenuItem
                      key={proj.key}
                      onClick={() => setInboxProjectFilter(proj.key)}
                    >
                      <span className="flex-1 truncate" dir="auto">
                        {label}
                      </span>
                      <span className="text-tertiary tabular-nums">{proj.count}</span>
                      {selected && (
                        <span className="ml-1.5 inline-flex text-ink">
                          <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                        </span>
                      )}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {tab === 'overview' && (
          <div className="k-ov-top__right app-region-no-drag">
            {visibleFilterKinds.length > 1 && !narrow && (
              <div
                className="k-ov-kinds"
                role="tablist"
                aria-label={t('overview.filters.ariaLabel')}
              >
                {visibleFilterKinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kind === k}
                    data-overview-filter={k}
                    onClick={() => setKind(k)}
                  >
                    {filterLabel(k)}
                    <span>{model.counts[k]}</span>
                  </button>
                ))}
              </div>
            )}

            {visibleFilterKinds.length > 1 && narrow && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button type="button" className="k-ov-pick" data-overview-filter-menu="" />
                  }
                >
                  <span>{filterLabel(kind)}</span>
                  <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {visibleFilterKinds.map((k) => (
                    <DropdownMenuItem key={k} onClick={() => setKind(k)}>
                      <span className="flex-1">{filterLabel(k)}</span>
                      <span className="text-tertiary tabular-nums">{model.counts[k]}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {!pickMode && kind === 'all' && <OverviewNoticeActions hosts={model.shownHostIds} />}
            {(hasAnySelectable || pickMode) && (
              <button
                type="button"
                className="k-ov-pick"
                data-overview-pick=""
                onClick={() => (pickMode ? exitPickMode() : enterPickMode())}
              >
                {pickMode ? t('overview.actions.cancelSelect') : t('overview.actions.select')}
              </button>
            )}
          </div>
        )}
      </TopBar>

      {tab === 'inbox' ? (
        <div className="k-ov-two" data-kettu-region="overview-inbox">
          <PartBoundary>
            <OverviewInboxView model={inboxModel} narrow={narrow} />
          </PartBoundary>
        </div>
      ) : (
        <div
          className="k-ov-main"
          data-open={selectedItem ? '' : undefined}
          data-pick={pickMode ? '' : undefined}
          data-one={!model.showHost ? '' : undefined}
        >
          {!(narrow && selectedItem) && (
            <div className="k-ov-list" data-has-routine={hasRoutineActions ? '' : undefined}>
              <div ref={attachListInner} className="k-ov-in">
                {awayCard && (
                  <OverviewAwayCard
                    away={awayCard}
                    returnedAt={returnedAt ?? now}
                    selectedKey={selectedKey}
                    onHandleWaiting={handleAwayWaiting}
                    onOpenSummary={handleAwaySummary}
                    onDismiss={() => dismissAwayBatch(awayCard.batchIds)}
                  />
                )}

                {showQuietEmpty ? (
                  <div className="k-ov-empty" data-kettu-region="overview-empty">
                    <span className="k-ov-empty__icon" aria-hidden="true">
                      <Icon
                        icon={inboxHint ? InboxIcon : CheckmarkCircle02Icon}
                        size={20}
                        stroke={1.8}
                      />
                    </span>
                    <b>{inboxHint ? t('overview.tabs.inbox') : t('overview.empty.title')}</b>
                    <p>{inboxHint ?? t('overview.empty.body')}</p>
                    {model.quietProjectsCount > 0 && (
                      <small>
                        {t('overview.quietProjects', { count: model.quietProjectsCount })}
                      </small>
                    )}
                  </div>
                ) : (
                  (() => {
                    let visibleIndex = 0
                    return (
                      <>
                        {model.groups.map((group) => {
                          const shut = Boolean(foldedProjects[group.key])
                          const heading = group.isNoProject
                            ? t('overview.noProject')
                            : (group.name ?? t('overview.noProject'))
                          return (
                            <section
                              key={group.key}
                              className="k-ov-group"
                              data-shut={shut ? '' : undefined}
                              aria-label={heading}
                            >
                              <button
                                type="button"
                                className="k-ov-gh"
                                aria-expanded={!shut}
                                onClick={() => toggleProject(group.key)}
                              >
                                <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                                <b dir="auto">{heading}</b>
                                <span>{group.items.length}</span>
                                {shut && group.waitingCount > 0 && (
                                  <em>
                                    {t('overview.group.waiting', { count: group.waitingCount })}
                                  </em>
                                )}
                                {shut && group.runningCount > 0 && (
                                  <small>
                                    {t('overview.group.running', { count: group.runningCount })}
                                  </small>
                                )}
                              </button>

                              {!shut &&
                                group.items.map((item, idx) => {
                                  const picked = pickMode && pickedSet.has(item.key)
                                  const prev = idx > 0 ? group.items[idx - 1]! : null
                                  const prevHasOpenSubs =
                                    prev !== null &&
                                    Boolean(expandedSubs[prev.key]) &&
                                    prev.subsessions.length > 0
                                  const selfHasOpenSubs =
                                    Boolean(expandedSubs[item.key]) && item.subsessions.length > 0
                                  const pickPrev =
                                    picked &&
                                    prev !== null &&
                                    !prevHasOpenSubs &&
                                    pickedSet.has(prev.key)
                                  const pickNext =
                                    picked &&
                                    !selfHasOpenSubs &&
                                    idx + 1 < group.items.length &&
                                    pickedSet.has(group.items[idx + 1]!.key)
                                  const eager = visibleIndex < eagerRows
                                  visibleIndex += 1
                                  return (
                                    <OverviewRow
                                      key={item.key}
                                      item={item}
                                      eager={eager}
                                      selected={selectedItem?.key === item.key}
                                      selectedStepId={
                                        selectedItem?.key === item.key ? selectedStepId : null
                                      }
                                      pickMode={pickMode}
                                      picked={picked}
                                      pickPrev={pickPrev}
                                      pickNext={pickNext}
                                      subsExpanded={Boolean(expandedSubs[item.key])}
                                      paneOpen={selectedItem !== null}
                                      narrow={narrow}
                                      showHost={model.showHost}
                                      pcLabel={model.showHost ? hostName(item.hostId) : null}
                                      expandedFlowMode={kind === 'flow'}
                                      flowStripWidth={
                                        item.kind === 'flow' ? flowStripWidth : undefined
                                      }
                                      stopping={stoppingKeys.has(item.key)}
                                      t={t}
                                      timeText={formatOverviewRowTime(
                                        item.updatedAt,
                                        i18n.language,
                                        now,
                                        item.kind === 'time',
                                        rowTimeLabels,
                                      )}
                                      onSelect={handleSelectRow}
                                      onSelectStep={handleSelectStep}
                                      onTogglePick={togglePicked}
                                      onToggleSubs={toggleSubs}
                                      onRequestStop={handleRequestStop}
                                      onRequestDelete={setDeleteTarget}
                                    />
                                  )
                                })}
                            </section>
                          )
                        })}

                        {/* Idle ordinary sessions foldable section under Sessions filter */}
                        {kind === 'chat' && model.idleSessions.length > 0 && (
                          <section
                            className="k-ov-group k-ov-group--idle"
                            data-shut={!idleExpanded ? '' : undefined}
                            aria-label={t('overview.idleSessions')}
                          >
                            <button
                              type="button"
                              className="k-ov-gh"
                              aria-expanded={idleExpanded}
                              onClick={() => setIdleExpanded(!idleExpanded)}
                            >
                              <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
                              <b>{t('overview.idleSessions')}</b>
                              <span>{model.idleSessions.length}</span>
                            </button>
                            {idleExpanded &&
                              model.idleSessions.map((item, idx) => {
                                const picked = pickMode && pickedSet.has(item.key)
                                const prev = idx > 0 ? model.idleSessions[idx - 1]! : null
                                const prevHasOpenSubs =
                                  prev !== null &&
                                  Boolean(expandedSubs[prev.key]) &&
                                  prev.subsessions.length > 0
                                const selfHasOpenSubs =
                                  Boolean(expandedSubs[item.key]) && item.subsessions.length > 0
                                const pickPrev =
                                  picked &&
                                  prev !== null &&
                                  !prevHasOpenSubs &&
                                  pickedSet.has(prev.key)
                                const pickNext =
                                  picked &&
                                  !selfHasOpenSubs &&
                                  idx + 1 < model.idleSessions.length &&
                                  pickedSet.has(model.idleSessions[idx + 1]!.key)
                                const eager = visibleIndex < eagerRows
                                visibleIndex += 1
                                return (
                                  <OverviewRow
                                    key={item.key}
                                    item={item}
                                    eager={eager}
                                    selected={selectedItem?.key === item.key}
                                    selectedStepId={null}
                                    pickMode={pickMode}
                                    picked={picked}
                                    pickPrev={pickPrev}
                                    pickNext={pickNext}
                                    subsExpanded={Boolean(expandedSubs[item.key])}
                                    paneOpen={selectedItem !== null}
                                    narrow={narrow}
                                    showHost={model.showHost}
                                    pcLabel={model.showHost ? hostName(item.hostId) : null}
                                    expandedFlowMode={false}
                                    stopping={stoppingKeys.has(item.key)}
                                    t={t}
                                    timeText={formatOverviewRowTime(
                                      item.updatedAt,
                                      i18n.language,
                                      now,
                                      false,
                                      rowTimeLabels,
                                    )}
                                    onSelect={handleSelectRow}
                                    onSelectStep={handleSelectStep}
                                    onTogglePick={togglePicked}
                                    onToggleSubs={toggleSubs}
                                    onRequestStop={handleRequestStop}
                                    onRequestDelete={setDeleteTarget}
                                  />
                                )
                              })}
                          </section>
                        )}

                        {/* Collapsed quiet projects footer line */}
                        {kind === 'all' && model.quietProjectsCount > 0 && (
                          <div className="k-ov-rest">
                            <Icon icon={Folder01Icon} size={15} stroke={1.7} />
                            <span>
                              {t('overview.quietProjects', { count: model.quietProjectsCount })}
                            </span>
                          </div>
                        )}
                      </>
                    )
                  })()
                )}
                <HostCardSlot
                  slot="overview.card"
                  hosts={model.shownHostIds}
                  card="mt-3 rounded-xl bg-(--ov-fill)"
                />
              </div>
            </div>
          )}

          {selectedItem && (
            <OverviewDetailPane
              key={selectedItem.key}
              item={selectedItem}
              selectedStepId={selectedStepId}
              narrow={narrow}
              requests={requests}
              onSelectStep={selectStep}
              onClose={() => {
                selectItem(null)
              }}
              onOpenInboxSender={handleOpenInboxSender}
              onRequestStop={(target) => setStopTargets([target])}
            />
          )}

          {/* Floating multi-select batch bar */}
          {pickMode && (
            <div className="k-ov-bar" role="toolbar" data-kettu-region="overview-batch-bar">
              <span>
                {pickedItems.length > 0
                  ? t('overview.batch.selected', { count: pickedItems.length })
                  : t('overview.batch.hint')}
              </span>
              <button
                type="button"
                onClick={() =>
                  setPicked(allSelected ? [] : selectableItems.map((item) => item.key))
                }
              >
                {allSelected ? t('overview.batch.clearAll') : t('overview.batch.selectAll')}
              </button>
              <i aria-hidden="true" />
              <button
                type="button"
                disabled={pickedStoppable.length === 0}
                onClick={() => setStopTargets(pickedStoppable)}
              >
                <Icon icon={StopCircleIcon} size={15} stroke={1.7} />
                <span>
                  {pickedStoppable.length > 0
                    ? t('overview.batch.stopCount', { count: pickedStoppable.length })
                    : t('overview.actions.stop')}
                </span>
              </button>
              <button
                type="button"
                disabled={pickedArchivable.length === 0 || archivingBatch}
                onClick={() => void handleBatchArchive()}
              >
                <Icon icon={Archive03Icon} size={15} stroke={1.7} />
                <span>
                  {pickedArchivable.length > 0
                    ? t('overview.batch.archiveCount', { count: pickedArchivable.length })
                    : t('overview.actions.archive')}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Confirmation dialogs (single workflow stop, batch stop, delete session, delete workflow) */}
      <OverviewStopDialog
        targets={stopTargets ?? []}
        open={stopTargets !== null && stopTargets.length > 0}
        onOpenChange={(open) => !open && setStopTargets(null)}
        isPicked={pickMode ? (key) => visiblePicks.current.has(key) : undefined}
        onSettled={pickMode ? clearSucceeded : undefined}
      />

      {deleteTarget && deleteTarget.kind === 'flow' && deleteTarget.activityTask && (
        <DeleteTasksDialog
          tasks={[deleteTarget.activityTask.task]}
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          onDeleted={() => {
            if (selectedKey === deleteTarget.key) selectItem(null)
            setDeleteTarget(null)
          }}
        />
      )}

      {deleteTarget && deleteTarget.kind !== 'flow' && deleteTarget.kind !== 'time' && (
        <DeleteSessionDialog
          sessionId={deleteTarget.id}
          title={deleteTarget.title}
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          onDeleted={() => {
            if (selectedKey === deleteTarget.key) selectItem(null)
            setDeleteTarget(null)
          }}
        />
      )}
    </div>
  )
}
