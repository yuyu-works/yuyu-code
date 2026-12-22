import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Add01Icon,
  Building03Icon,
  Layers01Icon,
  Link01Icon,
  PlusSignIcon,
  ServerStack01Icon,
  Settings02Icon,
  UnfoldMoreIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { workspaceFilterOf } from '@shared/host-workspaces'
import { OFFICIAL_INSTANCE_ID, type SavedInstanceRecord } from '@shared/instances'
import { TEAM_INSTANCES } from '@shared/yuyu/features'
import { listed } from '@shared/session-groups'
import { Icon, MenuList, Popover, type MenuItem } from '@renderer/components/affect/app-shell'
import { connectionText, routeName } from '@renderer/features/settings/host-text'
import {
  openHostWorkspacesSettings,
  openNewHostWorkspaceSettings,
} from '@renderer/features/settings/host-workspaces-nav'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
import {
  useTeamText,
  useTeamWorkspaceText,
  type TeamTranslate,
  type TeamWorkspaceTranslate,
} from '@renderer/features/team/team-i18n'
import { openTeam } from '@renderer/features/team/team-landing'
import { teamSwitcherStatusKind } from '@renderer/features/team/team-ui-model'
import {
  resolveServerDisplayStatus,
  teamStatusText,
} from '@renderer/features/team/team-status-format'
import { mediumAgo } from '@renderer/lib/format'
import { formatShortcut, isHosted, isMod, isWeb, platform } from '@renderer/lib/platform'
import { useClock, useNow } from '@renderer/lib/use-now'
import { switchHost } from '@renderer/stores/host-switch'
import { useHostsStore, useOtherHosts, type OtherHost } from '@renderer/stores/hosts'
import {
  selectActiveCompanyInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import { selectActiveTeam, useTeamsStore } from '@renderer/stores/teams'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  ONLINE_HOSTS,
  openNewSession,
  openSettings,
  openTeamCreate,
  openTeamInvite,
  openTeamServerAdd,
  THIS_COMPUTER,
  useViewStore,
} from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
import {
  buildDesktopHostMenuPlan,
  resolveDesktopSwitcherState,
  resolveHostedHostBadge,
  resolveHostShortcutChoice,
  resolveHostSwitcherMode,
  type HostDotState,
  type HostNoteKind,
} from './host-switcher-model'
import { useThisComputerName } from './use-account'

function useComputerOffline(): boolean {
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  )
  useEffect(() => {
    const onOnline = () => setOffline(false)
    const onOffline = () => setOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])
  return offline
}

/**
 * Top sidebar switcher for computers, company servers, and team invites (shared desktop & web).
 */
export function HostSwitcher() {
  const hasInstancesApi = TEAM_INSTANCES && Boolean(window.kettu?.instances)
  const mode = resolveHostSwitcherMode({ isWeb, isHosted, otherHostCount: 0 })
  if (isWeb) {
    if (hasInstancesApi) return <WebSpaceSwitcher />
    if (mode === 'hidden') return null
    return <HostedHostBadge />
  }
  return <DesktopHostSwitcher />
}

