// One-click Personal Assistant setup dialog: creates a prefilled assistant Bot or pins an
// existing Bot as the host's default Personal Assistant, with full loading/empty/error states.

import { useMemo, useState, type KeyboardEvent } from 'react'
import { AlertCircleIcon, SparklesIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { BOT_NAME_CHARS, DEFAULT_BOT_LIMITS, type BotAvatar as BotAvatarSpec } from '@shared/bots'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { toast } from '@renderer/components/ui/toast'
import { resolveHostDefaultAgent } from '@renderer/features/session/new-session/default-agent'
import { Glyph } from '@renderer/features/shell/glyph'
import { useAgentsStore } from '@renderer/stores/agents'
import { botsOn, useBotsStore } from '@renderer/stores/bots'
import { useHostDefaultAgent } from '@renderer/stores/host-scope'
import { openBot, openSettings } from '@renderer/stores/view'
import { BotAvatar } from './bot-avatar'
import { useBotAgentChoices } from './bot-page-model'
import {
  formatPersonalActionError,
  pickPersonalHandle,
  setPersonalSetupDismissed,
} from './personal-agent'
import './personal-agent.css'

const ASSISTANT_AVATAR: BotAvatarSpec = { kind: 'preset', preset: 'owl', palette: 'indigo' }

export function PersonalSetupDialog({
  hostId,
  open,
  onOpenChange,
}: {
  hostId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation('yuyu')
  const byId = useBotsStore((s) => s.byId)
  const homes = useBotsStore((s) => s.homes)
  const createBot = useBotsStore((s) => s.create)
  const setPersonal = useBotsStore((s) => s.setPersonal)

  const existingBots = useMemo(
    () =>
      botsOn(byId, homes, hostId)
        .filter((bot) => !bot.relocatedTo)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [byId, homes, hostId],
  )
  const agents = useBotAgentChoices(hostId)
  const hostDefault = useHostDefaultAgent(hostId)
  const defaultAgent = useAgentsStore((s) => resolveHostDefaultAgent(hostId, s, hostDefault))
  const startAgent = agents.find((a) => a.id === defaultAgent) ?? agents[0] ?? null

  const [mode, setMode] = useState<'create' | 'pick'>('create')
  const [name, setName] = useState(() => t('personalAgent.setup.defaultName'))
  const [pickedBotId, setPickedBotId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Remember a newly created Bot ID if `createBot` succeeded but `setPersonal` failed, so retrying
  // never creates a duplicate Bot.
  const [createdBot, setCreatedBot] = useState<{ id: string; name: string } | null>(null)

  const effectiveMode = existingBots.length === 0 ? 'create' : mode
  const selectedBotId =
    pickedBotId && existingBots.some((bot) => bot.id === pickedBotId) ? pickedBotId : null

  const handlePickKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const isNext = event.key === 'ArrowDown' || event.key === 'ArrowRight'
    const isPrev = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
    if (!isNext && !isPrev && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
    )
    if (radios.length === 0) return
    event.preventDefault()
    const focusedIndex = radios.indexOf(document.activeElement as HTMLButtonElement)
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? radios.length - 1
          : isNext
            ? focusedIndex < 0
              ? 0
              : (focusedIndex + 1) % radios.length
            : focusedIndex <= 0
              ? radios.length - 1
              : focusedIndex - 1
    const targetBtn = radios[nextIndex]
    targetBtn?.focus()
    targetBtn?.click()
  }

  const resetAndClose = () => {
    if (busy) return
    setError(null)
    setCreatedBot(null)
    onOpenChange(false)
  }

  const submit = async () => {
    if (busy) return
    setError(null)

    if (effectiveMode === 'pick') {
      if (!selectedBotId) return
      setBusy(true)
      try {
        await setPersonal({ botId: selectedBotId, routingMode: 'auto', hostId })
        setPersonalSetupDismissed(hostId, false)
        const chosen = byId[selectedBotId]
        toast(t('personalAgent.setDone', { name: chosen?.name ?? '' }))
        onOpenChange(false)
        openBot(selectedBotId)
      } catch (err) {
        setError(formatPersonalActionError(err))
      } finally {
        setBusy(false)
      }
      return
    }

    if (!startAgent) return
    const trimmedName = name.trim() || t('personalAgent.setup.defaultName')
    setBusy(true)
    try {
      let target = createdBot
      if (!target) {
        const handle = pickPersonalHandle(
          trimmedName,
          existingBots.map((bot) => bot.handle),
          t('personalAgent.setup.defaultHandle'),
        )
        const roleMarkdown = t('personalAgent.setup.defaultRole')
        const created = await createBot(
          {
            name: trimmedName,
            handle,
            description: t('personalAgent.setup.defaultDescription'),
            avatar: ASSISTANT_AVATAR,
            agentId: startAgent.id,
            model: null,
            effort: null,
            grants: [],
            limits: DEFAULT_BOT_LIMITS,
            roleMarkdown,
          },
          hostId,
        )
        target = { id: created.id, name: created.name }
        setCreatedBot(target)
      }
      await setPersonal({ botId: target.id, routingMode: 'auto', hostId })
      setPersonalSetupDismissed(hostId, false)
      toast(t('personalAgent.setup.createdToast', { name: target.name }))
      setCreatedBot(null)
      onOpenChange(false)
      openBot(target.id)
    } catch (err) {
      setError(formatPersonalActionError(err))
    } finally {
      setBusy(false)
    }
  }

  const canSubmit =
    effectiveMode === 'pick'
      ? Boolean(selectedBotId)
      : Boolean(startAgent && (name.trim().length > 0 || createdBot !== null))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetAndClose()
      }}
    >
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Glyph icon={SparklesIcon} size={17} className="text-(--control-on)" />
            {t('personalAgent.setup.dialogTitle')}
          </DialogTitle>
          <DialogDescription>{t('personalAgent.setup.dialogDesc')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {existingBots.length > 0 && (
            <div
              className="kpa-setup-modes"
              role="radiogroup"
              aria-label={t('personalAgent.setup.dialogTitle')}
            >
              <button
                type="button"
                role="radio"
                aria-checked={effectiveMode === 'create'}
                data-active={effectiveMode === 'create' ? '' : undefined}
                className="kpa-setup-mode"
                disabled={busy}
                onClick={() => {
                  setMode('create')
                  setError(null)
                }}
              >
                <b>{t('personalAgent.setup.modeCreate')}</b>
                <span>{t('personalAgent.setup.modeCreateDesc')}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={effectiveMode === 'pick'}
                data-active={effectiveMode === 'pick' ? '' : undefined}
                className="kpa-setup-mode"
                disabled={busy}
                onClick={() => {
                  setMode('pick')
                  setError(null)
                }}
              >
                <b>{t('personalAgent.setup.modePick')}</b>
                <span>{t('personalAgent.setup.modePickDesc')}</span>
              </button>
            </div>
          )}

          {effectiveMode === 'create' ? (
            !startAgent ? (
              <div className="rounded-lg bg-(--bg-subtle) p-3.5 text-small">
                <p className="font-medium text-(--text-primary)">
                  {t('personalAgent.setup.noAgentTitle')}
                </p>
                <p className="mt-1 text-(--text-tertiary)">
                  {t('personalAgent.setup.noAgentDesc')}
                </p>
                <div className="mt-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="dialog"
                    onClick={() => {
                      resetAndClose()
                      openSettings('agents')
                    }}
                  >
                    {t('personalAgent.setup.openAgentSettings')}
                  </Button>
                </div>
              </div>
            ) : (
              <label className="flex flex-col gap-1.5">
                <span className="text-small font-medium text-(--text-secondary)">
                  {t('personalAgent.setup.nameLabel')}
                </span>
                <Input
                  autoFocus
                  value={name}
                  maxLength={BOT_NAME_CHARS}
                  disabled={busy}
                  placeholder={t('personalAgent.setup.defaultName')}
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (event.key === 'Enter' && canSubmit) {
                      event.preventDefault()
                      void submit()
                    }
                  }}
                />
              </label>
            )
          ) : (
            <div className="flex flex-col gap-2">
              <div
                className="kpa-dialog-list"
                role="radiogroup"
                aria-label={t('personalAgent.setup.pickPlaceholder')}
                onKeyDown={handlePickKeyDown}
              >
                {existingBots.map((bot, idx) => {
                  const selected = bot.id === selectedBotId
                  const isTabStop = selectedBotId !== null ? selected : idx === 0
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={isTabStop ? 0 : -1}
                      data-selected={selected ? '' : undefined}
                      className="kpa-option"
                      disabled={busy}
                      onClick={() => setPickedBotId(bot.id)}
                    >
                      <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={24} />
                      <span className="kpa-option__main">
                        <span className="kpa-option__title">
                          <span className="truncate">{bot.name}</span>
                          <span className="text-caption text-(--text-tertiary)">@{bot.handle}</span>
                        </span>
                        {bot.description && (
                          <span className="kpa-option__desc">{bot.description}</span>
                        )}
                      </span>
                      {selected && (
                        <Glyph
                          icon={Tick02Icon}
                          size={15}
                          className="shrink-0 text-(--control-on)"
                        />
                      )}
                    </button>
                  )
                })}
              </div>
              <p className="text-caption text-(--text-tertiary)">
                {t('personalAgent.setup.pickUnchangedNote')}
              </p>
            </div>
          )}

          {error && (
            <div className="kpa-dialog-err" role="alert">
              <Glyph icon={AlertCircleIcon} size={15} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1">{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="dialog"
            disabled={busy}
            onClick={resetAndClose}
          >
            {t('personalAgent.setup.cancel')}
          </Button>
          <Button
            type="button"
            size="dialog"
            disabled={!canSubmit || busy}
            onClick={() => void submit()}
          >
            {busy
              ? t('personalAgent.setup.creating')
              : error
                ? t('personalAgent.setup.retry')
                : t('personalAgent.setup.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
