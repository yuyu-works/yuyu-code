import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Building03Icon,
  Link01Icon,
  ServerStack01Icon,
  UnfoldMoreIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { OFFICIAL_INSTANCE_ID, type SavedInstanceRecord } from '@shared/instances'
import { TEAM_INSTANCES } from '@shared/yuyu/features'
import { Icon, MenuList, Popover, type MenuItem } from '@renderer/components/affect/app-shell'
import { connectionText } from '@renderer/features/settings/host-text'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
import { useTeamText, type TeamTranslate } from '@renderer/features/team/team-i18n'
import {
  formatRelativeAgo,
  resolveServerDisplayStatus,
} from '@renderer/features/team/team-status-format'
import { hostPlatform, isHosted, isWeb } from '@renderer/lib/platform'
import { useClock, useNow } from '@renderer/lib/use-now'
import {
  selectActiveCompanyInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { openNewSession, openTeamInvite, openTeamServerAdd } from '@renderer/stores/view'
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
 * desktop and on the web; without them it is the hosted web client's read-only mark: the computer
 * it reaches, its system and whether it is connected. The desktop app picks computers in the bar
 * at the sidebar's foot instead, and the direct web client names its host in the account row.
 */
export function HostSwitcher() {
  const hasInstancesApi = TEAM_INSTANCES && Boolean(window.kettu?.instances)
  const mode = resolveHostSwitcherMode({ isWeb, isHosted, otherHostCount: 0 })
  if (hasInstancesApi) return <SpaceSwitcher />
  if (mode !== 'hosted-readonly') return null
  return <HostedHostBadge />
}

/** Shows this computer, or the host a web client reaches, plus company servers and invite/add actions. */
function SpaceSwitcher() {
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