/** Web switcher: shows connected host plus company servers and invite/add actions. */
function WebSpaceSwitcher() {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const { t: ty } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const webHost = useWebHostStore((s) => s.host)
  const fallbackName = useThisComputerName()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const teamsSnapshot = useTeamsStore((s) => s.snapshot)
  const activeTeam = teamsSnapshot?.activeTeamId
    ? (teamsSnapshot.teams.find((item) => item.teamId === teamsSnapshot.activeTeamId) ?? null)
    : null
  const activeCompany = selectActiveCompanyInstance(snapshot)
  const allowPersonalSpace = snapshot?.effectivePolicy.allowPersonalSpace ?? true
  const statusText = useClock((now) => (webHost ? connectionText(ts, webHost, now) : ''))
  const computerOffline = useComputerOffline()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)

  const badge = resolveHostedHostBadge({
    host: webHost,
    fallbackName,
    statusText,
  })
  const companyNote = activeCompany
    ? companyTopNoteOf(activeCompany, snapshot, computerOffline, ty)
    : undefined
  const teamNote = activeTeam ? teamTopNoteOf(activeTeam, teamsSnapshot, tw, ty) : undefined
  const hostNote = noteTextOf(ts, badge.indicator.noteKind)
  const topName = activeTeam ? activeTeam.name : activeCompany ? activeCompany.name : badge.name
  const topNote = activeTeam ? teamNote : activeCompany ? companyNote : hostNote

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setOpen(true)
    }
  }

  return (
    <span
      className="ui-as-anchor kettu-host-switcher"
      data-away={!activeTeam && !activeCompany && badge.indicator.away ? '' : undefined}
      data-team={activeTeam || activeCompany ? '' : undefined}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="ui-as-side__workspace"
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          activeTeam
            ? `${activeTeam.name} · ${activeTeam.instanceName}${teamNote ? ` · ${teamNote}` : ''}`
            : activeCompany
              ? `${activeCompany.name} · ${activeCompany.origin}${companyNote ? ` · ${companyNote}` : ''}`
              : badge.title
        }
        onClick={() => setOpen((o) => !o)}
      >
        {activeTeam ? (
          <TeamTile />
        ) : activeCompany ? (
          <CompanyTile />
        ) : (
          <HostTile
            platform={badge.platform}
            state={badge.indicator.dotState}
            away={badge.indicator.away}
          />
        )}
        <span className="ui-as-side__name">{topName}</span>
        {topNote && <span className="kettu-host-switcher__note">{topNote}</span>}
        <Icon icon={UnfoldMoreIcon} size={14} />
      </button>
      <Popover open={open} onClose={close} className="ui-as-menu kettu-host-menu">
        <WebSpaceMenu
          hostName={badge.name}
          hostPlatform={badge.platform}
          hostState={badge.indicator.dotState}
          hostAway={badge.indicator.away}
          hostLabel={t('account.hosts')}
          allowPersonalSpace={allowPersonalSpace}
          computerOffline={computerOffline}
          close={close}
        />
      </Popover>
    </span>
  )
}

function WebSpaceMenu({
  hostName,
  hostPlatform,
  hostState,
  hostAway,
  hostLabel,
  allowPersonalSpace,
  computerOffline,
  close,
}: {
  hostName: string
  hostPlatform: string
  hostState?: HostDotState
  hostAway: boolean
  hostLabel: string
  allowPersonalSpace: boolean
  computerOffline: boolean
  close: () => void
}) {
  const { t: ty } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const teamsSnapshot = useTeamsStore((s) => s.snapshot)
  const activeTeamId = teamsSnapshot?.activeTeamId ?? null
  const activeCompany = selectActiveCompanyInstance(snapshot)
  const managedLocked = snapshot?.effectivePolicy.managedLocked ?? false
  const lockedServerName = lockedServerNameOf(snapshot)
  const now = useNow()
  useOverlayPresence(true, { dismissible: true })

  const hostItems: MenuItem[] = [
    allowPersonalSpace
      ? {
          label: hostName,
          logo: <HostTile platform={hostPlatform} state={hostState} away={hostAway} />,
          checked: activeCompany === null && activeTeamId === null,
          onSelect:
            activeCompany || activeTeamId
              ? () => {
                  void leaveTeamOrCompany()
                }
              : undefined,
        }
      : {
          label: hostName,
          description: lockedServerName
            ? ty('teamInstances.switcher.managedComputerDesc', { server: lockedServerName })
            : ty('teamInstances.switcher.managedComputerFallback'),
          logo: <HostTile platform={hostPlatform} away />,
          focusableDisabled: true,
        },
  ]

  const teamItems = buildTeamSectionItems({
    snapshot,
    teamsSnapshot,
    activeCompany,
    managedLocked,
    lockedServerName,
    computerOffline,
    isWebClient: true,
    now,
    ty,
    tw,
  })

  const items: MenuItem[] = [
    ...hostItems,
    { label: ty('teamInstances.switcher.teamsTitle'), heading: true, divider: true },
    ...teamItems,
  ]

  return (
    <>
      <span className="ui-as-menu__title">{hostLabel}</span>
      <MenuList items={items} onPick={close} restOnChecked />
    </>
  )
}

