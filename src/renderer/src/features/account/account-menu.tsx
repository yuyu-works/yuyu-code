<<<<<<< HEAD
import { AccountPicture } from '@renderer/components/avatar-picture'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
import { useEffect, type ReactNode } from 'react'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import {
  Award01Icon,
  Book02Icon,
<<<<<<< HEAD
  Building03Icon,
  ComputerIcon,
  HelpCircleIcon,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  ComputerIcon,
  HelpCircleIcon,
=======
  CloudIcon,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  KeyboardIcon,
  LaptopPhoneSyncIcon,
  Logout01Icon,
  News01Icon,
<<<<<<< HEAD
  PaintBoardIcon,
  ServerStack01Icon,
  Settings01Icon,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  PaintBoardIcon,
  Settings01Icon,
=======
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  SquareLock02Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
<<<<<<< HEAD
import { useTeamText } from '@renderer/features/team/team-i18n'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
import type { AccountPlan, AccountStatus } from '@shared/account'
import { accountValues, isPaidPlan, UNLIMITED, type UsageValue } from '@shared/account-usage'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { RELEASES_URL, resolveUpdateStatusReleaseNotesTarget } from '@shared/updates'
import { siteUrl } from '@shared/yuyu/brand'
import { Icon } from '@renderer/components/affect/app-shell'
import { ProfileMenu, type ProfileMenuItem } from '@renderer/components/affect/profile-menu'
import { RingSpinner } from '@renderer/components/ui/spinner'
import { connectionText } from '@renderer/features/settings/host-text'
import { useCloudOff } from '@renderer/lib/cloud'
import { storageBytes } from '@renderer/lib/format'
import { formatShortcut, isHosted, isWeb } from '@renderer/lib/platform'
import { useFormattedShortcut } from '@renderer/lib/shortcuts'
import { useAppInfo } from '@renderer/lib/use-app-info'
<<<<<<< HEAD
import { cancelSignIn, signIn, signOut, useAccountStore } from '@renderer/stores/account'
import {
  cancelInstanceSignIn,
  signInInstance,
  signOutInstance,
  useActiveCompanyInstance,
  useActiveInstanceSession,
  useEffectiveInstancePolicy,
} from '@renderer/stores/instances'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { cancelSignIn, signIn, signOut, useAccountStore } from '@renderer/stores/account'
=======
import { useClock } from '@renderer/lib/use-now'
import {
  cancelSignIn,
  checkAccount,
  signIn,
  signOut,
  useAccountStore,
} from '@renderer/stores/account'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { useOverlayPresence } from '@renderer/stores/overlays'
import { useSettingsStore } from '@renderer/stores/settings'
import { openReleaseNotes, useUpdatesStore } from '@renderer/stores/updates'
<<<<<<< HEAD
import { openSettings, openTeamServerInfo, showShortcuts } from '@renderer/stores/view'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { openSettings, showShortcuts } from '@renderer/stores/view'
=======
import { openSettingsRow, showShortcuts } from '@renderer/stores/view'
import { useWebHostStore } from '@renderer/stores/web-host'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { triggerWebLock, useWebLockStore } from '@renderer/stores/web-lock'
import { systemName, type Identity } from './model'
import { useMenuClose } from './menu-close'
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
<<<<<<< HEAD
  const { t: ty } = useTeamText()
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  const { t: ts } = useTranslation('settings')
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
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
    if (!noAccount) void checkAccount()
  }, [noAccount])

  const then = (run: () => void) => () => {
    close()
    run()
  }
