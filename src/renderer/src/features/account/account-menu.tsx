import { useEffect, type ReactNode } from 'react'
import { AccountPicture } from '@renderer/components/avatar-picture'
import { ACCOUNT_POINTS, PAID_PLANS } from '@shared/yuyu/features'
import {
  Award01Icon,
  Book02Icon,
  Building03Icon,
  CloudIcon,
  KeyboardIcon,
  LaptopPhoneSyncIcon,
  Logout01Icon,
  News01Icon,
  PieChartIcon,
  ServerStack01Icon,
  SquareLock02Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { useTeamText } from '@renderer/features/team/team-i18n'
import type { AccountPlan, AccountStatus } from '@shared/account'
import { accountValues, isPaidPlan, UNLIMITED, type UsageValue } from '@shared/account-usage'
import { RELEASES_URL, resolveUpdateStatusReleaseNotesTarget } from '@shared/updates'
import { siteUrl } from '@shared/yuyu/brand'
import { Icon } from '@renderer/components/affect/app-shell'
import { ProfileMenu } from '@renderer/components/affect/profile-menu'
import { RingSpinner } from '@renderer/components/ui/spinner'
import { useThemeComponent } from '@renderer/features/theme-components/hooks'
import { connectionText } from '@renderer/features/settings/host-text'
import { useCloudOff } from '@renderer/lib/cloud'
import { storageBytes } from '@renderer/lib/format'
import { formatShortcut, isHosted, isWeb } from '@renderer/lib/platform'
import { useFormattedShortcut } from '@renderer/lib/shortcuts'
import { useAppInfo } from '@renderer/lib/use-app-info'
import { useClock } from '@renderer/lib/use-now'
import {
  cancelSignIn,
  checkAccount,
  signIn,
  signOut,
  useAccountStore,
} from '@renderer/stores/account'
import {
  cancelInstanceSignIn,
  signInInstance,
  signOutInstance,
  useActiveCompanyInstance,
  useActiveInstanceSession,
  useEffectiveInstancePolicy,
} from '@renderer/stores/instances'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { useSettingsStore } from '@renderer/stores/settings'
import { openReleaseNotes, useUpdatesStore } from '@renderer/stores/updates'
import {
  openSettingsRow,
  openTeamServerInfo,
  openUsage,
  showShortcuts,
} from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
import { triggerWebLock, useWebLockStore } from '@renderer/stores/web-lock'
import { systemName, type Identity } from './model'
import { closeFootPopovers, useMenuClose } from './menu-close'
import { ThemedAccountMenu, type AccountEntry } from './themed-account-menu'
import { useThisComputerName } from './use-account'
import { useStarMenuItem } from '@renderer/features/github-star/use-star'

/** An http(s) page in the system browser, as the app opens every outside link. */
function openPage(url: string): void {
  window.open(url, '_blank', 'noreferrer')
}

/**
 * The account menu on affectUI's Profile Menu, opened from the account row: who you are, which
 * edits the profile, what the account uses of its plan, help, and signing in or out. The rows of
 * the plan only show it and open Settings › Account, where it is managed.
 */
export function AccountMenu({ identity, close }: { identity: Identity; close: () => void }) {
  const { t } = useTranslation('sidebar')
  const { t: ty } = useTeamText()
  const { t: ts } = useTranslation('settings')
  const status = useAccountStore((s) => s.status)
  const webLockEnabled = useWebLockStore((s) => s.enabled)
  const activeCompany = useActiveCompanyInstance()
  const companySession = useActiveInstanceSession()
  const policy = useEffectiveInstancePolicy()
  const hidden = useSettingsStore((s) => s.settings.privacy.hideAccount)
  const cloudOff = useCloudOff()
  const selfName = useThisComputerName()
  // The served web client signs in to no account: the card names the host it shows, as the row does.
  const plain = isWeb && !isHosted
  const noAccount = plain || cloudOff
  const webHost = useWebHostStore((s) => s.host)
  const connection = useClock((now) => (webHost ? connectionText(ts, webHost, now) : ''))
  const info = useAppInfo()
  const help = useHelpItems(close, policy.allowPublicEgress)
  useOverlayPresence(true, { dismissible: true })
  useMenuClose(close)
  useEffect(() => {
    closeFootPopovers('account')
  }, [])
  useEffect(() => {
    if (!noAccount) void checkAccount()
  }, [noAccount])

  const then = (run: () => void) => () => {
    close()
    run()
  }
  const lock: AccountEntry[] = []
  if (isWeb && webLockEnabled) {
    lock.push({
      id: 'web-lock',
      label: t('account.lockWeb'),
      icon: <MenuIcon icon={SquareLock02Icon} />,
      shortcut: formatShortcut('Mod+Shift+L'),
      onSelect: then(() => triggerWebLock()),
    })
  }

  const signedIn = !noAccount && status?.state === 'signed-in' ? status : null
  const signingIn = !noAccount && status?.state === 'signing-in'
  const signedOut = !noAccount && status?.state === 'signed-out'
  const usage = useUsageItems(signedIn, close)
  const themed = useThemeComponent('menu.account')

  // The one thing to do without an account, under the header.
  const prompt: AccountEntry[] = signedOut
    ? [
        { id: 'sign-in-note', label: t('account.signedOutNote'), heading: true },
        {
          id: 'sign-in',
          label: t('account.signIn'),
          button: 'primary',
          onSelect: then(() => void signIn()),
        },
      ]
    : signingIn
      ? [
          {
            id: 'cancel-sign-in',
            label: t('account.cancelSignIn'),
            icon: <RingSpinner aria-hidden className="size-3.5 border-t-(--control-on)" />,
            button: 'soft',
            onSelect: then(() => void cancelSignIn()),
          },
        ]
      : []

  if (activeCompany) {
    const companySignedIn = companySession?.state === 'signed-in'
    const companySigningIn = companySession?.state === 'signing-in'
    const companyAccount = ty('teamInstances.account.companyAccount')
    const companyName = !companySignedIn
      ? companyAccount
      : hidden
        ? MASK
        : companySession.account?.name?.trim() || companyAccount
    const server: AccountEntry[] = [
      {
        id: 'server-info',
        label: ty('teamInstances.account.serverInfo', { server: activeCompany.name }),
        icon: <MenuIcon icon={ServerStack01Icon} />,
        onSelect: then(() => openTeamServerInfo(activeCompany.id)),
      },
    ]
    // The web client signs in to no company server.
    const session: AccountEntry[] = companySignedIn
      ? [
          {
            id: 'company-sign-out',
            label: ty('teamInstances.account.signOut'),
            icon: <MenuIcon icon={Logout01Icon} />,
            onSelect: then(() => void signOutInstance(activeCompany.id)),
          },
        ]
      : isWeb
        ? []
        : [
            companySigningIn
              ? {
                  id: 'company-cancel-sign-in',
                  label: ty('teamInstances.account.cancelSignIn'),
                  icon: <RingSpinner aria-hidden className="size-3.5 border-t-(--control-on)" />,
                  button: 'soft',
                  onSelect: then(() => void cancelInstanceSignIn(activeCompany.id)),
                }
              : {
                  id: 'company-sign-in',
                  label: ty('teamInstances.account.signIn'),
                  button: 'primary',
                  onSelect: then(() => void signInInstance(activeCompany.id, { toast: true })),
                },
          ]
    return (
      <div
        role="presentation"
        className="kettu-account"
        data-prompt={!companySignedIn && session.length > 0 ? '' : undefined}
      >
        <ProfileMenu
          className="kettu-account__card"
          name={companyName}
          email={ty('teamInstances.account.menuSubtitle', { server: activeCompany.name })}
          avatar={
            <span className="kettu-account__avatar">
              <Icon icon={Building03Icon} size={18} />
            </span>
          }
          items={
            companySignedIn
              ? inGroups(server, help, lock, session)
              : inGroups(session, server, help, lock)
          }
          labels={{ menu: t('account.menuLabel') }}
        />
      </div>
    )
  }

  const leave: AccountEntry[] = [...lock]
  if (signedIn) {
    leave.push({
      id: 'sign-out',
      label: t('account.signOut'),
      icon: <MenuIcon icon={Logout01Icon} />,
      onSelect: then(() => void signOut()),
    })
  }

  // The header edits the profile; not while signed out, self-hosted or with the account hidden.
  const editProfile = signedIn && !hidden ? then(() => openPage(signedIn.manageUrl)) : undefined

  let name: string
  let line: string
  if (noAccount) {
    name = selfName
    // Self-hosted, the card names this computer and its system in place of the account.
    line = plain
      ? connection
      : info
        ? t('account.selfHostedLine', { system: systemName(info.system) })
        : t('account.selfHosted')
  } else if (signingIn) {
    name = t('account.signingInShort')
    line = t('account.signingIn')
  } else {
    name = !identity.name ? t('account.signedOut') : hidden ? MASK : identity.name
    line = !identity.email ? t('account.signedOutLine') : hidden ? MASK : identity.email
  }

  const picture = <Avatar identity={identity} hidden={hidden || noAccount} />
  const groups = [prompt.length > 0 ? prompt : usage, help, leave]
  const own = (
    <div
      role="presentation"
      className="kettu-account"
      data-prompt={prompt.length > 0 ? '' : undefined}
    >
      <ProfileMenu
        className="kettu-account__card"
        name={name}
        tag={PAID_PLANS && signedIn?.plan ? <PlanTag plan={signedIn.plan} /> : undefined}
        email={line}
        avatar={picture}
        items={inGroups(...groups)}
        labels={{ menu: t('account.menuLabel') }}
        onUser={editProfile}
        userLabel={t('account.editProfile')}
      />
    </div>
  )
  if (!themed) return own
  return (
    <ThemedAccountMenu
      of={themed}
      label={t('account.menuLabel')}
      name={name}
      line={line}
      state={
        plain
          ? 'host'
          : cloudOff
            ? 'self-hosted'
            : signingIn
              ? 'signing-in'
              : identity.name
                ? 'signed-in'
                : 'signed-out'
      }
      plan={PAID_PLANS ? (signedIn?.plan ?? null) : null}
      groups={groups}
      picture={picture}
      profile={editProfile && { label: t('account.editProfile'), onPress: editProfile }}
      fallback={own}
    />
  )
}

// A hidden account's name and email, as the masked values elsewhere show them.
const MASK = '•'.repeat(8)

/** The groups that have rows, with a divider between each two. */
function inGroups(...groups: AccountEntry[][]): AccountEntry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, at) =>
      group.map((item, i) => (at > 0 && i === 0 ? { ...item, divider: true } : item)),
    )
}