/** Hosted web fallback badge when no instances bridge is mounted. */
function HostedHostBadge() {
  const { t: ts } = useTranslation('settings')
  const webHost = useWebHostStore((s) => s.host)
  const fallbackName = useThisComputerName()
  const statusText = useClock((now) => (webHost ? connectionText(ts, webHost, now) : ''))

  const badge = resolveHostedHostBadge({
    host: webHost,
    fallbackName,
    statusText,
  })
  const note = noteTextOf(ts, badge.indicator.noteKind)

  return (
    <span
      className="ui-as-anchor kettu-host-switcher"
      data-readonly=""
      data-away={badge.indicator.away || undefined}
    >
      <div className="ui-as-side__workspace" title={badge.title}>
        <HostTile
          platform={badge.platform}
          state={badge.indicator.dotState}
          away={badge.indicator.away}
        />
        <span className="ui-as-side__name">{badge.name}</span>
        {note && <span className="kettu-host-switcher__note">{note}</span>}
        {!note && statusText && <span className="sr-only">{statusText}</span>}
      </div>
    </span>
  )
}

function DesktopHostSwitcher() {
  const hosts = useOtherHosts()
  return <Switcher hosts={hosts} />
}

function Switcher({ hosts }: { hosts: OtherHost[] }) {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const { t: ty } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const filter = useViewStore((s) => s.hostFilter)
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const selfName = useThisComputerName()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const teamsSnapshot = useTeamsStore((s) => s.snapshot)
  const activeTeam = teamsSnapshot?.activeTeamId
    ? (teamsSnapshot.teams.find((item) => item.teamId === teamsSnapshot.activeTeamId) ?? null)
    : null
  const activeCompany = selectActiveCompanyInstance(snapshot)
  const allowPersonalSpace = snapshot?.effectivePolicy.allowPersonalSpace ?? true
  const computerOffline = useComputerOffline()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)

  const state = resolveDesktopSwitcherState({
    hosts,
    filter,
    workspaces,
    selfName,
    localPlatform: platform,
    allHostsLabel: t('hosts.all'),
    onlineHostsLabel: (count) => t('hosts.onlineCount', { count }),
  })
  const { selectedRemote, selectedWorkspace, indicator } = state
  const awayText = useClock((now) =>
    selectedRemote && indicator.away ? connectionText(ts, selectedRemote, now) : '',
  )
  const memberSep = t('account.workspaceMemberSep')

  const hostTitle = selectedWorkspace
    ? state.workspaceMemberNames.length > 0
      ? t('account.workspaceTooltip', {
          label: state.name,
          names: state.workspaceMemberNames.join(memberSep),
        })
      : state.name
    : state.isAllSelected
      ? t('account.allHostsLine', { count: hosts.length + 1 })
      : state.isOnlineSelected
        ? t('account.onlineHostsTooltip', {
            label: state.name,
            names: state.onlineHostNames.join(' · '),
          })
        : awayText
          ? `${state.name} · ${awayText}`
          : state.name

  const companyNote = activeCompany
    ? companyTopNoteOf(activeCompany, snapshot, computerOffline, ty)
    : undefined
  const teamNote = activeTeam ? teamTopNoteOf(activeTeam, teamsSnapshot, tw, ty) : undefined
  const hostNote = noteTextOf(ts, indicator.noteKind)
  const displayName = activeTeam ? activeTeam.name : activeCompany ? activeCompany.name : state.name
  const displayNote = activeTeam ? teamNote : activeCompany ? companyNote : hostNote
  const title = activeTeam
    ? `${activeTeam.name} · ${activeTeam.instanceName}${teamNote ? ` · ${teamNote}` : ''}`
    : activeCompany
      ? `${activeCompany.name} · ${activeCompany.origin}${companyNote ? ` · ${companyNote}` : ''}`
      : hostTitle

  const tile = activeTeam ? (
    <TeamTile />
  ) : activeCompany ? (
    <CompanyTile />
  ) : selectedWorkspace ? (
    <HostTile icon={<Icon icon={Layers01Icon} size={13} />} workspace />
  ) : state.isAllSelected || state.isOnlineSelected ? (
    <HostTile icon={<Icon icon={Layers01Icon} size={13} />} state={indicator.dotState} />
  ) : (
    <HostTile platform={state.platform ?? platform} state={indicator.dotState} />
  )

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!open) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      setOpen(true)
      return
    }
    if (
      !allowPersonalSpace ||
      activeTeam ||
      activeCompany ||
      !state.isMultiHost ||
      !isMod(event) ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const choice = resolveHostShortcutChoice(event.code, hosts)
    if (choice === undefined) return
    event.preventDefault()
    event.stopPropagation()
    close()
    choose(choice, hosts)
  }

  return (
    <span
      className="ui-as-anchor kettu-host-switcher"
      data-away={!activeTeam && !activeCompany && indicator.away ? '' : undefined}
      data-team={activeTeam || activeCompany ? '' : undefined}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="ui-as-side__workspace"
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((o) => !o)}
      >
        {tile}
        <span className="ui-as-side__name">{displayName}</span>
        {displayNote && <span className="kettu-host-switcher__note">{displayNote}</span>}
        <Icon icon={UnfoldMoreIcon} size={14} />
      </button>
      <Popover open={open} onClose={close} className="ui-as-menu kettu-host-menu">
        <HostMenu
          hosts={hosts}
          value={state.value}
          computerOffline={computerOffline}
          close={close}
        />
      </Popover>
    </span>
  )
}

