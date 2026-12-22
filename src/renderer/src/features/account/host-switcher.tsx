<<<<<<< HEAD
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Add01Icon,
  Building03Icon,
  Layers01Icon,
  Link01Icon,
  ServerStack01Icon,
  Settings02Icon,
  UnfoldMoreIcon,
} from '@hugeicons/core-free-icons'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { useCallback, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Add01Icon, Layers01Icon, Settings02Icon, UnfoldMoreIcon } from '@hugeicons/core-free-icons'
=======
import type { ReactNode } from 'react'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { useTranslation } from 'react-i18next'
<<<<<<< HEAD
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
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { workspaceFilterOf } from '@shared/host-workspaces'
import { listed } from '@shared/session-groups'
import { Icon, MenuList, Popover, type MenuItem } from '@renderer/components/affect/app-shell'
import { connectionText, routeName } from '@renderer/features/settings/host-text'
import {
  openHostWorkspacesSettings,
  openNewHostWorkspaceSettings,
} from '@renderer/features/settings/host-workspaces-nav'
=======
import { connectionText } from '@renderer/features/settings/host-text'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
<<<<<<< HEAD
import { useTeamText, type TeamTranslate } from '@renderer/features/team/team-i18n'
import {
  formatRelativeAgo,
  resolveServerDisplayStatus,
} from '@renderer/features/team/team-status-format'
import { formatShortcut, isHosted, isMod, isWeb, platform } from '@renderer/lib/platform'
import { useClock, useNow } from '@renderer/lib/use-now'
import { switchHost } from '@renderer/stores/host-switch'
import { useHostsStore, useOtherHosts, type OtherHost } from '@renderer/stores/hosts'
import {
  selectActiveCompanyInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  ONLINE_HOSTS,
  openNewSession,
  openSettings,
  openTeamInvite,
  openTeamServerAdd,
  THIS_COMPUTER,
  useViewStore,
} from '@renderer/stores/view'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { formatShortcut, isHosted, isMod, isWeb, platform } from '@renderer/lib/platform'
import { useClock, useNow } from '@renderer/lib/use-now'
import { switchHost } from '@renderer/stores/host-switch'
import { useHostsStore, useOtherHosts, type OtherHost } from '@renderer/stores/hosts'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { ONLINE_HOSTS, openSettings, THIS_COMPUTER, useViewStore } from '@renderer/stores/view'
=======
import { isHosted, isWeb } from '@renderer/lib/platform'
import { useClock } from '@renderer/lib/use-now'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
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
<<<<<<< HEAD
 * Top sidebar switcher for computers, company servers, and team invites (shared desktop & web).
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
 * 侧边栏顶部的主机标识与切换入口：
 * - 桌面端常驻显示（单机展示轻量本机栏，展开可看本机状态并进入添加电脑；多机提供完整切换与 Mod+1..9 快捷键）；
 * - 托管 Web 端常驻只读主机标识（当前所连主机名 + OS 图标 + 连接态）；
 * - 直连 / 自托管中继 Web 端已在左下角显示主机名，顶部保持隐藏避免重复。
=======
 * The hosted web client's read-only mark at the top of the sidebar: the computer it reaches, its
 * system and whether it is connected. The desktop app picks computers in the bar at the
 * sidebar's foot instead, and the direct web client names its host in the account row.
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
 */
export function HostSwitcher() {
  const hasInstancesApi = TEAM_INSTANCES && Boolean(window.kettu?.instances)
  const mode = resolveHostSwitcherMode({ isWeb, isHosted, otherHostCount: 0 })
<<<<<<< HEAD
  if (isWeb) {
    if (hasInstancesApi) return <WebSpaceSwitcher />
    if (mode === 'hidden') return null
    return <HostedHostBadge />
  }
  return <DesktopHostSwitcher />
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  if (mode === 'hidden') return null
  if (mode === 'hosted-readonly') return <HostedHostBadge />
  return <DesktopHostSwitcher />
=======
  if (mode !== 'hosted-readonly') return null
  return <HostedHostBadge />
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
}

