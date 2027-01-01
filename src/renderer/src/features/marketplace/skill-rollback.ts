import { Undo02Icon } from '@hugeicons/core-free-icons'
import type { MarketSkill, SkillRecentUpdate } from '@shared/marketplace'
import { i18n } from '@renderer/lib/i18n'
import type { HostScope } from '@renderer/stores/host-scope'
import { rollBackSkill } from './actions'
import { marketWhen } from './market-facts'
import type { ItemAction } from './market-item'
import { skillVersion } from './model'
import { isPluginItem } from './plugin-model'

export interface SkillRollbackPrompt {
  when: string
  action: () => Promise<void>
}

export function skillRollbackAction(
  scope: HostScope,
  skill: MarketSkill,
  name: string,
  previous: SkillRecentUpdate | undefined,
  disabled: boolean,
  ask: (prompt: SkillRollbackPrompt) => void,
): ItemAction | null {
  if (!previous || skill.source === 'local' || isPluginItem(skill.id)) return null
  const t = i18n.getFixedT(null, 'marketplace')
  const version = previous.fromVersion
  const when = marketWhen(t, previous.updatedAt)
  return {
    label:
      version && version !== skill.version
        ? t('plugin.menu.rollBackTo', { version: skillVersion(version) })
        : t('plugin.menu.rollBack'),
    line: when,
    icon: Undo02Icon,
    disabled,
    onSelect: () =>
      ask({
        when,
        action: async () => {
          await rollBackSkill(scope, skill.id, name, previous.updatedAt)
        },
      }),
  }
}