function HostMenu({
  hosts,
  value,
  computerOffline,
  close,
}: {
  hosts: OtherHost[]
  value: string | null
  computerOffline: boolean
  close: () => void
}) {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const { t: ty } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const selfName = useThisComputerName()
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const counts = useSessionsStore(useShallow((s) => countByHost(s.byId)))
  const snapshot = useInstancesStore((s) => s.snapshot)
  const teamsSnapshot = useTeamsStore((s) => s.snapshot)
  const activeTeamId = teamsSnapshot?.activeTeamId ?? null
  const activeCompany = selectActiveCompanyInstance(snapshot)
  const allowPersonalSpace = snapshot?.effectivePolicy.allowPersonalSpace ?? true
  const managedLocked = snapshot?.effectivePolicy.managedLocked ?? false
  const lockedServerName = lockedServerNameOf(snapshot)
  const now = useNow()
  useOverlayPresence(true, { dismissible: true })

  const inTeamOrCompany = activeCompany !== null || activeTeamId !== null
  const memberSep = t('account.workspaceMemberSep')
  const pickHost = (choice: string | null) => async () => {
    if (inTeamOrCompany && (!(await leaveTeamOrCompany()) || hosts.length === 0)) return
    choose(choice, hosts)
  }

  const plan = buildDesktopHostMenuPlan({ hosts, value, workspaces, selfName })
  const computerItems: MenuItem[] = allowPersonalSpace
    ? plan
        .filter((entry) => entry.kind !== 'add')
        .map((entry): MenuItem => {
          switch (entry.kind) {
            case 'self':
              return {
                label: selfName,
                description: t('account.hostLine', {
                  route: t('hosts.thisComputer'),
                  count: counts[SELF] ?? 0,
                }),
                logo: <HostTile platform={platform} />,
                checked: !inTeamOrCompany && entry.checked,
                shortcut:
                  !inTeamOrCompany && entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
                onSelect: inTeamOrCompany || entry.selectable ? pickHost(THIS_COMPUTER) : undefined,
              }
            case 'remote': {
              const { host, indicator } = entry
              return {
                label: host.name,
                description:
                  indicator.away || indicator.connecting
                    ? connectionText(ts, host, now)
                    : t('account.hostLine', {
                        route: routeName(ts, host, relayNodes),
                        count: counts[host.id] ?? 0,
                      }),
                logo: (
                  <HostTile
                    platform={host.platform}
                    state={indicator.dotState}
                    away={indicator.away}
                  />
                ),
                checked: !inTeamOrCompany && entry.checked,
                shortcut:
                  !inTeamOrCompany && entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
                onSelect: pickHost(host.id),
              }
            }
            case 'workspaces-heading':
              return {
                label: t('account.workspaces'),
                heading: true,
                divider: entry.divider,
              }
            case 'workspace':
              return {
                label: entry.workspace.name,
                description:
                  entry.memberNames.length > 0
                    ? entry.memberNames.join(memberSep)
                    : t('account.workspaceEmptyMembers'),
                logo: <HostTile icon={<Icon icon={Layers01Icon} size={13} />} workspace />,
                checked: !inTeamOrCompany && entry.checked,
                disabled: entry.disabled,
                onSelect: entry.disabled
                  ? undefined
                  : pickHost(workspaceFilterOf(entry.workspace.id)),
              }
            case 'manage-workspaces':
              return {
                label: t('account.manageWorkspaces'),
                icon: Settings02Icon,
                divider: entry.divider,
                onSelect: () => openHostWorkspacesSettings(),
              }
            case 'new-workspace':
              return {
                label: t('account.newWorkspace'),
                icon: Layers01Icon,
                divider: entry.divider,
                onSelect: () => openNewHostWorkspaceSettings(),
              }
            case 'all':
              return {
                label: t('hosts.all'),
                description: t('account.allHostsLine', { count: entry.totalHosts }),
                logo: <HostTile icon={<Icon icon={Layers01Icon} size={13} />} />,
                checked: !inTeamOrCompany && entry.checked,
                divider: entry.divider,
                onSelect: pickHost(null),
              }
            case 'online':
              return {
                label: t('hosts.onlineCount', { count: entry.onlineHosts }),
                description: t('account.onlineHostsLine'),
                logo: <HostTile icon={<Icon icon={Layers01Icon} size={13} />} state="online" />,
                checked: !inTeamOrCompany && entry.checked,
                divider: entry.divider,
                onSelect: pickHost(ONLINE_HOSTS),
              }
            default:
              return { label: '' }
          }
        })
    : [
        {
          label: selfName,
          description: lockedServerName
            ? ty('teamInstances.switcher.managedComputerDesc', { server: lockedServerName })
            : ty('teamInstances.switcher.managedComputerFallback'),
          logo: <HostTile platform={platform} away />,
          focusableDisabled: true,
        },
      ]

  const teamEnabled = TEAM_INSTANCES && Boolean(window.kettu?.instances)
  const teamItems = teamEnabled
    ? buildTeamSectionItems({
        snapshot,
        teamsSnapshot,
        activeCompany,
        managedLocked,
        lockedServerName,
        computerOffline,
        isWebClient: false,
        now,
        ty,
        tw,
      })
    : []

  const addHostItem: MenuItem = allowPersonalSpace
    ? {
        label: t('account.addHost'),
        icon: Add01Icon,
        divider: true,
        onSelect: () => openSettings('hosts'),
      }
    : {
        label: t('account.addHost'),
        description: ty('teamInstances.switcher.managedAddHostDesc'),
        icon: Add01Icon,
        divider: true,
        focusableDisabled: true,
      }

  const items: MenuItem[] = teamEnabled
    ? [
        ...computerItems,
        { label: ty('teamInstances.switcher.teamsTitle'), heading: true, divider: true },
        ...teamItems,
        addHostItem,
      ]
    : [...computerItems, addHostItem]

  return (
    <>
      <span className="ui-as-menu__title">{t('account.hosts')}</span>
      <MenuList items={items} onPick={close} restOnChecked />
    </>
  )
}

