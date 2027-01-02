import { useTranslation } from 'react-i18next'
import type { BotWorkModel } from '@shared/bots'
import { BOT_WORK_SPEND_FEATURE } from '@shared/remote/protocol'
import { useHostWelcomes } from '@renderer/stores/hosts'
import { AgentModelPicker } from './agent-model-picker'
import { PlainRow } from './entry-rows'

export function WorkModelRow({
  home,
  owner,
  chat,
  work,
  onChange,
}: {
  home: string | null
  owner: string
  chat: BotWorkModel
  work?: BotWorkModel
  onChange: (next: BotWorkModel | null) => void
}) {
  const { t } = useTranslation('bots')
  if (!useHostWelcomes(home, BOT_WORK_SPEND_FEATURE)) return null
  return (
    <PlainRow name={t('manage.workModel')} line={t('manage.workModelHint')}>
      <AgentModelPicker
        hostId={home}
        owner={owner}
        value={work ?? { agentId: chat.agentId, model: chat.model, effort: chat.effort }}
        follow={{ label: t('manage.followChat'), active: !work, onSelect: () => onChange(null) }}
        onChange={({ agentId, model, effort }) => onChange({ agentId, model, effort })}
        side="bottom"
        align="end"
        className="kbs-agent-field"
      />
    </PlainRow>
  )
}