function PlanTag({ plan }: { plan: AccountPlan }) {
  return (
    <span className="kettu-account__plan" data-paid={isPaidPlan(plan) ? '' : undefined}>
      {plan.name}
    </span>
  )
}

/** Devices and cloud storage, and points where accounts earn them; a row stays with a dash until its value is read. */
function useUsageItems(
  status: Extract<AccountStatus, { state: 'signed-in' }> | null,
  close: () => void,
): AccountEntry[] {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  if (!status) return []
  const { devices, storage, points } = accountValues(status, storageBytes)

  const row = (
    id: 'devices' | 'storage' | 'points',
    icon: IconSvgElement,
    value: ReactNode,
    say: (label: string) => string | undefined,
    amount: AccountEntry['amount'],
  ): AccountEntry => {
    const label = ts(`account.${id}.name`)
    return {
      id,
      label,
      icon: <MenuIcon icon={icon} />,
      value: value ?? (
        <span className="kettu-account__value" data-unread="">
          —
        </span>
      ),
      amount,
      ariaLabel: say(label),
      onSelect: () => {
        close()
        openSettingsRow('account', null, id)
      },
    }
  }
  const usageRow = (id: 'devices' | 'storage', icon: IconSvgElement, value: UsageValue | null) =>
    row(
      id,
      icon,
      value && (
        <span className="kettu-account__value" data-level={value.level}>
          {value.used}
          <span> / {value.limit}</span>
        </span>
      ),
      (label) =>
        !value
          ? undefined
          : value.limit === UNLIMITED
            ? t('account.usedUnlimited', { label, used: value.used })
            : t('account.usedOf', { label, used: value.used, limit: value.limit }),
      value,
    )
  const balance = points === null ? null : t('account.points', { points })
  return [
    usageRow('devices', LaptopPhoneSyncIcon, devices),
    usageRow('storage', CloudIcon, storage),
    ...(ACCOUNT_POINTS && (points !== null || (status.plan === null && status.usage === null))
      ? [
          row(
            'points',
            Award01Icon,
            balance && <span className="kettu-account__value">{balance}</span>,
            (label) => (balance ? t('account.valueOf', { label, value: balance }) : undefined),
            balance === null ? null : { used: balance },
          ),
        ]
      : []),
  ]
}