/** Web switcher: shows connected host plus company servers and invite/add actions. */
function WebSpaceSwitcher() {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const { t: ty } = useTeamText()
  const webHost = useWebHostStore((s) => s.host)
  const fallbackName = useThisComputerName()
  const snapshot = useInstancesStore((s) => s.snapshot)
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
  const hostNote = noteTextOf(ts, badge.indicator.noteKind)

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setOpen(true)
    }
  }

  return (
    <span
      className="ui-as-anchor kettu-host-switcher"
      data-away={!activeCompany && badge.indicator.away ? '' : undefined}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="ui-as-side__workspace"
        aria-haspopup="menu"
        aria-expanded={open}
        title={activeCompany ? `${activeCompany.name} · ${activeCompany.origin}` : badge.title}
        onClick={() => setOpen((o) => !o)}
      >
        {activeCompany ? (
          <CompanyTile />
        ) : (
          <HostTile
            platform={badge.platform}
            state={badge.indicator.dotState}
            away={badge.indicator.away}
          />
        )}
        <span className="ui-as-side__name">{activeCompany ? activeCompany.name : badge.name}</span>
        {(activeCompany ? companyNote : hostNote) && (
          <span className="kettu-host-switcher__note">
            {activeCompany ? companyNote : hostNote}
          </span>
        )}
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
  const { t: ty, i18n } = useTeamText()
  const snapshot = useInstancesStore((s) => s.snapshot)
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
          checked: activeCompany === null,
          onSelect: activeCompany
            ? () => {
                void switchActiveInstance(OFFICIAL_INSTANCE_ID)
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
    activeCompany,
    managedLocked,
    lockedServerName,
    computerOffline,
    now,
    locale: i18n.language,
    ty,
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

<<<<<<< HEAD
function DesktopHostSwitcher() {
  const hosts = useOtherHosts()
  return <Switcher hosts={hosts} />
}

function Switcher({ hosts }: { hosts: OtherHost[] }) {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const { t: ty } = useTeamText()
  const filter = useViewStore((s) => s.hostFilter)
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const selfName = useThisComputerName()
  const snapshot = useInstancesStore((s) => s.snapshot)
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
  const hostNote = noteTextOf(ts, indicator.noteKind)
  const displayName = activeCompany ? activeCompany.name : state.name
  const displayNote = activeCompany ? companyNote : hostNote
  const title = activeCompany
    ? `${activeCompany.name} · ${activeCompany.origin}${companyNote ? ` · ${companyNote}` : ''}`
    : hostTitle

  const tile = activeCompany ? (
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
      data-away={!activeCompany && indicator.away ? '' : undefined}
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
  const { t: ty, i18n } = useTeamText()
  const selfName = useThisComputerName()
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const counts = useSessionsStore(useShallow((s) => countByHost(s.byId)))
  const snapshot = useInstancesStore((s) => s.snapshot)
  const activeCompany = selectActiveCompanyInstance(snapshot)
  const allowPersonalSpace = snapshot?.effectivePolicy.allowPersonalSpace ?? true
  const managedLocked = snapshot?.effectivePolicy.managedLocked ?? false
  const lockedServerName = lockedServerNameOf(snapshot)
  const now = useNow()
  useOverlayPresence(true, { dismissible: true })

  const memberSep = t('account.workspaceMemberSep')
  const pickHost = (choice: string | null) => () => {
    if (activeCompany) {
      void switchActiveInstance(OFFICIAL_INSTANCE_ID).then((res) => {
        if (res.ok) {
          if (hosts.length > 0) choose(choice, hosts)
          else openNewSession(null, null)
        }
      })
      return
    }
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
                checked: activeCompany === null && entry.checked,
                shortcut:
                  !activeCompany && entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
                onSelect:
                  activeCompany !== null || entry.selectable ? pickHost(THIS_COMPUTER) : undefined,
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
                checked: activeCompany === null && entry.checked,
                shortcut:
                  !activeCompany && entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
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
                checked: activeCompany === null && entry.checked,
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
                checked: activeCompany === null && entry.checked,
                divider: entry.divider,
                onSelect: pickHost(null),
              }
            case 'online':
              return {
                label: t('hosts.onlineCount', { count: entry.onlineHosts }),
                description: t('account.onlineHostsLine'),
                logo: <HostTile icon={<Icon icon={Layers01Icon} size={13} />} state="online" />,
                checked: activeCompany === null && entry.checked,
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
        activeCompany,
        managedLocked,
        lockedServerName,
        computerOffline,
        now,
        locale: i18n.language,
        ty,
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
  activeCompany: SavedInstanceRecord | null
  managedLocked: boolean
  lockedServerName: string | null
  computerOffline: boolean
  now: number
  locale: string
  ty: TeamTranslate
}): MenuItem[] {
  const {
    snapshot,
    activeCompany,
    managedLocked,
    lockedServerName,
    computerOffline,
    now,
    locale,
    ty,
  } = options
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
                ago: formatRelativeAgo(sess.lastConnectedAt, now, locale),
              })
            : ty('teamInstances.switcher.rowUnreachablePlain')
        case 'expired':
          return ty('teamInstances.switcher.rowExpired')
        case 'signed-out':
          return ty('teamInstances.switcher.rowSignedOut')
        default:
          return ty('teamInstances.switcher.rowReady')
      }
    })()

    return {
      label: inst.name,
      description,
      logo: <CompanyTile />,
      checked: activeCompany?.id === inst.id,
      onSelect:
        activeCompany?.id === inst.id
          ? () => openNewSession(null, null)
          : () => {
              void switchActiveInstance(inst.id).then((res) => {
                if (res.ok) openNewSession(null, null)
              })
            },
    }
  })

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
    ...serverItems,
    {
      label: ty('teamInstances.switcher.joinWithInvite'),
      icon: Link01Icon,
      divider: serverItems.length > 0,
      onSelect: () => openTeamInvite(),
    },
    addServerItem,
  ]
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

