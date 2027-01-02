import { useHostedTeams } from '@renderer/stores/hosted-teams'
import {
  cloneElement,
  useMemo,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react'
import type { IconSvgElement } from '@hugeicons/react'
import {
  CpuIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  SecurityCheckIcon,
  StackStarIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { TEAM_INSTANCES } from '@shared/yuyu/features'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { isOwnSidebarPage, type OwnSidebarPage, type SidebarPage } from '@shared/settings'
import { deriveSidebarMarketplaceSignal } from '@shared/marketplace-updates'
import { isHiddenSidebarPageActive, partitionSidebarPages } from '@shared/sidebar-nav-hidden'
import { newSession, resolveCurrentNewSessionDraft } from '@renderer/app/actions'
import { Icon, type AppShellProps, type ShellNavItem } from '@renderer/components/affect/app-shell'
import { useLocalMarketplaceSummary } from '@renderer/features/marketplace/hooks'
import { usePluginSidebarEntries } from '@renderer/features/plugin-pages/use-plugin-sidebar-entries'
import { lazyPart } from '@renderer/components/lazy-part'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { useRemoteDesktopAvailability } from '@renderer/features/remote-desktop/remote-desktop-availability'
import {
  runningRoutinesCount,
  strongestSignal,
  signalText,
} from '@renderer/features/routines/model'
import { useOnlineShownRoutines } from '@renderer/features/routines/window-routines'
import { useSidebarPages, type SidebarPageEntry } from '@renderer/features/slots/sidebar-slot'
import { useThemeComponent, useThemeLayout } from '@renderer/features/theme-components/hooks'
import { ThemedControl } from '@renderer/features/theme-components/themed-control'
import { useFormattedShortcut } from '@renderer/lib/shortcuts'
import { usePendingSession } from '@renderer/stores/pending-sessions'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useActiveTeamDetail, useTeamOpening } from '@renderer/stores/teams'
import {
  openMarketplace,
  openTeamDevices,
  openTeamMembers,
  openTeamModels,
  openTeamResources,
  openTeamTasks,
  useViewStore,
} from '@renderer/stores/view'
import { useTeamWorkspaceText } from '@renderer/features/team/team-i18n'
import { shownMain } from '@renderer/features/team/team-landing'
import { useTasksNav } from '@renderer/features/team/tasks/tasks-nav'
import { teamDevicesAttentionCount } from '@renderer/features/team/team-ui-model'
import {
  DraftHeld,
  MarketplaceSignalMark,
  NavDraftPill,
  NavShortcut,
  OverviewBadge,
  PluginBadgeMark,
  RemoteDesktopSignalMark,
  RoutineSignalMark,
  TightestLimit,
  TodayCost,
  TodayTokens,
} from './nav-ends'
import { HiddenPagesMenu, NavMenu } from './nav-menu'
import { arrangePages } from './sidebar-pages'

/** What stands at the end of a page's row, and what it says in words. */
type PageEnd = Pick<ShellNavItem, 'end' | 'ariaLabel'> & { detail?: string }

export interface SidebarNavModel {
  labels: Record<'newSession' | 'more', string>
  /** The stored order, with the pages it does not name yet at its end. */
  order: SidebarPage[]
  hidden: SidebarPage[]
  visiblePages: SidebarPageEntry[]
  hiddenPages: SidebarPageEntry[]
  availablePages: SidebarPageEntry[]
  active: SidebarPage | 'newSession' | null
  activeSidebarPage: SidebarPage | null
  moreActive: boolean
  /** Read with `useHasSessionDraft` by the row that marks it, so a draft renders that row alone. */
  newSessionDraftKey: string
  overviewWaiting: number
  overviewUnread: number
  routineSignal: ReturnType<typeof strongestSignal>
  routineRunningCount: number
  routines: { end: ReactNode; name: string | undefined }
  marketplaceSignal: ReturnType<typeof deriveSidebarMarketplaceSignal>
  remoteDesktop: ReturnType<typeof useRemoteDesktopAvailability>
  openPage: (page: SidebarPageEntry) => void
}

export function openLocalMarketplaceInbox(): void {
  void import('@renderer/features/marketplace/needs-inbox-store')
    .then((store) => store.openLocalMarketplaceInbox())
    .catch((error: unknown) => console.error('Could not open the marketplace inbox', error))
}

export const OverviewBadgeSource = lazyPart(() =>
  import('@renderer/features/overview/overview-model').then((m) => ({
    default: m.OverviewBadgeSource,
  })),
)

/**
 * Shared navigation state and live signals used by both the Classic sidebar list and the Activity
 * bar icon column so order, hidden pages, active highlight, and signals stay strictly in sync.
 */
export function useSidebarNavModel(): SidebarNavModel {
  const { t } = useTranslation('sidebar')
  const labels = { newSession: t('nav.newSession'), more: t('nav.more') }
  const pages = useSidebarPages()
  const routines = useRoutinesRow()
  const overviewBadge = useOverviewUiStore((s) => s.navBadge)
  const remoteDesktop = useRemoteDesktopAvailability()
  const marketplaceSummary = useLocalMarketplaceSummary()
  const marketplaceSignal = deriveSidebarMarketplaceSignal(marketplaceSummary)
  const focusedPaneId = useViewStore((s) => s.layout.focus)
  const focusedPending = usePendingSession((s) => Boolean(s.byPane[focusedPaneId]))
  const current = useViewStore((s) => {
    if (s.settings.open) return null
    if (s.main.kind === 'new') return 'newSession'
    return pages.find((page) => page.shows(s.main))?.key ?? null
  })
  const openMarketplaceSmart = () => {
    if (current !== 'marketplace') {
      if (marketplaceSummary.attentionCount > 0 || marketplaceSummary.updateCount > 0) {
        openMarketplace({ tab: 'installed' })
        return
      }
    }
    openMarketplace()
  }
  const openPage = (page: SidebarPageEntry) => {
    if (page.key === 'marketplace') openMarketplaceSmart()
    else page.open()
  }
  const routineRun = useRoutineRunShown()
  // 当聚焦 pane 正展示「正在启动会话」视图时，取消「新建会话」的高亮，提示可随时点击再开新会话。
  const resolvedCurrent = current === 'newSession' && focusedPending ? null : current
  const active = resolvedCurrent ?? (routineRun ? 'routines' : null)
  const chosen = useSettingsStore(
    useShallow((s) => ({
      stored: s.settings.appearance.sidebarOrder,
      hidden: s.settings.appearance.sidebarHidden,
    })),
  )
  const layout = useThemeLayout('sidebar.pages')
  const byKey = new Map(pages.map((page) => [page.key, page]))
  const { order, hidden } = arrangePages(chosen.stored, chosen.hidden, [...byKey.keys()], layout)
  const entries = (keys: readonly SidebarPage[]) => keys.flatMap((key) => byKey.get(key) ?? [])
  const split = partitionSidebarPages(
    order,
    hidden,
    order.filter((key) => !byKey.has(key)),
  )
  const visiblePages = entries(split.visible)
  const hiddenPages = entries(split.hidden)
  const availablePages = entries(order)
  const activeSidebarPage: SidebarPage | null = active && active !== 'newSession' ? active : null
  const moreActive = isHiddenSidebarPageActive(activeSidebarPage, split.hidden)
  const newSessionDraftKey = useCurrentNewSessionDraftKey()

  return {
    labels,
    order,
    hidden,
    visiblePages,
    hiddenPages,
    availablePages,
    active,
    activeSidebarPage,
    moreActive,
    newSessionDraftKey,
    overviewWaiting: overviewBadge.waiting,
    overviewUnread: overviewBadge.unread,
    routineSignal: routines.signal,
    routineRunningCount: routines.runningCount,
    routines: { end: routines.end, name: routines.name },
    marketplaceSignal,
    remoteDesktop,
    openPage,
  }
}

/** App Shell's row, which is a button. */
type RowButton = ReactElement<ComponentProps<'button'>>

/**
 * The sidebar's menu for App Shell: New session, then the pages Settings shows, in its order, with
 * the row the main area shows marked, and at the rows' ends New session's shortcut, Overview's
 * count of what is for the user and the Routines and Usage rows' marks.
 */
export function useSidebarNav(): Pick<AppShellProps, 'nav' | 'active' | 'onNavigate'> {
  const { t } = useTranslation('sidebar')
  const { t: tw } = useTeamWorkspaceText()
  const activeTeam = useActiveTeamDetail()
  const teamOpening = useTeamOpening(activeTeam?.summary.teamId)
  const hostedTeams = useHostedTeams()
  const tasksNav = useTasksNav(activeTeam)
  const mainKind = useViewStore((s) =>
    s.settings.open ? null : shownMain(s.main, activeTeam).kind,
  )
  const {
    labels,
    visiblePages,
    hiddenPages,
    active,
    activeSidebarPage,
    moreActive,
    newSessionDraftKey,
    overviewWaiting,
    overviewUnread,
    routines,
    marketplaceSignal,
    remoteDesktop,
    openPage,
  } = useSidebarNavModel()
  const usageEnd = useUsageEnd()
  const newSessionShortcut = useFormattedShortcut('newSession')
  const themed = useThemeComponent('sidebar.pages')
  const hover = useThemeLayout('sidebar.pages')?.hover
  /** The row as the theme draws it, or App Shell's own. */
  const draw = (
    row: ReactElement,
    {
      id,
      label,
      icon,
    }: { id: SidebarPage | 'newSession' | 'more'; label: string; icon: IconSvgElement },
    end: ReactNode,
    detail?: string,
    draft = false,
  ): ReactElement => {
    if (!themed) {
      return hover?.includes(id)
        ? cloneElement(row as RowButton, { 'data-theme-hover': '' } as ComponentProps<'button'>)
        : row
    }
    return (
      <ThemedControl
        of={themed}
        control={row as RowButton}
        data={{
          id,
          label,
          current: id === 'more' ? moreActive : active === id,
          detail,
          draft,
          shortcut: id === 'newSession' ? newSessionShortcut || undefined : undefined,
        }}
        parts={{ icon: (size = 16) => <Icon icon={icon} size={size} />, end }}
        {...(hover?.includes(id) ? { 'data-theme-hover': '' } : undefined)}
      />
    )
  }
  const ends: Record<OwnSidebarPage, PageEnd> = {
    overview: {
      end:
        overviewWaiting > 0 || overviewUnread > 0 ? (
          <OverviewBadge waiting={overviewWaiting} unread={overviewUnread} />
        ) : undefined,
      detail:
        overviewWaiting > 0
          ? t('activityBar.signals.overviewWaiting', { count: overviewWaiting })
          : overviewUnread > 0
            ? t('activityBar.signals.overviewUnread', { count: overviewUnread })
            : undefined,
    },
    artifacts: {},
    routines: { end: routines.end, ariaLabel: routines.name, detail: routines.name },
    marketplace: {
      end: marketplaceSignal ? (
        <MarketplaceSignalMark signal={marketplaceSignal} onClick={openLocalMarketplaceInbox} />
      ) : undefined,
    },
    usage: { end: usageEnd },
    remoteDesktop: {
      end: (
        <RemoteDesktopSignalMark
          liveCount={remoteDesktop.liveCount}
          pausedCount={remoteDesktop.pausedCount}
          agentCount={remoteDesktop.agentCount}
        />
      ),
    },
  }
  const pluginEntries = usePluginSidebarEntries()
  const hiddenPluginActive =
    pluginEntries.activeKey !== null &&
    pluginEntries.hidden.some((entry) => entry.key === pluginEntries.activeKey)
  const hasMore = hiddenPages.length > 0 || pluginEntries.hidden.length > 0
  const endOf = ({ key, badge }: SidebarPageEntry): PageEnd => {
    if (isOwnSidebarPage(key)) return ends[key]
    return badge === null ? {} : { end: <PluginBadgeMark badge={badge} /> }
  }
  const newSessionTooltip = (
    <>
      <span>{t('row.draftTooltip')}</span>
      {newSessionShortcut && (
        <span className="shrink-0 whitespace-pre opacity-60">{` ${newSessionShortcut}`}</span>
      )}
    </>
  )
  const newSessionEnd = (drafted: boolean) =>
    drafted ? (
      <NavDraftPill active={active === 'newSession'} />
    ) : (
      <NavShortcut formatted={newSessionShortcut} />
    )
  const moreEnd =
    hiddenPages.some((page) => page.key === 'marketplace') && marketplaceSignal ? (
      <MarketplaceSignalMark signal={marketplaceSignal} />
    ) : undefined
  const nav: ShellNavItem[] = [
    {
      id: 'newSession',
      label: labels.newSession,
      icon: PencilEdit02Icon,
      end: <DraftHeld draftKey={newSessionDraftKey}>{newSessionEnd}</DraftHeld>,
      wrap: (row) => (
        <DraftHeld draftKey={newSessionDraftKey}>
          {(drafted) => (
            <NavMenu
              row={draw(
                drafted
                  ? cloneElement(row as RowButton, {
                      'aria-label': `${labels.newSession} — ${t('row.draftTooltip')}`,
                    })
                  : row,
                { id: 'newSession', label: labels.newSession, icon: PencilEdit02Icon },
                newSessionEnd(drafted),
                drafted ? t('row.draftTooltip') : undefined,
                drafted,
              )}
              tooltip={drafted ? newSessionTooltip : undefined}
            />
          )}
        </DraftHeld>
      ),
    },
    ...visiblePages.map((page) => {
      const { key: id, icon } = page
      const label = page.title ?? page.label
      const { end, ariaLabel, detail } = endOf(page)
      return {
        id,
        label,
        icon,
        end,
        ariaLabel: ariaLabel ?? page.title,
        wrap: (row: ReactElement) => (
          <NavMenu
            row={draw(row, { id, label, icon }, end, detail)}
            page={page}
            tooltip={page.hostLabel ? label : undefined}
          />
        ),
      }
    }),
    ...(hasMore
      ? [
          {
            id: 'more',
            label: labels.more,
            icon: MoreHorizontalIcon,
            ariaLabel: t('nav.moreAria'),
            noNavigate: true,
            end: moreEnd,
            wrap: (row: ReactElement) => (
              <HiddenPagesMenu
                row={draw(
                  row,
                  { id: 'more', label: labels.more, icon: MoreHorizontalIcon },
                  moreEnd,
                )}
                pages={hiddenPages}
                activePage={activeSidebarPage}
                marketplaceSignal={marketplaceSignal}
                onOpen={openPage}
                pluginPages={pluginEntries.hidden}
                activePluginKey={pluginEntries.activeKey}
                pluginHostId={pluginEntries.hostId}
              />
            ),
          },
        ]
      : []),
  ]
  if ((TEAM_INSTANCES || hostedTeams !== undefined) && activeTeam) {
    const teamId = activeTeam.summary.teamId
    const membersLabel = tw('teamWorkspace.nav.members')
    const resourcesLabel = tw('teamWorkspace.nav.resources')
    const modelsLabel =
      tasksNav && window.kettu?.teamTasks ? tw('teamWorkspace.models.title') : null
    const devicesLabel = tw('teamWorkspace.nav.devices')
    const pendingApprovals = activeTeam.summary.pendingApprovalsCount
    const deviceAttention = teamDevicesAttentionCount(activeTeam)
    const teamNav: ShellNavItem[] = [
      ...(tasksNav ? [tasksNav] : []),
      // Someone who is out of the team has nothing left there but the page that says so.
      ...(activeTeam.summary.myDeviceStatus === 'removed'
        ? []
        : [
            {
              label: membersLabel,
              icon: UserGroupIcon,
              end: pendingApprovals > 0 ? <OverviewBadge waiting={pendingApprovals} /> : undefined,
            },
            { label: resourcesLabel, icon: StackStarIcon },
            ...(modelsLabel ? [{ label: modelsLabel, icon: CpuIcon }] : []),
          ]),
      {
        label: devicesLabel,
        icon: SecurityCheckIcon,
        end: deviceAttention > 0 ? <OverviewBadge waiting={deviceAttention} /> : undefined,
      },
    ]
    const teamActive =
      mainKind === 'team-members'
        ? membersLabel
        : mainKind === 'team-resources'
          ? resourcesLabel
          : mainKind === 'team-models'
            ? (modelsLabel ?? undefined)
            : mainKind === 'team-devices'
              ? devicesLabel
              : mainKind === 'team-tasks'
                ? tasksNav?.label
                : undefined
    return {
      // What is waiting in a team is not known before something of it was read.
      nav: teamOpening ? teamNav.map((item) => ({ ...item, end: undefined })) : teamNav,
      active: teamActive,
      onNavigate: (label) => {
        if (label === tasksNav?.label) return openTeamTasks(teamId)
        if (label === membersLabel) return openTeamMembers(teamId)
        if (label === resourcesLabel) return openTeamResources(teamId)
        if (label === modelsLabel) return openTeamModels(teamId)
        if (label === devicesLabel) return openTeamDevices(teamId)
      },
    }
  }

  return {
    nav,
    active: moreActive || hiddenPluginActive ? 'more' : (active ?? undefined),
    onNavigate: (id) => {
      if (id === 'newSession') return newSession()
      const page = visiblePages.find(({ key }) => key === id)
      if (page) openPage(page)
    },
  }
}

/** Reactive draft key matching `currentNewSessionDraft()` for the global New session nav row. */
function useCurrentNewSessionDraftKey(): string {
  const { main, newSessionDraft, projectPath } = useViewStore(
    useShallow((s) => ({
      main: s.main.kind === 'new' ? s.main : null,
      newSessionDraft: s.newSessionDraft,
      projectPath: s.projectPath,
    })),
  )
  const projects = useProjectsStore((s) => s.projects)
  return useMemo(
    () => resolveCurrentNewSessionDraft({ main, newSessionDraft, projectPath }, projects),
    [main, newSessionDraft, projectPath, projects],
  )
}

/** Whether the main area shows a session a routine ran, which the Routines row stands for. */
function useRoutineRunShown(): boolean {
  const id = useViewStore((s) =>
    s.main.kind === 'session' && !s.settings.open ? s.main.sessionId : null,
  )
  return useSessionsStore((s) => (id ? s.byId[id]?.origin === 'routine' : false))
}

/** 侧边栏「定时任务」导航行尾部标：聚合展示当前可见主机的运行态圆点/计数与最高优先级状态。 */
function useRoutinesRow(): {
  end: ReactNode
  name: string | undefined
  signal: ReturnType<typeof strongestSignal>
  runningCount: number
} {
  const { t: tr } = useTranslation('routines')
  const routines = useOnlineShownRoutines()
  const signal = strongestSignal(routines)
  const runningCount = runningRoutinesCount(routines)
  if (!signal) return { end: undefined, name: undefined, signal: null, runningCount }
  const detail =
    runningCount > 0 && signal.kind !== 'running'
      ? tr('signal.withRunning', {
          signal: signalText(signal),
          running: tr('signal.running', { count: runningCount }),
        })
      : signalText(signal)
  return {
    end: <RoutineSignalMark signal={signal} runningCount={runningCount} />,
    name: tr('signal.name', { signal: detail }),
    signal,
    runningCount,
  }
}

/** The Usage row's end: today's tokens, cost or plan limit, as Settings chooses. */
function useUsageEnd(): ReactNode {
  const end = useSettingsStore((s) => s.settings.usage.sidebar)
  return end === 'today' ? (
    <TodayTokens />
  ) : end === 'cost' ? (
    <TodayCost />
  ) : end === 'limit' ? (
    <TightestLimit />
  ) : undefined
}