function buildTeamSectionItems(options: {
  snapshot: ReturnType<typeof useInstancesStore.getState>['snapshot']
  teamsSnapshot: ReturnType<typeof useTeamsStore.getState>['snapshot']
  activeCompany: SavedInstanceRecord | null
  managedLocked: boolean
  lockedServerName: string | null
  computerOffline: boolean
  isWebClient: boolean
  now: number
  ty: TeamTranslate
  tw: TeamWorkspaceTranslate
}): MenuItem[] {
  const {
    snapshot,
    teamsSnapshot,
    activeCompany,
    managedLocked,
    lockedServerName,
    computerOffline,
    isWebClient,
    now,
    ty,
    tw,
  } = options
  const joinedTeams = teamsSnapshot?.teams ?? []
  const activeTeamId = teamsSnapshot?.activeTeamId ?? null

  const teamRows: MenuItem[] = joinedTeams.map((team) => {
    const request = teamsSnapshot?.byTeamId[team.teamId]?.myPendingEnrollment
    return {
      label: team.name,
      description: `${team.instanceName} · ${teamStatusText(team, tw, ty, request)}`,
      logo: <TeamTile />,
      checked: activeTeamId === team.teamId,
      onSelect: () => {
        void (async () => {
          if (team.instanceId !== snapshot?.activeInstanceId) {
            await switchActiveInstance(team.instanceId)
          }
          await openTeam(team.teamId)
        })()
      },
    }
  })

  const saved = snapshot?.instances ?? []
  const serverItems: MenuItem[] = saved.map((inst) => {
    const sess = snapshot?.accounts[inst.id]
    const status = resolveServerDisplayStatus({
      instance: inst,
      session: sess,
      policy: snapshot?.effectivePolicy,
      isActive: activeCompany?.id === inst.id,
      computerOffline,
    })
    const description = (() => {
      switch (status) {
        case 'computer-offline':
          return ty('teamInstances.switcher.rowComputerOffline')
        case 'cert-changed':
          return ty('teamInstances.switcher.rowCertChanged')
        case 'upgrade':
          return ty('teamInstances.switcher.rowUpgrade')
        case 'policy-paused':
          return ty('teamInstances.switcher.rowPolicyPaused')
        case 'disabled':
          return ty('teamInstances.switcher.rowDisabled')
        case 'connecting':
          return ty('teamInstances.switcher.rowConnecting')
        case 'unreachable':
          return sess?.lastConnectedAt
            ? ty('teamInstances.switcher.rowUnreachable', {
                ago: mediumAgo(sess.lastConnectedAt, now),
              })
            : ty('teamInstances.switcher.rowUnreachablePlain')
        case 'expired':
          return ty('teamInstances.switcher.rowExpired')
        case 'signed-out':
          return ty('teamInstances.switcher.rowSignedOut')
        default: {
          const teamCount = joinedTeams.filter((team) => team.instanceId === inst.id).length
          return teamCount > 0
            ? tw('teamWorkspace.common.serverWithTeams', { count: teamCount })
            : ty('teamInstances.switcher.rowReady')
        }
      }
    })()

    return {
      label: inst.name,
      description,
      logo: <CompanyTile />,
      checked: activeCompany?.id === inst.id && activeTeamId === null,
      onSelect: () => {
        void selectActiveTeam(null)
        if (activeCompany?.id === inst.id) {
          openNewSession(null, null)
        } else {
          void switchActiveInstance(inst.id).then((res) => {
            if (res.ok) openNewSession(null, null)
          })
        }
      },
    }
  })

  const newTeamItem: MenuItem = isWebClient
    ? {
        label: tw('teamWorkspace.nav.newTeam'),
        description: tw('teamWorkspace.common.desktopOnlyTitle'),
        icon: PlusSignIcon,
        divider: teamRows.length > 0 || serverItems.length > 0,
        focusableDisabled: true,
      }
    : {
        label: tw('teamWorkspace.nav.newTeam'),
        icon: PlusSignIcon,
        divider: teamRows.length > 0 || serverItems.length > 0,
        onSelect: () => openTeamCreate(activeCompany?.id),
      }

  const addServerItem: MenuItem =
    managedLocked && lockedServerName
      ? {
          label: ty('teamInstances.switcher.addCompanyServer'),
          description: ty('teamInstances.switcher.managedAddServerDesc', {
            server: lockedServerName,
          }),
          icon: ServerStack01Icon,
          focusableDisabled: true,
        }
      : {
          label: ty('teamInstances.switcher.addCompanyServer'),
          icon: ServerStack01Icon,
          onSelect: () => openTeamServerAdd(),
        }

  return [
    ...teamRows,
    ...serverItems,
    newTeamItem,
    {
      label: ty('teamInstances.switcher.joinWithInvite'),
      icon: Link01Icon,
      onSelect: () => openTeamInvite(),
    },
    addServerItem,
  ]
}

