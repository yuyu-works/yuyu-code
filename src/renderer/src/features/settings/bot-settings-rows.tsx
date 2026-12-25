// Inline controls for Settings > Agents > Bots.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Add01Icon, PlugSocketIcon, SparklesIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { sortedBotsForHost } from '@shared/bot-sidebar-dedupe'
import { BOT_CONCURRENT_NUMBER_FIELD } from '@shared/number-field'
import { Icon } from '@renderer/components/affect/app-shell'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import {
  sortWithPersonalFirst,
  useHostSupportsPersonalAgent,
  usePersonalBotId,
} from '@renderer/features/bots/personal-agent'
import '@renderer/features/bots/personal-agent.css'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostScope } from '@renderer/stores/host-scope'
import { closeSettings, openBot, openBotEditor, openMarketplace } from '@renderer/stores/view'
import { ControlError, SetButton, SettingSwitch } from './controls'
import { NumberField } from './number-field'
import { BlockLine } from './rows'
import { useApply } from './use-apply'

const PersonalSetupDialog = lazyPart(() =>
  import('@renderer/features/bots/personal-setup-dialog').then((m) => ({
    default: m.PersonalSetupDialog,
  })),
)

/** Entry row inside Settings > Bots so users can create, open, or extend Bots on the selected host. */
export function BotManageRow({ text }: { text: ReactNode }) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const { hostId } = useHostScope()
  const byId = useBotsStore((s) => s.byId)
  const homes = useBotsStore((s) => s.homes)
  const supportsPersonal = useHostSupportsPersonalAgent(hostId)
  const personalBotId = usePersonalBotId(hostId)
  const [setupOpen, setSetupOpen] = useState(false)

  useEffect(() => {
    if (hostId === null) return
    const state = useBotsStore.getState()
    if (hostId in state.loadedHosts || hostId in state.loadingHosts) return
    void state.load(hostId)
  }, [hostId])

  const quickBots = useMemo(
    () =>
      sortWithPersonalFirst(sortedBotsForHost({ byId, homes, hostId }), personalBotId).slice(0, 3),
    [byId, homes, hostId, personalBotId],
  )

  return (
    <div className="k-bots-manage">
      <BlockLine text={text}>
        {supportsPersonal && !personalBotId && (
          <SetButton
            variant="secondary"
            icon={<Icon icon={SparklesIcon} size={14} />}
            onClick={() => setSetupOpen(true)}
          >
            {t('yuyu:personalAgent.setup.rowTitle')}
          </SetButton>
        )}
        <SetButton
          variant="secondary"
          icon={<Icon icon={PlugSocketIcon} size={14} />}
          onClick={() => {
            closeSettings()
            openMarketplace({ tab: 'plugins', hostId })
          }}
        >
          {t('channels.managePlugins')}
        </SetButton>
        <SetButton
          variant="primary"
          icon={<Icon icon={Add01Icon} size={14} />}
          onClick={() => {
            closeSettings()
            openBotEditor(null, { hostId })
          }}
        >
          {t('newBot')}
        </SetButton>
      </BlockLine>
      {quickBots.length > 0 && (
        <div className="k-bots-manage__list">
          {quickBots.map((bot) => (
            <SetButton
              key={bot.id}
              size="md"
              variant="secondary"
              className="k-bots-manage__bot"
              icon={<BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={16} />}
              onClick={() => {
                closeSettings()
                openBot(bot.id)
              }}
            >
              {bot.name}
              {supportsPersonal && personalBotId === bot.id && (
                <span className="kpa-tag ml-1">{t('yuyu:personalAgent.badge')}</span>
              )}
            </SetButton>
          ))}
        </div>
      )}
      {setupOpen && (
        <PartBoundary>
          <PersonalSetupDialog
            hostId={hostId}
            open={setupOpen}
            onOpenChange={(next) => {
              setSetupOpen(next)
              if (!next && useBotsStore.getState().personalBotByHost[hostId ?? '']) {
                closeSettings()
              }
            }}
          />
        </PartBoundary>
      )}
    </div>
  )
}

/** Host-wide maximum concurrent Bot work sessions select-or-type field (empty = no limit). */
export function BotMaxConcurrentField({ label }: { label: string }) {
  const { useSettingsStore } = useHostScope()
  const value = useSettingsStore((s) => s.settings.bots.maxConcurrent)
  const [apply, error] = useApply()

  return (
    <>
      <ControlError error={error} />
      <NumberField
        label={label}
        value={value}
        spec={BOT_CONCURRENT_NUMBER_FIELD}
        data-number-field="bots-max-concurrent"
        onChange={(next) => apply({ bots: { maxConcurrent: next } })}
      />
    </>
  )
}

/** Switch controlling whether regular session agents may invoke handoff_to_bot. */
export function BotAllowHandoffSwitch({ label }: { label: string }) {
  const { useSettingsStore } = useHostScope()
  const checked = useSettingsStore((s) => s.settings.bots.allowAgentHandoff)
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <SettingSwitch
        label={label}
        checked={checked}
        onChange={(next) => apply({ bots: { allowAgentHandoff: next } })}
      />
    </>
  )
}