function MenuIcon({ icon }: { icon: Parameters<typeof Icon>[0]['icon'] }) {
  return <Icon icon={icon} size={16} />
}

/** The account's picture or initial, or a person without an account or with it hidden. */
function Avatar({ identity, hidden }: { identity: Identity; hidden: boolean }) {
  return (
    <AccountPicture account={hidden ? null : identity.account}>
      <span className="kettu-account__avatar">
        {identity.initial && !hidden ? identity.initial : <Icon icon={UserIcon} size={18} />}
      </span>
    </AccountPicture>
  )
}

/** Usage, which the sidebar may hide, then help, laid open: what's new with the version, the keyboard shortcuts, the docs and the star. */
function useHelpItems(close: () => void, allowPublicEgress = true): AccountEntry[] {
  const { t, i18n } = useTranslation(['sidebar', 'usage'])
  const status = useUpdatesStore((s) => s.status)
  const info = useAppInfo()
  const state = status?.state
  const latest =
    state && 'version' in state ? state.version : (status?.current ?? info?.version ?? null)
  const star = useStarMenuItem()
  const showShortcutsKey = useFormattedShortcut('showShortcuts')
  return [
    {
      id: 'usage',
      label: t('usage:nav.usage'),
      icon: <MenuIcon icon={PieChartIcon} />,
      onSelect: () => {
        close()
        openUsage()
      },
    },
    {
      id: 'whats-new',
      label: t('sidebar:account.whatsNew'),
      icon: <MenuIcon icon={News01Icon} />,
      // Not a shortcut, which phones hide.
      note: latest ?? undefined,
      onSelect: () => {
        close()
        const target = resolveUpdateStatusReleaseNotesTarget(status)
        if (target) {
          openReleaseNotes(target)
        } else {
          openPage(RELEASES_URL)
        }
      },
    },
    {
      id: 'shortcuts',
      label: t('sidebar:account.shortcuts'),
      icon: <MenuIcon icon={KeyboardIcon} />,
      shortcut: showShortcutsKey,
      onSelect: () => {
        close()
        showShortcuts(true)
      },
    },
    ...(allowPublicEgress
      ? [
          {
            id: 'docs',
            label: t('sidebar:account.docs'),
            icon: <MenuIcon icon={Book02Icon} />,
            note: '↗',
            onSelect: () => {
              close()
              openPage(siteUrl('/docs/', i18n.language))
            },
          },
          star,
        ]
      : []),
  ]
}
