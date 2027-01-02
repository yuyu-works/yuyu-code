import { useHostedTeams } from '@renderer/stores/hosted-teams'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  Building03Icon,
  Link01Icon,
  PlusSignIcon,
  ServerStack01Icon,
  UnfoldMoreIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { OFFICIAL_INSTANCE_ID, type SavedInstanceRecord } from '@shared/instances'
import { TEAM_INSTANCES } from '@shared/yuyu/features'
import { Icon, MenuList, Popover, type MenuItem } from '@renderer/components/affect/app-shell'
import { connectionText } from '@renderer/features/settings/host-text'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
import {
  useTeamText,
  useTeamWorkspaceText,
  type TeamTranslate,
  type TeamWorkspaceTranslate,
} from '@renderer/features/team/team-i18n'
import { openServer, openTeam } from '@renderer/features/team/team-landing'
import { teamSwitcherStatusKind } from '@renderer/features/team/team-ui-model'
import {
  resolveServerDisplayStatus,
  teamStatusText,
} from '@renderer/features/team/team-status-format'
import { mediumAgo } from '@renderer/lib/format'
import { hostPlatform, isHosted, isWeb } from '@renderer/lib/platform'
import { useClock, useNow } from '@renderer/lib/use-now'
import { useOtherHosts } from '@renderer/stores/hosts'
import {
  selectActiveCompanyInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import { useTeamOpening, useTeamsStore } from '@renderer/stores/teams'
import { useOverlayPresence } from '@renderer/stores/overlays'
import {
  openSettings,
  openTeamCreate,
  openTeamInvite,
  openTeamServerAdd,
} from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
import {
  resolveHostedHostBadge,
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
 * The top of the sidebar. With company servers it switches between this computer and them, on the
 * desktop and on the web; without them it is the hosted web client's read-only mark while it knows
 * one computer alone: its name, its system and whether it is connected. Several computers are
 * picked in the bar at the sidebar's foot instead, as in the desktop app, and the direct web client
 * names its host in the account row.
 */
export function HostSwitcher() {
  const hosted = useHostedTeams()
  const hasInstancesApi = TEAM_INSTANCES && Boolean(window.kettu?.instances)
  const otherHostCount = useOtherHosts().length
  const mode = resolveHostSwitcherMode({ isWeb, isHosted, otherHostCount })
  if (hasInstancesApi || hosted !== undefined) return <SpaceSwitcher />
  if (mode !== 'hosted-readonly') return null
  return <HostedHostBadge />
}

/** Shows this computer, or the host a web client reaches, plus company servers and invite/add actions. */
function SpaceSwitcher() {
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

  const hostBadge = resolveHostedHostBadge({
    host: webHost,
    fallbackName,
    statusText,
  })
  // The desktop app is on this computer, which no web host describes.
  const badge = isWeb ? hostBadge : { ...hostBadge, platform: hostPlatform() }
  const companyNote = activeCompany
    ? companyTopNoteOf(activeCompany, snapshot, computerOffline, ty)
    : undefined
  // Its server cannot be called unreachable before it has answered.
  const teamReading = useTeamOpening(activeTeam?.teamId) === 'reading'
  const teamNote = !activeTeam
    ? undefined
    : teamReading
      ? activeTeam.instanceName
      : teamTopNoteOf(activeTeam, teamsSnapshot, tw, ty)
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
        <SpaceMenu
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

function SpaceMenu({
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
                  void openServer(OFFICIAL_INSTANCE_ID)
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

  const canCreate = useHostedTeams()
  const teamReading = useTeamOpening(activeTeamId) === 'reading'
  const teamItems = buildTeamSectionItems({
    teamReading,
    canCreate: TEAM_INSTANCES || canCreate === true,
    snapshot,
    teamsSnapshot,
    activeCompany,
    managedLocked,
    lockedServerName,
    computerOffline,
    isWebClient: isWeb,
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
  const rootRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const ws = rootRef.current?.closest('.ui-as-side__ws')
    if (!ws) return
    ws.setAttribute('data-has-host-switcher', '')
    return () => {
      ws.removeAttribute('data-has-host-switcher')
    }
  }, [])

  return (
    <span
      ref={rootRef}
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

function buildTeamSectionItems(options: {
  /** Whether the active team is being read for the first time. */
  teamReading: boolean
  canCreate: boolean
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
    const status =
      options.teamReading && activeTeamId === team.teamId
        ? tw('teamWorkspace.common.loadingTeam')
        : teamStatusText(team, tw, ty, request)
    return {
      label: team.name,
      description: `${team.instanceName} · ${status}`,
      logo: <TeamTile />,
      checked: activeTeamId === team.teamId,
      onSelect: () => {
        void (async () => {
          const here = team.instanceId === (snapshot?.activeInstanceId ?? OFFICIAL_INSTANCE_ID)
          if (here || (await switchActiveInstance(team.instanceId))) await openTeam(team.teamId)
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
        case 'no-access':
          return ty('teamInstances.switcher.rowNoAccess')
        case 'unconfirmed':
          return ty('teamInstances.switcher.rowUnconfirmed')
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
      onSelect: () => void openServer(inst.id),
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

  const serverId = activeCompany?.id ?? OFFICIAL_INSTANCE_ID
  const createNeedsUpdate =
    teamsSnapshot?.teamLists?.[serverId] === 'update-required' ||
    teamsSnapshot?.creationUpdates?.includes(serverId)
  const updateItem: MenuItem = {
    label: ty('teamInstances.common.checkForUpdates'),
    description: tw('teamWorkspace.errors.client_upgrade_required'),
    onSelect: () => openSettings('about'),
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
    ...(TEAM_INSTANCES ? serverItems : []),
    ...(createNeedsUpdate ? [updateItem] : options.canCreate ? [newTeamItem] : []),
    {
      label: ty('teamInstances.switcher.joinWithInvite'),
      icon: Link01Icon,
      onSelect: () => openTeamInvite(),
    },
    ...(TEAM_INSTANCES ? [addServerItem] : []),
  ]
}

function teamTopNoteOf(
  team: NonNullable<ReturnType<typeof useTeamsStore.getState>['snapshot']>['teams'][number],
  snapshot: ReturnType<typeof useTeamsStore.getState>['snapshot'],
  tw: TeamWorkspaceTranslate,
  ty: TeamTranslate,
): string | undefined {
  if (team.updateRequired && team.lockState.level === 'none')
    return ty('teamInstances.home.upgradeTitle')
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
    case 'no-access':
      return ty('teamInstances.switcher.noteNoAccess')
    case 'unconfirmed':
      return ty('teamInstances.switcher.noteUnconfirmed')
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
