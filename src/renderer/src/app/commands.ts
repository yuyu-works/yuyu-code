import { snoozeFromNotification } from '@renderer/features/reminders/notices'
import { completeReminder } from '@renderer/stores/reminders'
import { useEffect } from 'react'
import type { ArtifactSummary } from '@shared/artifacts'
import {
  createDeepLinkNavigationCoordinator,
  type DeepLinkFailureReason,
  type DeepLinkNavigationCommand,
} from '@shared/deep-link-navigation'
import type { AppCommand } from '@shared/ipc'
import { matchesExpiryAgent } from '@shared/subscription-expiry'
import { HOSTED_TEAMS, TEAM_INSTANCES } from '@shared/yuyu/features'
import { emitAppEvent, onAppEvent } from '@renderer/app/events'
import { landingPlace } from '@renderer/features/artifacts/change-walk'
import { readPlaceOutline } from '@renderer/features/artifacts/place-outline'
import { hasUsableBotSession } from '@renderer/features/bots/bot-tasks'
import { openBotChat, openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { runGitMenuAction } from '@renderer/features/git/git-menu'
import {
  openComputerSettings,
  openHostSettingsItem,
} from '@renderer/features/settings/host-sections'
import { setUsageHostFilter, setUsageView } from '@renderer/stores/usage'
import { eventToast, toast } from '@renderer/components/ui/toast'
import { askRemoveDevice } from '@renderer/features/settings/device-remove'
import { openProviderForm } from '@renderer/features/settings/providers/open-provider-form' // yuyu: ours
import { openMarketplaceLink } from '@renderer/features/marketplace/open-link'
import {
  openInboxItem,
  openInboxRequest,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import { pickNoticeSide } from '@renderer/features/side-window/side-actions'
import { toggleActiveSidePanel } from '@renderer/features/shell/open-surfaces'
import { openUpdatesFromCommand } from '@renderer/features/updates/open-updates'
import { recordAction, watchNavigation } from '@renderer/lib/action-log'
import { hostOfSessionKey, rawSessionId, sessionKey } from '@shared/session-keys'
import { botHost, hostAt, sessionHost } from '@renderer/lib/host'
import { hostOfPath, hostPath, onHost } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { multiHost } from '@renderer/lib/platform'
import {
  hostSupportsArchivedLazy,
  hydrateSessionSummaryResult,
} from '@renderer/stores/archived-sessions'
import { landArtifact } from '@renderer/stores/artifact-walk'
import {
  artifactListShown,
  refreshAllArtifacts,
  useArtifactsStore,
} from '@renderer/stores/artifacts'
import { openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { useConnectionStore } from '@renderer/stores/connection'
import { openPlacedLine } from '@renderer/features/slots/placed-line'
import { confirmDebugRestart } from '@renderer/stores/debug'
import { isHostOnline, loadHosts, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { showQuitHint } from '@renderer/stores/quit-hint'
import { openReport } from '@renderer/stores/report'
import { revealMessage } from '@renderer/stores/reveal'
import { queueScreenHandover } from '@renderer/stores/screen-windows-init'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { checkForUpdates } from '@renderer/stores/updates'
import { showZoomHint } from '@renderer/stores/zoom-hint'
import {
  MAIN_ARTIFACT_PANEL,
  THIS_COMPUTER,
  openArtifact,
  openArtifacts,
  openBot,
  openMarketplace,
  openNewSession,
  openRemoteDesktop,
  openRoutines,
  openSession,
  openSettings,
  openSettingsRow,
  openTask,
  openTeamInvite,
  openTeamServerAdd,
  openUsage,
  placeOf,
  toggleSidebar,
  useViewStore,
  type SettingsSection,
} from '@renderer/stores/view'
import { sharedWebglPolicy } from '@renderer/features/terminal/webgl-policy'
import { newSession, newSessionNoProject, openProjectDialog } from './actions'
import { takeAreaCaptures } from './area-capture'
import { setWindowHidden } from './bootstrap'
import { closeCurrent } from './close'
import { navigateHistory, toggleHistory } from './history'
import { hostListed, hostListsFailed, subscribeHostLists } from './host-sessions'
import { isAutomaticNavigation } from './navigation-context'
import { layerOpen, popupOpen } from './shortcuts'

async function openSubscription(
  command: Extract<AppCommand, { kind: 'open-subscription' }>,
  current: () => boolean,
): Promise<void> {
  const { hostId, agentId, group } = command
  const host = hostId ?? null
  if (agentId && group) {
    // Settings falls back to this computer if a remote host disconnects. Never pass it a
    // stale agent id: another computer can have an unrelated profile with the same id.
    const online = () =>
      host === null ||
      isHostOnline(otherHosts(useHostsStore.getState()).find((h) => h.id === host)?.connection)
    if (!online()) return openComputerSettings(host)
    try {
      const agents = await hostAt(host, 'agents.list', undefined)
      if (!current()) return
      if (!online()) return openComputerSettings(host)
      if (matchesExpiryAgent(agents, agentId, group)) {
        return openHostSettingsItem(host, 'agents', agentId, { fromSubscription: true })
      }
    } catch {
      if (!current()) return
      if (host !== null && !online()) return openComputerSettings(host)
    }
  }
  setUsageHostFilter(hostId === undefined ? null : (hostId ?? THIS_COMPUTER))
  setUsageView('quota')
  openUsage()
}

function deepLinkFailureToastKey(reason: DeepLinkFailureReason) {
  switch (reason) {
    case 'session_not_found':
      return 'common:deepLink.sessionNotFound' as const
    case 'session_ambiguous':
      return 'common:deepLink.sessionAmbiguous' as const
    case 'artifact_not_found':
      return 'common:deepLink.artifactNotFound' as const
    case 'request_not_found':
      return 'common:deepLink.requestNotFound' as const
    case 'project_not_found':
      return 'common:deepLink.projectNotFound' as const
    case 'project_archived':
      return 'common:deepLink.projectArchived' as const
    case 'project_ambiguous':
      return 'common:deepLink.projectAmbiguous' as const
    case 'host_unpaired':
      return 'common:deepLink.hostUnpaired' as const
    case 'host_offline':
      return 'common:deepLink.hostOffline' as const
    case 'host_unavailable':
      return 'common:deepLink.hostUnavailable' as const
    case 'hosts_read_failed':
      return 'settings:hosts.readFailed' as const
    case 'load_failed':
      return 'common:deepLink.loadFailed' as const
    case 'timed_out':
      return 'common:deepLink.timedOut' as const
  }
}

function viewNavigationKey(state: ReturnType<typeof useViewStore.getState>): string {
  const place = placeOf(state)
  const newProject = place.kind === 'new' ? state.projectPath : null
  return JSON.stringify([place, newProject, state.layout.focus])
}

const HOSTS_RETRY_TIMEOUT_MS = 5_000

/**
 * Triggers a paired-computers reload and waits until `hostsReadFailed` clears in `useHostsStore`
 * (or the bounded timeout expires) before running `onReady`. Cancels and cleans up timers and
 * subscriptions if the user switches views or the returned cancel handle is called.
 */
function waitForHostsRetry(onReady: () => void, timeoutMs = HOSTS_RETRY_TIMEOUT_MS): () => void {
  let settled = false
  let lastNavKey = viewNavigationKey(useViewStore.getState())
  let timer: ReturnType<typeof setTimeout> | null = null
  const unsubscribers: Array<() => void> = []

  const cleanup = (): void => {
    if (settled) return
    settled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    for (const unsubscribe of unsubscribers) unsubscribe()
    unsubscribers.length = 0
  }

  const ready = (): void => {
    if (settled) return
    cleanup()
    onReady()
  }

  const isCleared = (): boolean => useHostsStore.getState().status?.hostsReadFailed !== true

  if (isCleared()) {
    ready()
    return cleanup
  }

  unsubscribers.push(
    useHostsStore.subscribe(() => {
      if (isCleared()) ready()
    }),
    useInboxUiStore.subscribe((state, previous) => {
      // Picking another summary can leave the window on the same page.
      if (state.pendingMessage && state.pendingMessage !== previous.pendingMessage) {
        cleanup()
      }
    }),
    useViewStore.subscribe((state) => {
      const nextNavKey = viewNavigationKey(state)
      if (nextNavKey === lastNavKey) return
      lastNavKey = nextNavKey
      if (isAutomaticNavigation()) return
      cleanup()
    }),
  )

  timer = setTimeout(() => {
    timer = null
    ready()
  }, timeoutMs)

  void window.kettu.hosts.retry().then(
    () => (!settled ? loadHosts() : undefined),
    () => (!settled ? loadHosts() : undefined),
  )

  return cleanup
}

/** Records where the window goes, for the log. */
export function useActionLog(): void {
  useEffect(() => watchNavigation(), [])
}

/** Commands from main: the app menu, deep links and notification clicks. */
export function useAppCommands(): void {
  useEffect(() => {
    let disposed = false
    let lastCommand: DeepLinkNavigationCommand | null = null
    let cancelHostsRetry: (() => void) | null = null
    let stopWatching: (() => void) | null = null

    const stopHostsRetry = (): void => {
      if (!cancelHostsRetry) return
      const stop = cancelHostsRetry
      cancelHostsRetry = null
      stop()
    }

    const detachWatchers = (): void => {
      if (!stopWatching) return
      const stop = stopWatching
      stopWatching = null
      stop()
    }

    const attachWatchers = (watchArtifacts: boolean): void => {
      if (stopWatching) return
      let lastNavKey = viewNavigationKey(useViewStore.getState())
      const onHydrationUpdate = (): void => coordinator.notify()
      const unsubscribers = [
        useSessionsStore.subscribe(onHydrationUpdate),
        useProjectsStore.subscribe(onHydrationUpdate),
        useArtifactsStore.subscribe(onHydrationUpdate),
        useBotsStore.subscribe(onHydrationUpdate),
        useHostsStore.subscribe(onHydrationUpdate),
        useTasksStore.subscribe(onHydrationUpdate),
        useConnectionStore.subscribe(onHydrationUpdate),
        subscribeHostLists(onHydrationUpdate),
        useInboxUiStore.subscribe((state, previous) => {
          // Picking another summary can leave the window on the same page.
          if (state.pendingMessage && state.pendingMessage !== previous.pendingMessage) {
            coordinator.cancel()
          }
        }),
        useViewStore.subscribe((state) => {
          const nextNavKey = viewNavigationKey(state)
          if (nextNavKey === lastNavKey) return
          lastNavKey = nextNavKey
          if (isAutomaticNavigation()) return
          coordinator.cancel()
        }),
      ]
      // Also read lists for hosts that connect after the initial refresh.
      if (watchArtifacts) {
        artifactListShown(true)
        unsubscribers.push(() => artifactListShown(false))
      }
      stopWatching = () => {
        for (const unsubscribe of unsubscribers) unsubscribe()
      }
    }

    const coordinator = createDeepLinkNavigationCoordinator({
      getSnapshot() {
        const sessions = useSessionsStore.getState()
        const projects = useProjectsStore.getState()
        const artifacts = useArtifactsStore.getState()
        const bots = useBotsStore.getState()
        const tasks = useTasksStore.getState()
        const hosts = useHostsStore.getState()
        const connection = useConnectionStore.getState().agentHost
        const artifactsById: Record<string, ArtifactSummary> = {}
        for (const item of artifacts.list ?? []) artifactsById[item.id] = item
        for (const item of artifacts.deleted ?? []) {
          if (!(item.id in artifactsById)) artifactsById[item.id] = item
        }
        return {
          sessionsById: sessions.byId,
          sessionsLoaded: sessions.loaded,
          sessionsError: sessions.error,
          projects: projects.projects,
          projectsLoaded: projects.loaded,
          projectsError: projects.error,
          artifactsById,
          hiddenArtifactIds: artifacts.hidden,
          artifactsLoaded: artifacts.list !== null && artifacts.deleted !== null,
          artifactsError: artifacts.error,
          requestsById: bots.requestsById,
          botsLoaded: bots.loaded,
          botsError: bots.error,
          taskIds: tasks.summaries,
          tasksLoaded: tasks.loaded,
          tasksError: tasks.error,
          localHostFailed: connection === 'failed' || connection === 'revoked',
          remoteHostsDisabled: !multiHost,
          selfHostId: hosts.status?.self.hostId ?? null,
          remoteHosts: hosts.status?.hosts ?? null,
          remoteHostsKeyFailed: hosts.status?.keyFailed === true,
          remoteHostsReadFailed: hosts.status?.hostsReadFailed === true,
          isRemoteHostListed: hostListed,
          isRemoteHostListsFailed: hostListsFailed,
          isRemoteHostArtifactsRead: (hostId) => artifacts.hostsRead.includes(hostId),
          isRemoteHostArtifactsFailed: (hostId) => artifacts.hostsFailed.includes(hostId),
          isRemoteHostBotsLoaded: (hostId) => hostId in bots.loadedHosts,
          isRemoteHostBotsFailed: (hostId) => hostId in bots.remoteErrors,
          isRemoteHostTasksSettled: (hostId) => Boolean(tasks.remoteSettled[hostId]),
          isRemoteHostTasksFailed: (hostId) => hostId in tasks.remoteErrors,
          canHydrateSession: hostSupportsArchivedLazy,
        }
      },
      projectPathHelpers: { hostOfPath, rawPath: hostPath },
      sessionHostOf: (item) => sessionHost(item.id) ?? hostOfPath(item.projectPath),
      knownSessionHost: sessionHost,
      requestHostsOf: (request) => [botHost(request.botId), request.targetHostId],
      hydrateSession: async (sessionId, hostId) => {
        const result = await hydrateSessionSummaryResult(sessionId, hostId, {
          includeFamily: true,
          force: true,
        })
        if (result.status === 'found') return { status: 'found', summary: result.summary }
        if (result.status === 'not_found') return { status: 'not_found' }
        return { status: 'error' }
      },
      hydrateArtifact: async (artifactId) => {
        await refreshAllArtifacts()
        const artifacts = useArtifactsStore.getState()
        if (artifacts.hidden.has(artifactId)) return { status: 'not_found' }
        const found =
          artifacts.list?.find((a) => a.id === artifactId) ??
          artifacts.deleted?.find((a) => a.id === artifactId) ??
          null
        if (found) return { status: 'found', artifact: found }
        if (artifacts.error !== null || artifacts.hostsFailed.length > 0) return { status: 'error' }
        return { status: 'not_found' }
      },
      onPendingChange(pending, command) {
        if (pending) attachWatchers(command?.kind === 'open-artifact')
        else detachWatchers()
      },
      onResolve(resolution) {
        switch (resolution.kind) {
          case 'open-session': {
            const { summary, entryId, sideSessionId } = resolution
            if (summary.origin === 'bot_main' && !summary.archivedAt && summary.bot?.botId) {
              openBotChat(summary.bot.botId, summary.id, entryId)
              return
            }
            openSession(summary.id, summary.projectPath)
            if (sideSessionId) pickNoticeSide(summary.id, sideSessionId)
            if (entryId) {
              revealMessage({ sessionId: summary.id, entryId, pos: null })
              requestAnimationFrame(() =>
                emitAppEvent({ kind: 'reveal-entry', sessionId: summary.id, entryId }),
              )
            }
            return
          }
          case 'open-project':
            if (resolution.session) {
              openSession(resolution.session.id, resolution.session.projectPath)
            } else {
              openNewSession(
                resolution.project.path,
                null,
                false,
                hostOfPath(resolution.project.path),
              )
            }
            return
          case 'open-artifact': {
            const { artifact, place } = resolution
            openArtifact(artifact.id)
            if (place) {
              if (place.kind === 'slide' && place.slug !== null) {
                void readPlaceOutline(artifact.id, artifact.version, 'slides').then((read) =>
                  landArtifact(MAIN_ARTIFACT_PANEL, artifact.id, 'link', {
                    place: landingPlace(place, read),
                  }),
                )
              } else {
                landArtifact(MAIN_ARTIFACT_PANEL, artifact.id, 'link', { place })
              }
            }
            return
          }
          case 'open-request': {
            const { request, session } = resolution
            if (session) {
              openSessionHome(session)
            } else if (request.sessionId && hasUsableBotSession(request)) {
              openSession(
                request.sessionId,
                onHost(request.targetHostId, hostPath(request.projectPath)),
              )
            } else {
              openBot(request.botId)
              openBotTask(request.botId, 'request', request.id, { highlight: true })
            }
            return
          }
          case 'open-task':
            openTask(resolution.taskId)
            return
          case 'failed':
            if (resolution.notify) {
              const retryCommand = resolution.reason === 'hosts_read_failed' ? lastCommand : null
              let clicked = false
              const action = retryCommand
                ? {
                    label: i18n.t('settings:hosts.recovery.retry'),
                    onClick: () => {
                      if (clicked || disposed) return
                      clicked = true
                      startHostsRetry(retryCommand)
                    },
                  }
                : undefined
              toast(i18n.t(deepLinkFailureToastKey(resolution.reason)), action, {
                tone: 'warning',
              })
            }
            return
        }
      },
    })

    const cancelNavigation = (): void => {
      stopHostsRetry()
      coordinator.cancel()
    }

    const submitNavigation = (command: DeepLinkNavigationCommand): void => {
      stopHostsRetry()
      lastCommand = command
      coordinator.submit(command)
    }

    const startHostsRetry = (command: DeepLinkNavigationCommand): void => {
      stopHostsRetry()
      let active = true
      const cancel = waitForHostsRetry(() => {
        active = false
        if (cancelHostsRetry === cancel) cancelHostsRetry = null
        submitNavigation(command)
      })
      cancelHostsRetry = active ? cancel : null
    }

    const commandHostId = (hostId?: string | null): string | null => {
      if (!hostId || hostId === 'self' || hostId === 'local') return null
      return hostId === useHostsStore.getState().status?.self.hostId ? null : hostId
    }

    const commandSessionId = (sessionId: string, hostId?: string | null): string => {
      const effectiveHost = commandHostId(hostId)
      if (effectiveHost === null) return rawSessionId(sessionId)
      const scoped = sessionKey(effectiveHost, sessionId)
      return useSessionsStore.getState().byId[scoped] ? scoped : sessionId
    }

    // A notification with no host names this computer, even when a remote session has the same ID.
    const openNoticeSession = (sessionId: string, hostId?: string, sideSessionId?: string) => {
      submitNavigation({
        kind: 'open-session',
        sessionId: rawSessionId(sessionId),
        hostId: hostId ?? hostOfSessionKey(sessionId) ?? 'self',
        ...(sideSessionId ? { sideSessionId } : {}),
      })
    }
    const stopNoticeSessions = onAppEvent((event) => {
      if (event.kind === 'open-notice-session') {
        openNoticeSession(event.sessionId, event.hostId, event.sideSessionId)
      }
    })

    let subscriptionClick = 0
    const stopCommands = window.kettu.app.onCommand((command) => {
      if (command.kind.startsWith('open-') && command.kind !== 'open-subscription')
        subscriptionClick++
      recordAction(`command.${command.kind}`)
      switch (command.kind) {
        case 'open-project':
          void openProjectDialog()
          break
        case 'new-session':
          cancelNavigation()
          newSession()
          break
        case 'new-session-no-project':
          cancelNavigation()
          newSessionNoProject()
          break
        case 'open-settings':
          cancelNavigation()
          if (command.section && command.row) {
            openSettingsRow(command.section as SettingsSection, null, command.row)
          } else {
            openSettings((command.section as SettingsSection | undefined) ?? null)
          }
          if (command.section === 'about') void checkForUpdates()
          break
        case 'remove-device':
          cancelNavigation()
          askRemoveDevice(null, command.deviceId)
          break
        case 'toggle-sidebar':
          toggleSidebar()
          break
        case 'toggle-side-panel':
          toggleActiveSidePanel()
          break
        case 'git':
          runGitMenuAction(command.action)
          break
        case 'open-session':
          submitNavigation(
            command.sideSessionId && !command.hostId ? { ...command, hostId: 'self' } : command,
          )
          if (command.reminderId) {
            const { reminderId: id } = command
            const sessionId = commandSessionId(command.sessionId, command.hostId)
            void completeReminder({ sessionId, id }, 'opened').catch(() => {})
          }
          break
        case 'snooze-reminder':
          cancelNavigation()
          snoozeFromNotification(commandSessionId(command.sessionId, command.hostId), command.title)
          break
        case 'open-project-target':
          submitNavigation(command)
          break
        case 'open-artifact':
          submitNavigation(command)
          break
        case 'open-request':
          submitNavigation(command)
          break
        case 'open-overview-request': {
          cancelNavigation()
          const hostId = commandHostId(command.hostId ?? hostOfSessionKey(command.sessionId))
          const sessionId = commandSessionId(command.sessionId, hostId)
          const summary = useSessionsStore.getState().byId[sessionId]
          if (!summary || hostOfSession(summary) !== hostId) {
            // The island can get ahead of the window's session list. Never open a namesake.
            submitNavigation({
              kind: 'open-session',
              hostId: hostId ?? 'self',
              sessionId: rawSessionId(command.sessionId),
              entryId: command.entryId,
            })
            break
          }
          openInboxRequest(sessionId, command.entryId, Boolean(command.enlarge))
          break
        }
        case 'open-inbox-item':
          cancelNavigation()
          if (
            !openInboxItem(command.itemId, command.hostId ?? null, command.sessionId) &&
            command.sessionId
          ) {
            openNoticeSession(command.sessionId, command.hostId)
          }
          break
        case 'open-routines':
          cancelNavigation()
          openRoutines()
          break
        case 'open-subscription': {
          const open = () => {
            cancelNavigation()
            const click = ++subscriptionClick
            const place = viewNavigationKey(useViewStore.getState())
            void openSubscription(
              command,
              () =>
                click === subscriptionClick && place === viewNavigationKey(useViewStore.getState()),
            )
          }
          if (command.notice) {
            eventToast(
              { title: command.notice.title, description: command.notice.body },
              { label: i18n.t('shell:turnNotice.open'), onClick: open },
            )
          } else open()
          break
        }
        case 'open-usage':
          cancelNavigation()
          setUsageView('quota')
          openUsage()
          break
        case 'open-artifacts':
          cancelNavigation()
          openArtifacts()
          break
        case 'open-team-server-add':
          cancelNavigation()
          if (TEAM_INSTANCES) openTeamServerAdd({ initialUrl: command.initialUrl })
          break
        case 'open-team-invite':
          cancelNavigation()
          if (TEAM_INSTANCES || (HOSTED_TEAMS && command.initialLink))
            openTeamInvite(command.initialLink)
          break
        case 'open-plugin-line':
          cancelNavigation()
          void openPlacedLine(command.entry, command.item)
          break
        case 'open-marketplace':
          cancelNavigation()
          openMarketplace()
          break
        case 'marketplace-link-invalid':
          toast(i18n.t('marketplace:share.invalidLink'), undefined, { tone: 'warning' })
          break
        case 'open-marketplace-listing':
          cancelNavigation()
          openMarketplaceLink(command.address)
          break
        case 'open-updates':
          cancelNavigation()
          openUpdatesFromCommand()
          break
        case 'open-task':
          submitNavigation(command)
          break
        case 'open-remote-desktop':
          cancelNavigation()
          openRemoteDesktop(command.hostId, undefined, { showMain: true })
          break
        case 'show-screen':
          cancelNavigation()
          queueScreenHandover(command.handover)
          break
        case 'go-back':
        case 'go-forward':
          // Windows can send the side button separately, even before the page sees its mouseup.
          if (command.appCommand && document.querySelector('canvas[data-remote-control]:hover'))
            break
          if (!popupOpen()) {
            cancelNavigation()
            navigateHistory(command.kind === 'go-back' ? 'back' : 'forward', 'command')
          }
          break
        case 'show-history':
          toggleHistory(layerOpen())
          break
        case 'close':
          cancelNavigation()
          if (!closeCurrent(command.browser)) window.kettu.app.closeWindow()
          break
        case 'quit-hint':
          showQuitHint(command.countdown)
          break
        case 'zoom-hint':
          showZoomHint(command.zoom)
          break
        case 'confirm-debug-restart':
          confirmDebugRestart()
          break
        case 'window-hidden':
          setWindowHidden(true, command.blurredOnly ? { blurredOnly: true } : undefined)
          break
        case 'window-shown':
          setWindowHidden(false)
          break
        case 'gpu-crashed':
          sharedWebglPolicy.disableForSession('gpu-process-crashed')
          break
        case 'import-provider':
          cancelNavigation()
          openProviderForm(command.draft) // yuyu: on this computer, where the form is
          break
        case 'import-provider-invalid': {
          const key =
            command.reason === 'invalid_endpoint'
              ? 'settings:providers.add.importLink.errorEndpoint'
              : command.reason === 'missing_target'
                ? 'settings:providers.add.importLink.errorMissingTarget'
                : command.reason === 'too_long'
                  ? 'settings:providers.add.importLink.errorTooLong'
                  : 'settings:providers.add.importLink.errorInvalid'
          toast(i18n.t(key), undefined, { tone: 'warning' })
          break
        }
        case 'area-captured':
          void takeAreaCaptures()
          break
        case 'report-problem':
          void openReport(
            command.span
              ? {
                  origin: command.perf ? 'perf' : 'recording',
                  range: { kind: 'span', ...command.span },
                  extras: command.perf ? [] : ['verbose'],
                }
              : {},
          )
          break
      }
    })

    return () => {
      disposed = true
      subscriptionClick++
      stopHostsRetry()
      stopCommands()
      stopNoticeSessions()
      coordinator.dispose()
      detachWatchers()
    }
  }, [])
}