||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** 桌面端顶部 HostSwitcher：单机轻量态与多机完整态共用同一按钮槽位，添加主机时布局零跳变。 */
function DesktopHostSwitcher() {
  const hosts = useOtherHosts()
  return <Switcher hosts={hosts} />
}

function Switcher({ hosts }: { hosts: OtherHost[] }) {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const filter = useViewStore((s) => s.hostFilter)
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const selfName = useThisComputerName()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])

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

  const title = selectedWorkspace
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
  const note = noteTextOf(ts, indicator.noteKind)
  const tile = selectedWorkspace ? (
    <HostTile icon={<Icon icon={Layers01Icon} size={13} />} workspace />
  ) : state.isAllSelected || state.isOnlineSelected ? (
    <HostTile icon={<Icon icon={Layers01Icon} size={13} />} state={indicator.dotState} />
  ) : (
    <HostTile platform={state.platform ?? platform} state={indicator.dotState} />
  )

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!open) {
      // 关闭态按上下方向键与回车/空格一样展开菜单。
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      setOpen(true)
      return
    }
    if (!state.isMultiHost || !isMod(event) || event.shiftKey || event.altKey) return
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
      data-away={indicator.away || undefined}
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
        <span className="ui-as-side__name">{state.name}</span>
        {note && <span className="kettu-host-switcher__note">{note}</span>}
        <Icon icon={UnfoldMoreIcon} size={14} />
      </button>
      <Popover open={open} onClose={close} className="ui-as-menu kettu-host-menu">
        <HostMenu hosts={hosts} value={state.value} close={close} />
      </Popover>
    </span>
  )
}

/** 仅在菜单展开时挂载的主机列表，避免常态下重复统计全量会话数。 */
function HostMenu({
  hosts,
  value,
  close,
}: {
  hosts: OtherHost[]
  value: string | null
  close: () => void
}) {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  const selfName = useThisComputerName()
  const workspaces = useSettingsStore((s) => s.settings.hostWorkspaces)
  const relayNodes = useHostsStore((s) => s.status?.relayNodes ?? null)
  const counts = useSessionsStore(useShallow((s) => countByHost(s.byId)))
  const now = useNow()
  useOverlayPresence(true, { dismissible: true })

  const memberSep = t('account.workspaceMemberSep')
  const pick = (choice: string | null) => () => choose(choice, hosts)
  const plan = buildDesktopHostMenuPlan({ hosts, value, workspaces, selfName })
  const items: MenuItem[] = plan.map((entry): MenuItem => {
    switch (entry.kind) {
      case 'self':
        return {
          label: selfName,
          description: t('account.hostLine', {
            route: t('hosts.thisComputer'),
            count: counts[SELF] ?? 0,
          }),
          logo: <HostTile platform={platform} />,
          checked: entry.checked,
          shortcut: entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
          onSelect: entry.selectable ? pick(THIS_COMPUTER) : undefined,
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
            <HostTile platform={host.platform} state={indicator.dotState} away={indicator.away} />
          ),
          checked: entry.checked,
          shortcut: entry.shortcut ? formatShortcut(entry.shortcut) : undefined,
          onSelect: pick(host.id),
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
          checked: entry.checked,
          disabled: entry.disabled,
          onSelect: entry.disabled ? undefined : pick(workspaceFilterOf(entry.workspace.id)),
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
          checked: entry.checked,
          divider: entry.divider,
          onSelect: pick(null),
        }
      case 'online':
        return {
          label: t('hosts.onlineCount', { count: entry.onlineHosts }),
          description: t('account.onlineHostsLine'),
          logo: <HostTile icon={<Icon icon={Layers01Icon} size={13} />} state="online" />,
          checked: entry.checked,
          divider: entry.divider,
          onSelect: pick(ONLINE_HOSTS),
        }
      case 'add':
        return {
          label: t('account.addHost'),
          icon: Add01Icon,
          divider: entry.divider,
          onSelect: () => openSettings('hosts'),
        }
    }
  })

  return (
    <>
      <span className="ui-as-menu__title">{t('account.hosts')}</span>
      <MenuList items={items} onPick={close} restOnChecked />
    </>
  )
}

/** 渲染 App Shell 槽位内的主机系统图标，以及可选的在线/连接中角标圆点。 */
=======
/** 渲染 App Shell 槽位内的主机系统图标，以及可选的在线/连接中角标圆点。 */
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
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
<<<<<<< HEAD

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
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

function choose(choice: string | null, hosts: readonly OtherHost[]): void {
  const host = hosts.find((h) => h.id === choice)
  switchHost(choice, host?.connection.state === 'connecting')
}

// 本机会话没有远端 hostId。
const SELF = ''

/** 按所属主机统计侧边栏可见会话数。 */
function countByHost(byId: Record<string, SessionSummary>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const summary of Object.values(byId)) {
    if (!listed(summary)) continue
    const key = hostOfSession(summary) ?? SELF
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
