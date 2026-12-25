// A channel's page on a host from before roles, which knows one level for everything its groups ask:
// where a message goes, the agent a new chat starts on, the groups taken, how far their work goes
// and how replies go back.

import {
  BOT_GRANT_LEVELS,
  botChannelCeiling,
  botChats,
  botGrantHold,
  type BotChannelBindingPatch,
  type BotChannelView,
  type BotGrantLevel,
  type BotView,
} from '@shared/bots'
import { useTranslation } from 'react-i18next'
import { RadioGroup, RadioGroupItem } from '@renderer/components/ui/radio-group'
import { toast } from '@renderer/components/ui/toast'
import { Pill, SettingSelect } from '@renderer/features/settings/controls'
import { GroupLabel, RowGroup } from '@renderer/features/settings/rows'
import { errorMessage } from '@renderer/lib/host'
import { useBotsStore } from '@renderer/stores/bots'
import { GroupsSection } from './channel-groups'
import { ProjectSelect } from './channel-project-select'
import { useChannelName } from './channel-view'
import { Fact, PlainRow, Section } from './entry-rows'
import { StartAgentPicker } from './start-agent-picker'

function warn(error: unknown): void {
  toast(errorMessage(error), undefined, { tone: 'warning' })
}

/** Sets how far a channel may go. A level the user picks here also settles one on hold. */
async function setChannelLevel(
  bot: BotView,
  channelKey: string,
  maxLevel: BotGrantLevel,
): Promise<void> {
  const { bindChannel, confirmGrant } = useBotsStore.getState()
  const ref = { kind: 'channel', channelKey } as const
  await bindChannel(bot.id, channelKey, { maxLevel })
  if (maxLevel !== 'read' && botGrantHold(bot, ref)) await confirmGrant(bot.id, ref)
}

const REPLY_SENDS = ['review_first', 'auto', 'kettu_only'] as const
const REPLY_HINTS = {
  review_first: ['channel.reviewFirst', 'channel.reviewFirstHint'],
  auto: ['channel.autoReply', 'channel.autoReplyHint'],
  kettu_only: ['channel.kettuOnly', 'channel.kettuOnlyHint'],
} as const

export function ChannelSectionsBeforeRoles({
  bot,
  channel,
}: {
  bot: BotView
  channel: BotChannelView
}) {
  const { t } = useTranslation('bots')
  const bindChannel = useBotsStore((s) => s.bindChannel)
  const binding = bot.channels?.[channel.channelKey]
  const name = useChannelName(channel)
  const { direct, group } = channel.capabilities
  const bind = (patch: BotChannelBindingPatch) =>
    void bindChannel(bot.id, channel.channelKey, patch).catch(warn)
  const start = binding?.start
  const directChat = botChats(bot).find(
    (chat) =>
      chat.kind === 'channel' &&
      !chat.archived &&
      chat.channel?.channelKey === channel.channelKey &&
      chat.channel.direct === true,
  )

  const picker = (
    <StartAgentPicker bot={bot} start={start ?? null} onChange={(next) => bind({ start: next })} />
  )
  const pickerLine = (hint: string) =>
    start?.agentId ? hint : `${t('channel.sameAsBot')} · ${hint}`

  return (
    <>
      {direct && (
        <Section label={t('channel.afterTitle')}>
          <PlainRow
            name={t('channel.whichChat')}
            line={t('channel.whichChatHint', { channel: name, name: bot.name })}
          >
            <Fact>{directChat?.title || t('channel.privateChat', { channel: name })}</Fact>
          </PlainRow>
          {!group && (
            <PlainRow name={t('channel.agentModel')} line={pickerLine(t('channel.agentModelHint'))}>
              {picker}
            </PlainRow>
          )}
          <PlainRow name={t('channel.replyTo')} line={t('channel.replyToHint')}>
            <Fact>{t('channel.replyToValue', { channel: name })}</Fact>
          </PlainRow>
          <PlainRow name={t('channel.level')} line={t('channel.levelOwnerHint')}>
            <Fact>{t('channel.levelOwner')}</Fact>
          </PlainRow>
        </Section>
      )}
      {group && (
        <>
          <Section label={t('channel.agentTitle')}>
            <PlainRow
              name={direct ? t('channel.newChatsUse') : t('channel.newGroupsUse')}
              line={pickerLine(t('channel.newGroupsHint', { name: bot.name }))}
            >
              {picker}
            </PlainRow>
          </Section>
          <GroupsSection bot={bot} channel={channel} />
          <Section label={t('channel.whereTitle')} foot={t('channel.whereFoot')}>
            <PlainRow
              name={t('channel.project')}
              line={t('channel.projectHint', { name: bot.name })}
            >
              <ProjectSelect
                bot={bot}
                project={binding?.project ?? null}
                onChange={(project) => bind({ project })}
              />
            </PlainRow>
            <PlainRow name={t('channel.ceiling')} line={t('channel.ceilingHint')}>
              <SettingSelect
                label={t('channel.ceiling')}
                value={botChannelCeiling(bot, channel.channelKey)}
                className="kbm-select"
                options={BOT_GRANT_LEVELS.map((value) => ({
                  value,
                  label: t(`manage.channelMax.${value}`),
                }))}
                onChange={(next) => void setChannelLevel(bot, channel.channelKey, next).catch(warn)}
              />
            </PlainRow>
          </Section>
          <section aria-label={t('channel.replyTitle')} className="k-group">
            <GroupLabel group={{ id: 'reply', label: t('channel.replyTitle') }} />
            <RowGroup>
              <RadioGroup
                aria-label={t('channel.replyTitle')}
                value={binding?.replyMode ?? 'review_first'}
                onValueChange={(next) => {
                  if (REPLY_SENDS.includes(next as (typeof REPLY_SENDS)[number])) {
                    bind({ replyMode: next as (typeof REPLY_SENDS)[number] })
                  }
                }}
                className="gap-0"
              >
                {REPLY_SENDS.map((mode) => (
                  <label key={mode} className="k-row cursor-pointer">
                    <div className="ui-sg-row kbg-row">
                      <span className="kbg-row__lead">
                        <RadioGroupItem value={mode} />
                      </span>
                      <span className="ui-sg-label">
                        <b>
                          {t(REPLY_HINTS[mode][0])}
                          {mode === 'review_first' && (
                            <Pill tone="primary">{t('channel.recommended')}</Pill>
                          )}
                        </b>
                        <small>{t(REPLY_HINTS[mode][1])}</small>
                      </span>
                    </div>
                  </label>
                ))}
              </RadioGroup>
              <PlainRow name={t('channel.replyLength')} line={t('channel.replyLengthHint')}>
                <SettingSelect
                  label={t('channel.replyLength')}
                  value={binding?.replyLength ?? 'summary'}
                  className="kbm-select"
                  options={(['summary', 'full'] as const).map((value) => ({
                    value,
                    label: t(`channel.lengths.${value}`),
                  }))}
                  onChange={(replyLength) => bind({ replyLength })}
                />
              </PlainRow>
            </RowGroup>
          </section>
        </>
      )}
    </>
  )
}
