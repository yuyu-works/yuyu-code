import { useAccountPicture } from '@renderer/lib/use-avatar'
import { AvatarPicture } from '@renderer/components/avatar-picture'
import { useEffect } from 'react'
import { Building03Icon, Settings01Icon, UserIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useTeamText } from '@renderer/features/team/team-i18n'
import { Icon, type AppShellProps } from '@renderer/components/affect/app-shell'
import { InsecureMark } from '@renderer/features/sidebar/insecure-card'
import { useCloudOff } from '@renderer/lib/cloud'
import { isHosted, isWeb } from '@renderer/lib/platform'
import { useFormattedShortcut } from '@renderer/lib/shortcuts'
import { useAccountStore } from '@renderer/stores/account'
import { useActiveCompanyInstance, useActiveInstanceSession } from '@renderer/stores/instances'
import { useSettingsStore } from '@renderer/stores/settings'
import { setSettingsDot } from '@renderer/stores/updates'
import { openSettings, useViewStore } from '@renderer/stores/view'
import { AccountMenu } from './account-menu'
import { LockButton } from './lock-button'
import { RemoteButton } from './remote-button'
import { identityOf } from './model'
import { PlanRing } from './plan-ring'
import { useSettingsAttention, useThisComputerName } from './use-account'

/**
 * The sidebar's account row for App Shell: who you are on one line, which opens the account menu,
 * then the plan ring, remote access and the Settings gear, each with its own click. The host this
 * window controls is the switcher's at the sidebar's top.
 */
export function useAccountShell(): Pick<
  AppShellProps,
  'user' | 'userMenu' | 'userAction' | 'userTools'
> {
  const { t } = useTranslation('sidebar')
  const { t: ty } = useTeamText()
  const identity = identityOf(useAccountStore((s) => s.status))
  const activeCompany = useActiveCompanyInstance()
  const companySession = useActiveInstanceSession()
  const hidden = useSettingsStore((s) => s.settings.privacy.hideAccount)
  const self = useThisComputerName()
  const attention = useSettingsAttention()
  const cloudOff = useCloudOff()
  const settingsOpen = useViewStore((s) => s.settings.open)
  // Opening Settings is looking at what its dot pointed to.
  useEffect(() => {
    if (settingsOpen) setSettingsDot(false)
  }, [settingsOpen])

  // The served web client signs in to no account, so it names the host it shows; Local mode,
  // signing-in, and signed-out each read their own state directly on the row.
  const plain = isWeb && !isHosted
  const name = plain
    ? self
    : cloudOff
      ? t('account.selfHosted')
      : !identity.name
        ? t('account.signedOut')
        : hidden
          ? MASK
          : identity.name
  const person = plain || cloudOff || !identity.name || hidden
  const picture = useAccountPicture(activeCompany || person ? null : identity.account)
  const settingsShortcut = useFormattedShortcut('settings')

  if (activeCompany) {
    const companyName =
      companySession?.state === 'signed-in'
        ? hidden
          ? MASK
          : companySession.account?.name?.trim() || ty('teamInstances.account.companyAccount')
        : ty('teamInstances.account.companyAccount')
    return {
      user: {
        name: companyName,
        mark: (
          <span className="ui-as-user__initials">
            <Icon icon={Building03Icon} size={12} />
          </span>
        ),
      },
      userMenu: (close) => <AccountMenu identity={identity} close={close} />,
      userAction: {
        icon: Settings01Icon,
        label: attention ? t('account.settingsAttention') : t('account.settings'),
        shortcut: settingsShortcut,
        onClick: () => openSettings(),
        dot: attention,
      },
      userTools: USER_TOOLS,
    }
  }

  return {
    user: {
      name,
      mark: person ? (
        <span className="ui-as-user__initials">
          <Icon icon={UserIcon} size={12} />
        </span>
      ) : picture === null ? undefined : (
        <AvatarPicture picture={picture} className="ui-as-user__initials" />
      ),
    },
    userMenu: (close) => <AccountMenu identity={identity} close={close} />,
    userAction: {
      icon: Settings01Icon,
      label: attention ? t('account.settingsAttention') : t('account.settings'),
      shortcut: settingsShortcut,
      onClick: () => openSettings(),
      dot: attention,
    },
    userTools: USER_TOOLS,
  }
}

const USER_TOOLS = (
  <>
    <InsecureMark />
    <LockButton />
    <PlanRing />
    <RemoteButton />
  </>
)

// A hidden account's name, as the masked values elsewhere show it.
const MASK = '•'.repeat(8)