<<<<<<< HEAD
  const settingsShortcut = useFormattedShortcut('settings')

  if (activeCompany) {
    const companySignedIn = companySession?.state === 'signed-in'
    const companySigningIn = companySession?.state === 'signing-in'
    const displayName = companySignedIn
      ? hidden
        ? '•'.repeat(8)
        : companySession.account?.name?.trim() || ty('teamInstances.account.companyAccount')
      : ty('teamInstances.account.companyAccount')
    const subtitle = ty('teamInstances.account.menuSubtitle', { server: activeCompany.name })
    const companyItems: ProfileMenuItem[] = [
      {
        id: 'server-info',
        label: ty('teamInstances.account.serverInfo', { server: activeCompany.name }),
        icon: <MenuIcon icon={ServerStack01Icon} />,
        onSelect: then(() => openTeamServerInfo(activeCompany.id)),
      },
      {
        id: 'mode',
        label: t('account.theme'),
        control: <ColorMode />,
        divider: true,
      },
      {
        id: 'settings',
        label: t('account.settings'),
        icon: <MenuIcon icon={Settings01Icon} />,
        shortcut: settingsShortcut,
        divider: true,
        onSelect: then(() => openSettings()),
      },
      {
        id: 'help',
        label: t('account.help'),
        icon: <MenuIcon icon={HelpCircleIcon} />,
        submenu: help,
      },
      ...(companySignedIn
        ? [
            {
              id: 'company-sign-out',
              label: ty('teamInstances.account.signOut'),
              icon: <MenuIcon icon={Logout01Icon} />,
              divider: true,
              onSelect: then(() => void signOutInstance(activeCompany.id)),
            },
          ]
        : !isWeb
          ? [
              {
                id: 'company-sign-in',
                label: companySigningIn
                  ? ty('teamInstances.account.cancelSignIn')
                  : ty('teamInstances.account.signIn'),
                icon: <MenuIcon icon={Login01Icon} />,
                divider: true,
                onSelect: then(
                  () =>
                    void (companySigningIn
                      ? cancelInstanceSignIn(activeCompany.id)
                      : signInInstance(activeCompany.id)),
                ),
              },
            ]
          : []),
    ]
    return (
      <div role="presentation" className="kettu-account">
        <ProfileMenu
          className="kettu-account__card"
          name={displayName}
          email={subtitle}
          avatar={
            <span className="kettu-account__avatar">
              <Icon icon={Building03Icon} size={18} />
            </span>
          }
          items={companyItems}
          labels={{ menu: t('account.menuLabel') }}
        />
      </div>
    )
  }
  const manageUrl = status?.state === 'signed-in' ? status.manageUrl : null
  // The header edits the profile; not while signed out, self-hosted or with the account hidden.
  const editProfile =
    manageUrl && !cloudOff && !hidden ? then(() => openPage(manageUrl)) : undefined
  const account: ProfileMenuItem[] =
    (isWeb && !isHosted) || cloudOff || !status
      ? []
      : status.state === 'signed-in'
        ? [
            {
              id: 'sign-out',
              label: t(isHosted ? 'account.signOutHosted' : 'account.signOut'),
              icon: <MenuIcon icon={Logout01Icon} />,
              divider: true,
              onSelect: then(() => void signOut()),
            },
          ]
        : [
            {
              id: 'sign-in',
              label:
                status.state === 'signing-in' ? t('account.cancelSignIn') : t('account.signIn'),
              icon: <MenuIcon icon={Login01Icon} />,
              divider: true,
              onSelect: then(
                () => void (status.state === 'signing-in' ? cancelSignIn() : signIn()),
              ),
            },
          ]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  const manageUrl = status?.state === 'signed-in' ? status.manageUrl : null
  // The header edits the profile; not while signed out, self-hosted or with the account hidden.
  const editProfile =
    manageUrl && !cloudOff && !hidden ? then(() => openPage(manageUrl)) : undefined
  const account: ProfileMenuItem[] =
    (isWeb && !isHosted) || cloudOff || !status
      ? []
      : status.state === 'signed-in'
        ? [
            {
              id: 'sign-out',
              label: t(isHosted ? 'account.signOutHosted' : 'account.signOut'),
              icon: <MenuIcon icon={Logout01Icon} />,
              divider: true,
              onSelect: then(() => void signOut()),
            },
          ]
        : [
            {
              id: 'sign-in',
              label:
                status.state === 'signing-in' ? t('account.cancelSignIn') : t('account.signIn'),
              icon: <MenuIcon icon={Login01Icon} />,
              divider: true,
              onSelect: then(
                () => void (status.state === 'signing-in' ? cancelSignIn() : signIn()),
              ),
            },
          ]
=======
  const signedIn = !noAccount && status?.state === 'signed-in' ? status : null
  const signingIn = !noAccount && status?.state === 'signing-in'
  const signedOut = !noAccount && status?.state === 'signed-out'
  const usage = useUsageItems(signedIn, close)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

  // The one thing to do without an account, under the header.
  const prompt: ProfileMenuItem[] = signedOut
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
<<<<<<< HEAD
  const items: ProfileMenuItem[] = [
    ...addHost,
    {
      id: 'mode',
      label: t('account.theme'),
      control: <ColorMode />,
      divider: addHost.length > 0,
    },
    {
      id: 'settings',
      label: t('account.settings'),
      icon: <MenuIcon icon={Settings01Icon} />,
      shortcut: settingsShortcut,
      divider: true,
      onSelect: then(() => openSettings()),
    },
    {
      id: 'help',
      label: t('account.help'),
      icon: <MenuIcon icon={HelpCircleIcon} />,
      submenu: help,
    },
    ...lockItems,
    ...account,
  ]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

  const settingsShortcut = useFormattedShortcut('settings')
  const items: ProfileMenuItem[] = [
    ...addHost,
    {
      id: 'mode',
      label: t('account.theme'),
      control: <ColorMode />,
      divider: addHost.length > 0,
    },
    {
      id: 'settings',
      label: t('account.settings'),
      icon: <MenuIcon icon={Settings01Icon} />,
      shortcut: settingsShortcut,
      divider: true,
      onSelect: then(() => openSettings()),
    },
    {
      id: 'help',
      label: t('account.help'),
      icon: <MenuIcon icon={HelpCircleIcon} />,
      submenu: help,
    },
    ...lockItems,
    ...account,
  ]
