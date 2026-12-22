// Settings > Agents > Sessions agents start: optional host-wide limits on concurrent working
// child sessions, reports per user message, and unarchived child sessions (empty = unlimited).

import { useTranslation } from 'react-i18next'
import type { StartedLimitKey } from '@shared/started-sessions'
import type { SettingId } from '@shared/settings-catalog'
import type { GroupDef, RowDef } from './model'
import { useHostScope } from '@renderer/stores/host-scope'
import { useHostSupportsTopLevel } from '@renderer/stores/host-top-level'
import { GroupNote } from './rows'
import { LimitField, TopLevelSwitch } from './started-rows'

const ROWS: readonly { key: StartedLimitKey; setting: SettingId }[] = [
  { key: 'working', setting: 'agents.started-working' },
  { key: 'reports', setting: 'agents.started-reports' },
  { key: 'unarchived', setting: 'agents.started-unarchived' },
]

/** Where new ones show and the group of limits, under Idle sessions. */
export function useStartedSessionRows(): RowDef[] {
  const { t } = useTranslation(['settings', 'yuyu'])
  const { hostId } = useHostScope()
  // An older host has no such setting, and would refuse it.
  const topLevel = useHostSupportsTopLevel(hostId)
  const group: GroupDef = {
    id: 'started-sessions',
    label: t('agents.started.group'),
    note: <GroupNote>{t('agents.started.note')}</GroupNote>,
  }
  const limits = ROWS.map(({ key, setting }): RowDef => ({
    id: `started-${key}`,
    setting,
    group,
    render: () => <LimitField limit={key} label={t(`agents.started.${key}.name`)} />,
  }))
  if (!topLevel) return limits
  return [
    {
      id: 'started-top-level',
      setting: 'agents.started-top-level',
      group,
      render: () => <TopLevelSwitch label={t('yuyu:topLevel.setting.name')} />,
    },
    ...limits,
  ]
}