function teamTopNoteOf(
  team: NonNullable<ReturnType<typeof useTeamsStore.getState>['snapshot']>['teams'][number],
  snapshot: ReturnType<typeof useTeamsStore.getState>['snapshot'],
  tw: TeamWorkspaceTranslate,
  ty: TeamTranslate,
): string | undefined {
  switch (teamSwitcherStatusKind(team)) {
    case 'offline':
      return ty('teamInstances.switcher.noteUnreachable')
    case 'signed-out':
      return ty('teamInstances.switcher.noteExpired')
    case 'ready':
      return team.instanceName
    default:
      return teamStatusText(team, tw, ty, snapshot?.byTeamId[team.teamId]?.myPendingEnrollment)
  }
}

function TeamTile() {
  return (
    <span className="ui-as-side__logo kettu-host-mark kettu-host-tile">
      <Icon icon={UserGroupIcon} size={13} />
    </span>
  )
}

function lockedServerNameOf(
  snapshot: ReturnType<typeof useInstancesStore.getState>['snapshot'],
): string | null {
  if (!snapshot) return null
  const locked = snapshot.instances.find((item) => item.managedLocked) ?? snapshot.instances[0]
  return locked?.name ?? null
}

function companyTopNoteOf(
  instance: SavedInstanceRecord,
  snapshot: ReturnType<typeof useInstancesStore.getState>['snapshot'],
  computerOffline: boolean,
  ty: TeamTranslate,
): string | undefined {
  const status = resolveServerDisplayStatus({
    instance,
    session: snapshot?.accounts[instance.id],
    policy: snapshot?.effectivePolicy,
    isActive: true,
    computerOffline,
  })
  switch (status) {
    case 'computer-offline':
      return ty('teamInstances.switcher.noteComputerOffline')
    case 'cert-changed':
      return ty('teamInstances.switcher.noteCertChanged')
    case 'upgrade':
      return ty('teamInstances.switcher.noteUpgrade')
    case 'policy-paused':
      return ty('teamInstances.switcher.notePolicyPaused')
    case 'disabled':
      return ty('teamInstances.switcher.noteDisabled')
    case 'connecting':
      return ty('teamInstances.switcher.noteConnecting')
    case 'unreachable':
      return ty('teamInstances.switcher.noteUnreachable')
    case 'expired':
      return ty('teamInstances.switcher.noteExpired')
    case 'signed-out':
      return ty('teamInstances.switcher.noteSignedOut')
    default:
      return undefined
  }
}