=======

  const leave: ProfileMenuItem[] = []
  if (isWeb && webLockEnabled) {
    leave.push({
      id: 'web-lock',
      label: t('account.lockWeb'),
      icon: <MenuIcon icon={SquareLock02Icon} />,
      shortcut: formatShortcut('Mod+Shift+L'),
      onSelect: then(() => triggerWebLock()),
    })
  }
  if (signedIn) {
    leave.push({
      id: 'sign-out',
      label: t('account.signOut'),
      icon: <MenuIcon icon={Logout01Icon} />,
      onSelect: then(() => void signOut()),
    })
  }
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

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

  return (
    <div
      role="presentation"
      className="kettu-account"
      data-prompt={prompt.length > 0 ? '' : undefined}
    >
      <ProfileMenu
        className="kettu-account__card"
        name={name}
        tag={signedIn?.plan ? <PlanTag plan={signedIn.plan} /> : undefined}
        email={line}
        avatar={<Avatar identity={identity} hidden={hidden || noAccount} />}
        items={inGroups(prompt.length > 0 ? prompt : usage, help, leave)}
        labels={{ menu: t('account.menuLabel') }}
        onUser={editProfile}
        userLabel={t('account.editProfile')}
      />
    </div>
  )
}

// A hidden account's name and email, as the masked values elsewhere show them.
const MASK = '•'.repeat(8)

/** The groups that have rows, with a divider between each two. */
function inGroups(...groups: ProfileMenuItem[][]): ProfileMenuItem[] {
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

/** Devices, cloud storage and points; a row stays with a dash until its value is read. */
function useUsageItems(
  status: Extract<AccountStatus, { state: 'signed-in' }> | null,
  close: () => void,
): ProfileMenuItem[] {
  const { t } = useTranslation('sidebar')
  const { t: ts } = useTranslation('settings')
  if (!status) return []
  const { devices, storage, points } = accountValues(status, storageBytes)

  const row = (
    id: 'devices' | 'storage' | 'points',
    icon: IconSvgElement,
    value: ReactNode,
    say: (label: string) => string | undefined,
  ): ProfileMenuItem => {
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
    )
  const balance = points === null ? null : t('account.points', { points })
  return [
    usageRow('devices', LaptopPhoneSyncIcon, devices),
    usageRow('storage', CloudIcon, storage),
    row(
      'points',
      Award01Icon,
      balance && <span className="kettu-account__value">{balance}</span>,
      (label) => (balance ? t('account.valueOf', { label, value: balance }) : undefined),
    ),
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

<<<<<<< HEAD
/** Help's card: the keyboard shortcuts, what's new, the docs, and the version and computer. */
function useHelpItems(close: () => void, allowPublicEgress = true): ProfileMenuItem[] {
  const { t, i18n } = useTranslation('sidebar')
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** Help's card: the keyboard shortcuts, what's new, the docs, and the version and computer. */
function useHelpItems(close: () => void): ProfileMenuItem[] {
  const { t } = useTranslation('sidebar')
=======
/** Help, laid open: what's new with the version, the keyboard shortcuts, the docs and the star. */
function useHelpItems(close: () => void): ProfileMenuItem[] {
  const { t } = useTranslation('sidebar')
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  const status = useUpdatesStore((s) => s.status)
  const info = useAppInfo()
  const state = status?.state
  const latest =
    state && 'version' in state ? state.version : (status?.current ?? info?.version ?? null)
  const star = useStarMenuItem()
  const showShortcutsKey = useFormattedShortcut('showShortcuts')
  return [
    {
      id: 'whats-new',
      label: t('account.whatsNew'),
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
<<<<<<< HEAD
    ...(allowPublicEgress
      ? [
          {
            id: 'docs',
            label: t('account.docs'),
            icon: <MenuIcon icon={Book02Icon} />,
            onSelect: () => {
              close()
              openPage(siteUrl('/docs/', i18n.language))
            },
          },
          star,
        ]
      : []),
    ...(info
      ? [
          {
            id: 'version',
            label: `${PRODUCT_NAME} ${info.version} · ${name} · ${systemName(info.system)}`,
            heading: true,
            divider: true,
          },
        ]
      : []),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    {
      id: 'docs',
      label: t('account.docs'),
      icon: <MenuIcon icon={Book02Icon} />,
      onSelect: () => {
        close()
        openPage(DOCS_URL)
      },
    },
    star,
    ...(info
      ? [
          {
            id: 'version',
            label: `Kettu ${info.version} · ${name} · ${systemName(info.system)}`,
            heading: true,
            divider: true,
          },
        ]
      : []),
=======
    {
      id: 'shortcuts',
      label: t('account.shortcuts'),
      icon: <MenuIcon icon={KeyboardIcon} />,
      shortcut: showShortcutsKey,
      onSelect: () => {
        close()
        showShortcuts(true)
      },
    },
    {
      id: 'docs',
      label: t('account.docs'),
      icon: <MenuIcon icon={Book02Icon} />,
      note: '↗',
      onSelect: () => {
        close()
        openPage(DOCS_URL)
      },
    },
    star,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  ]
}
