// Settings, Notifications as data.

import { SUBSCRIPTION_NOTICES } from '@shared/subscription-expiry'
import { Notification01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useHostContext } from '@renderer/lib/host-features'
import { isMac, isWeb } from '@renderer/lib/platform'
import { usePlanLimitNotices } from '@renderer/web/push'
import { IslandManageRow } from './island-row'
import { NotificationSoundRow } from './notification-sound-row'
import { usePluginChannelRows } from './plugin-channels'
import { usePluginNoticeRows } from './plugin-notices'
import { useIslandDescription } from './island-state'
import { GroupNote } from './rows'
import type { RowDef, SectionDef } from './model'
import {
  NotificationPreview,
  NotificationSwitch,
  NotificationToastDuration,
  WebNotificationsNote,
  WebPlanLimitSwitch,
} from './notification-controls'
import { PromptCacheDropNotice, PromptCacheExpiryNotice } from './conversation-controls'
import { group } from './section-group'

export function useNotificationsSection(): SectionDef {
  const { t } = useTranslation('settings')
  const onHost = useHostContext()
  const when = group('when', t('notifications.groups.when'))
  const inSession = group('in-session', t('notifications.groups.inSession'))
  const how = group('how', t('notifications.groups.how'))
  const islandDescription = useIslandDescription()
  const channelRows = usePluginChannelRows()
  const noticeRows = usePluginNoticeRows()
  const offersPlanLimits = usePlanLimitNotices((hosts) => hosts.size > 0)
  const planLimits: RowDef = {
    id: 'plan-limits',
    setting: 'notifications.plan-limits',
    group: when,
    render: () =>
      isWeb ? (
        <WebPlanLimitSwitch label={t('notifications.planLimits.name')} />
      ) : (
        <NotificationSwitch field="planLimits" label={t('notifications.planLimits.name')} />
      ),
  }
  const rows: RowDef[] = [
    {
      id: 'preview',
      setting: 'notifications.preview',
      // The preview stands on the page with its test button, as a notification would.
      group: group('preview', t('notifications.groups.preview'), {
        unlabeled: true,
        plain: true,
        note: (
          <>
            <GroupNote>{t(isWeb ? 'notifications.footerWeb' : 'notifications.footer')}</GroupNote>
            {isWeb && <WebNotificationsNote />}
          </>
        ),
      }),
      layout: 'custom',
      render: () => <NotificationPreview />,
    },
    {
      id: 'permission',
      setting: 'notifications.permission',
      group: when,
      render: () => (
        <NotificationSwitch field="permission" label={t('notifications.permission.name')} />
      ),
    },
    {
      id: 'turn-ended',
      setting: 'notifications.turn-ended',
      group: when,
      render: () => (
        <NotificationSwitch field="turnEnded" label={t('notifications.turnEnded.name')} />
      ),
    },
    {
      id: 'routines',
      setting: 'notifications.routines',
      group: when,
      render: () => (
        <NotificationSwitch field="routines" label={t('notifications.routines.name')} />
      ),
    },
    {
      id: 'error',
      setting: 'notifications.error',
      group: when,
      render: () => <NotificationSwitch field="error" label={t('notifications.error.name')} />,
    },
    {
      id: 'sub-sessions',
      setting: 'notifications.sub-sessions',
      group: when,
      render: () => (
        <NotificationSwitch field="subSessions" label={t('notifications.subSessions.name')} />
      ),
    },
    {
      id: 'bot-work',
      setting: 'notifications.bot-work',
      group: when,
      render: () => <NotificationSwitch field="botWork" label={t('notifications.botWork.name')} />,
    },
    ...(isWeb
      ? offersPlanLimits
        ? [planLimits]
        : []
      : [
          {
            id: 'updates',
            setting: 'notifications.updates' as const,
            group: when,
            render: () => (
              <NotificationSwitch field="updates" label={t('notifications.updates.name')} />
            ),
          },
          planLimits,
          ...(SUBSCRIPTION_NOTICES
            ? [
                {
                  id: 'subscription-expiry',
                  setting: 'notifications.subscription-expiry' as const,
                  group: when,
                  render: () => (
                    <NotificationSwitch
                      field="subscriptionExpiry"
                      label={t('notifications.subscriptionExpiry.name')}
                    />
                  ),
                },
              ]
            : []),
          {
            id: 'plugins',
            setting: 'notifications.plugins' as const,
            group: when,
            render: () => (
              <NotificationSwitch field="plugins" label={t('notifications.plugins.name')} />
            ),
          },
        ]),
    ...noticeRows,
    {
      id: 'prompt-cache-drop-notice',
      setting: 'general.prompt-cache-drop-notice',
      group: inSession,
      render: () => <PromptCacheDropNotice label={t('general.promptCacheDropNotice.name')} />,
    },
    {
      id: 'prompt-cache-expiry-notice',
      setting: 'conversation.prompt-cache-expiry-notice',
      group: inSession,
      render: () => (
        <PromptCacheExpiryNotice label={t('conversation.promptCacheExpiryNotice.name')} />
      ),
    },
    {
      id: 'toast-duration',
      setting: 'notifications.toast-duration',
      group: how,
      render: () => <NotificationToastDuration label={t('notifications.toastDuration.name')} />,
    },
    {
      id: 'sound',
      setting: 'notifications.sound',
      group: how,
      layout: 'block',
      render: (text) => <NotificationSoundRow text={text} />,
    },
  ]
  // 灵动岛统一收口为指向 Marketplace 单一家园的克制状态行；哪些系统显示由设置目录决定。
  if (!isWeb) {
    rows.push({
      id: 'island',
      setting: 'notifications.island',
      group: how,
      description: islandDescription,
      layout: 'custom',
      render: () => <IslandManageRow />,
    })
  }
  const badge = isMac ? t('notifications.badge.nameDock') : t('notifications.badge.nameTaskbar')
  rows.push(
    {
      id: 'badge',
      setting: 'notifications.badge',
      group: how,
      render: () => <NotificationSwitch field="badge" label={badge} />,
    },
    ...channelRows,
  )
  return {
    id: 'notifications',
    title: t('sections.notifications'),
    description: t('pages.notifications', onHost),
    icon: Notification01Icon,
    rows,
  }
}