function CompanyTile() {
  return (
    <span className="ui-as-side__logo kettu-host-mark kettu-host-tile">
      <Icon icon={Building03Icon} size={13} />
    </span>
  )
}

function HostTile({
  platform: system,
  icon,
  state,
  away,
  workspace,
}: {
  platform?: string
  icon?: ReactNode
  state?: HostDotState
  away?: boolean
  workspace?: boolean
}) {
  return (
    <span
      className="ui-as-side__logo kettu-host-mark kettu-host-tile"
      data-logo={system ? (systemLogoOf(system) ?? undefined) : undefined}
      data-away={away || undefined}
      data-workspace={workspace || undefined}
    >
      {icon ?? <HostIcon platform={system ?? ''} />}
      {state && <span aria-hidden className="kettu-host-mark__dot" data-state={state} />}
    </span>
  )
}

function noteTextOf(
  ts: ReturnType<typeof useTranslation<'settings'>>['t'],
  kind: HostNoteKind | undefined,
): string | undefined {
  if (kind === 'connecting') return ts('hosts.state.connecting')
  if (kind === 'offline') return ts('hosts.state.offline')
  return undefined
}

/** Closes the open team or company server and shows New session, unless the switch is refused. */
async function leaveTeamOrCompany(): Promise<boolean> {
  await selectActiveTeam(null)
  if (!(await switchActiveInstance(OFFICIAL_INSTANCE_ID)).ok) return false
  openNewSession(null, null)
  return true
}

function choose(choice: string | null, hosts: readonly OtherHost[]): void {
  const host = hosts.find((h) => h.id === choice)
  switchHost(choice, host?.connection.state === 'connecting')
}

const SELF = ''

function countByHost(byId: Record<string, SessionSummary>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const summary of Object.values(byId)) {
    if (!listed(summary)) continue
    const key = hostOfSession(summary) ?? SELF
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}
