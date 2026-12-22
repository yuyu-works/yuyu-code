// Personal Agent and Auto-routing scope/tags settings blocks inside Bot Settings (#408).
// Hidden completely when the Bot's home host does not advertise `personal-agent-v1`.

import { useMemo, useState, type KeyboardEvent } from 'react'
import { Add01Icon, ArrowRight01Icon, Cancel01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  BOT_ROUTING_EXAMPLE_CHARS,
  BOT_ROUTING_MAX_EXAMPLES,
  BOT_ROUTING_MAX_SPECIALTIES,
  BOT_ROUTING_SPECIALTY_CHARS,
  normalizeBotCollab,
  normalizeBotRoutingProfile,
  type BotChanges,
  type BotRoutingMode,
  type BotRoutingTarget,
  type BotView,
} from '@shared/bots'
import { Icon } from '@renderer/components/affect/app-shell'
import { Input } from '@renderer/components/ui/input'
import { toast } from '@renderer/components/ui/toast'
import {
  ControlError,
  SetButton,
  SettingSelect,
  SettingSwitch,
} from '@renderer/features/settings/controls'
import { EmptyRow, Notice } from '@renderer/features/settings/rows'
import { Glyph } from '@renderer/features/shell/glyph'
import { basename } from '@renderer/lib/format'
import { errorMessage } from '@renderer/lib/host'
import { botsOn, useBotsStore } from '@renderer/stores/bots'
import { useResolveHostLabel } from '@renderer/stores/hosts'
import { openBot, openBotManage } from '@renderer/stores/view'
import { BotAvatar } from './bot-avatar'
import { PlainRow, Section } from './channel-entries'
import {
  partitionAutoRoutePeers,
  useHostSupportsPersonalAgent,
  usePersonalBotId,
  usePersonalRoutingMode,
} from './personal-agent'
import './personal-agent.css'

const NONE_TARGET = '__none__'

function isComposing(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229
}

function encodeTarget(target: BotRoutingTarget | null): string {
  if (!target) return NONE_TARGET
  return `${target.hostId ?? ''}\0${target.projectPath}`
}

function decodeTarget(value: string): BotRoutingTarget | null {
  if (!value || value === NONE_TARGET) return null
  const sep = value.indexOf('\0')
  if (sep < 0) return null
  const hostId = value.slice(0, sep) || null
  const projectPath = value.slice(sep + 1)
  return projectPath ? { hostId, projectPath } : null
}

/**
 * "Personal Assistant" block inside Bot Settings: designate/clear this Bot as the host's
 * Personal Assistant and choose whether it delegates automatically or asks first.
 */
export function PersonalAgentSettingsBlock({ bot, home }: { bot: BotView; home: string | null }) {
  const { t } = useTranslation('yuyu')
  const supported = useHostSupportsPersonalAgent(home)
  const personalBotId = usePersonalBotId(home)
  const routingMode = usePersonalRoutingMode(home)
  const byId = useBotsStore((s) => s.byId)
  const setPersonal = useBotsStore((s) => s.setPersonal)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!supported) return null

  const isPersonal = personalBotId === bot.id
  const otherPersonal = personalBotId && !isPersonal ? byId[personalBotId] : undefined
  const relocated = Boolean(bot.relocatedTo)

  const togglePersonal = async (next: boolean) => {
    if (busy || relocated) return
    setBusy(true)
    setError(null)
    try {
      await setPersonal({
        botId: next ? bot.id : null,
        hostId: home,
      })
      toast(next ? t('personalAgent.setDone', { name: bot.name }) : t('personalAgent.unsetDone'))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const changeMode = async (next: BotRoutingMode) => {
    if (busy || !isPersonal || next === routingMode) return
    setBusy(true)
    setError(null)
    try {
      await setPersonal({
        botId: bot.id,
        routingMode: next,
        hostId: home,
      })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const toggleHint = relocated
    ? t('personalAgent.settings.personalRelocatedHint')
    : otherPersonal
      ? t('personalAgent.settings.personalSwitchHint', { name: otherPersonal.name })
      : t('personalAgent.settings.personalToggleHint')

  return (
    <Section label={t('personalAgent.settings.personalSection')}>
      <div data-personal-settings-block="">
        {error && (
          <div className="px-3.5 pt-2.5">
            <ControlError error={error} />
          </div>
        )}
        <PlainRow
          lead={<Icon icon={SparklesIcon} size={16} />}
          name={t('personalAgent.settings.personalToggle')}
          line={toggleHint}
        >
          <SettingSwitch
            label={t('personalAgent.settings.personalToggle')}
            checked={isPersonal}
            disabled={busy || relocated}
            onChange={(next) => void togglePersonal(next)}
          />
        </PlainRow>
        {isPersonal && (
          <PlainRow
            name={t('personalAgent.settings.routingModeLabel')}
            line={t('personalAgent.settings.routingModeHint')}
          >
            <SettingSelect<BotRoutingMode>
              label={t('personalAgent.settings.routingModeLabel')}
              value={routingMode}
              disabled={busy}
              options={[
                { value: 'auto', label: t('personalAgent.settings.routingModeAuto') },
                { value: 'confirm', label: t('personalAgent.settings.routingModeConfirm') },
              ]}
              onChange={(next) => void changeMode(next)}
            />
          </PlainRow>
        )}
      </div>
    </Section>
  )
}

/**
 * "Auto-routing scope & tags" block inside Bot Settings:
 * - For the Personal Assistant itself, lists the specialist Bots currently in auto-routing scope.
 * - For specialist Bots, lets the user toggle auto-routing, edit specialty tags (up to 8),
 *   example trigger phrases (up to 5), and default authorized project target.
 */
export function BotAutoRoutingSettingsBlock({
  bot,
  home,
  onSave,
  onJumpToAccess,
}: {
  bot: BotView
  home: string | null
  onSave: (changes: BotChanges) => Promise<BotView | null>
  onJumpToAccess: () => void
}) {
  const { t } = useTranslation('yuyu')
  const supported = useHostSupportsPersonalAgent(home)
  const personalBotId = usePersonalBotId(home)
  const byId = useBotsStore((s) => s.byId)
  const homes = useBotsStore((s) => s.homes)
  const resolveHostLabel = useResolveHostLabel(home)

  const [tagDraft, setTagDraft] = useState('')
  const [tagError, setTagError] = useState<string | null>(null)
  const [exampleDraft, setExampleDraft] = useState('')
  const [saving, setSaving] = useState(false)

  const isPersonal = personalBotId === bot.id
  const routing = useMemo(() => normalizeBotRoutingProfile(bot.routing), [bot.routing])
  const collab = useMemo(() => normalizeBotCollab(bot.collab), [bot.collab])

  const peers = useMemo(() => botsOn(byId, homes, home), [byId, homes, home])
  const scopePartition = useMemo(
    () => (isPersonal ? partitionAutoRoutePeers(peers, bot.id) : { enabled: [], excluded: [] }),
    [isPersonal, peers, bot.id],
  )

  const projectOptions = useMemo(() => {
    const grants = Array.isArray(bot.grants) ? bot.grants : []
    const seen = new Set<string>()
    const items: { value: string; label: string }[] = []
    for (const grant of grants) {
      if ((grant.kind !== 'project' && grant.kind !== 'folder') || !grant.path) continue
      const encoded = encodeTarget({ hostId: grant.hostId, projectPath: grant.path })
      if (seen.has(encoded)) continue
      seen.add(encoded)
      const projectName = grant.name || basename(grant.path) || grant.path
      const hostName = resolveHostLabel(grant.hostId, '')
      items.push({
        value: encoded,
        label: hostName ? `${projectName} · ${hostName}` : projectName,
      })
    }
    return items
  }, [bot.grants, resolveHostLabel])

  if (!supported) return null

  const saveRouting = async (patch: Partial<typeof routing>): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    try {
      const updated = await onSave({ routing: { ...routing, ...patch } })
      return updated !== null
    } finally {
      setSaving(false)
    }
  }

  if (isPersonal) {
    return (
      <Section
        label={t('personalAgent.settings.routingSection')}
        count={scopePartition.enabled.length || undefined}
      >
        <div data-personal-routing-scope="">
          <PlainRow
            name={t('personalAgent.settings.scopeOverviewTitle')}
            line={t('personalAgent.settings.scopeOverviewHint')}
          />
          {scopePartition.enabled.length === 0 ? (
            <div className="k-row">
              <EmptyRow title={t('personalAgent.settings.scopeOverviewEmpty')} />
            </div>
          ) : (
            <div className="kpa-scope-list">
              {scopePartition.enabled.map((peer) => {
                const tags = peer.routing?.specialties ?? []
                return (
                  <button
                    key={peer.id}
                    type="button"
                    className="kpa-scope-item"
                    onClick={() => {
                      openBot(peer.id)
                      openBotManage(peer.id, 'triggers')
                    }}
                  >
                    <BotAvatar avatar={peer.avatar} name={peer.name} botId={peer.id} size={22} />
                    <span className="kpa-scope-item__main">
                      <span className="kpa-scope-item__name">{peer.name}</span>
                      {tags.length > 0 && (
                        <span className="kpa-scope-item__tags">
                          {tags.slice(0, 5).map((tag) => (
                            <span key={tag} className="kpa-scope-item__tag">
                              {tag}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                    <Glyph icon={ArrowRight01Icon} size={14} className="text-(--text-tertiary)" />
                  </button>
                )
              })}
            </div>
          )}
          {scopePartition.excluded.length > 0 && (
            <div className="px-3.5 pb-3 text-caption text-(--text-tertiary)">
              {t('personalAgent.settings.scopeOverviewSkipped', {
                count: scopePartition.excluded.length,
              })}
            </div>
          )}
        </div>
      </Section>
    )
  }

  const blockedByPrivate =
    collab.private && (!personalBotId || !collab.exceptions.includes(personalBotId))
  const blockedByHandoff = !collab.private && !collab.acceptHandoffs
  const autoRouteDisabled = blockedByPrivate || blockedByHandoff

  const addSpecialty = () => {
    const clean = tagDraft.replace(/\s+/g, ' ').trim().slice(0, BOT_ROUTING_SPECIALTY_CHARS)
    if (!clean) return
    if (routing.specialties.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      setTagError(t('personalAgent.settings.specialtiesDuplicate'))
      return
    }
    if (routing.specialties.length >= BOT_ROUTING_MAX_SPECIALTIES) return
    setTagError(null)
    void saveRouting({ specialties: [...routing.specialties, clean] }).then((saved) => {
      if (saved) setTagDraft('')
    })
  }

  const removeSpecialty = (tag: string) => {
    setTagError(null)
    void saveRouting({ specialties: routing.specialties.filter((item) => item !== tag) })
  }

  const addExample = () => {
    const clean = exampleDraft.replace(/\s+/g, ' ').trim().slice(0, BOT_ROUTING_EXAMPLE_CHARS)
    if (!clean) return
    if (routing.examples.length >= BOT_ROUTING_MAX_EXAMPLES) return
    if (routing.examples.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      setExampleDraft('')
      return
    }
    void saveRouting({ examples: [...routing.examples, clean] }).then((saved) => {
      if (saved) setExampleDraft('')
    })
  }

  const removeExample = (example: string) => {
    void saveRouting({ examples: routing.examples.filter((item) => item !== example) })
  }

  const currentTargetValue = encodeTarget(routing.defaultTarget)
  const targetOptions = [
    { value: NONE_TARGET, label: t('personalAgent.settings.defaultTargetNone') },
    ...projectOptions,
    // Keep any previously saved target selectable if grants changed, so the select never drops silently.
    ...(routing.defaultTarget && !projectOptions.some((o) => o.value === currentTargetValue)
      ? [
          {
            value: currentTargetValue,
            label: basename(routing.defaultTarget.projectPath) || routing.defaultTarget.projectPath,
          },
        ]
      : []),
  ]

  return (
    <Section label={t('personalAgent.settings.routingSection')}>
      <div data-personal-routing-block="">
        {blockedByPrivate && (
          <div className="px-3.5 pt-3">
            <Notice variant="info" title={t('personalAgent.settings.routingBlockedPrivate')} />
          </div>
        )}
        {blockedByHandoff && (
          <div className="px-3.5 pt-3">
            <Notice variant="info" title={t('personalAgent.settings.routingBlockedHandoff')} />
          </div>
        )}

        <PlainRow
          name={t('personalAgent.settings.routingAccept')}
          line={t('personalAgent.settings.routingAcceptHint', { name: bot.name })}
        >
          <SettingSwitch
            label={t('personalAgent.settings.routingAccept')}
            checked={!autoRouteDisabled && routing.acceptAutoRoute}
            disabled={saving || autoRouteDisabled}
            onChange={(next) => void saveRouting({ acceptAutoRoute: next })}
          />
        </PlainRow>

        <div className="k-row kpa-tags-field">
          <div className="flex flex-col gap-0.5">
            <span className="text-ui font-medium text-(--text-primary)">
              {t('personalAgent.settings.specialtiesLabel')}
            </span>
            <span className="text-small text-(--text-tertiary)">
              {t('personalAgent.settings.specialtiesHint', {
                count: routing.specialties.length,
                max: BOT_ROUTING_MAX_SPECIALTIES,
              })}
            </span>
          </div>

          {routing.specialties.length > 0 ? (
            <div className="kbm-chips">
              {routing.specialties.map((tag) => (
                <span key={tag} className="kbm-chip">
                  {tag}
                  <button
                    type="button"
                    className="kbm-chip__x"
                    disabled={saving}
                    aria-label={t('personalAgent.settings.specialtiesRemove', { tag })}
                    onClick={() => removeSpecialty(tag)}
                  >
                    <Icon icon={Cancel01Icon} size={11} />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span className="text-small text-(--text-tertiary)">
              {t('personalAgent.settings.specialtiesEmpty')}
            </span>
          )}

          {routing.specialties.length < BOT_ROUTING_MAX_SPECIALTIES && (
            <div className="kpa-tags-input">
              <Input
                value={tagDraft}
                maxLength={BOT_ROUTING_SPECIALTY_CHARS}
                disabled={saving}
                aria-label={t('personalAgent.settings.specialtiesLabel')}
                placeholder={t('personalAgent.settings.specialtiesPlaceholder')}
                onChange={(event) => {
                  setTagDraft(event.target.value)
                  if (tagError) setTagError(null)
                }}
                onKeyDown={(event) => {
                  if (isComposing(event)) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addSpecialty()
                  }
                }}
              />
              <SetButton
                variant="secondary"
                icon={<Icon icon={Add01Icon} size={14} />}
                disabled={saving || tagDraft.trim().length === 0}
                onClick={addSpecialty}
              >
                {t('personalAgent.settings.specialtiesAdd')}
              </SetButton>
            </div>
          )}
          <ControlError error={tagError} />
        </div>

        <div className="k-row kpa-tags-field">
          <div className="flex flex-col gap-0.5">
            <span className="text-ui font-medium text-(--text-primary)">
              {t('personalAgent.settings.examplesLabel')}
            </span>
            <span className="text-small text-(--text-tertiary)">
              {t('personalAgent.settings.examplesHint', {
                name: bot.name,
                count: routing.examples.length,
                max: BOT_ROUTING_MAX_EXAMPLES,
              })}
            </span>
          </div>

          {routing.examples.length > 0 && (
            <div className="kpa-examples-list">
              {routing.examples.map((example) => (
                <div key={example} className="kpa-example-item">
                  <span>{example}</span>
                  <button
                    type="button"
                    className="kbm-chip__x"
                    disabled={saving}
                    aria-label={t('personalAgent.settings.examplesRemove')}
                    onClick={() => removeExample(example)}
                  >
                    <Icon icon={Cancel01Icon} size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {routing.examples.length < BOT_ROUTING_MAX_EXAMPLES && (
            <div className="kpa-tags-input">
              <Input
                value={exampleDraft}
                maxLength={BOT_ROUTING_EXAMPLE_CHARS}
                disabled={saving}
                aria-label={t('personalAgent.settings.examplesLabel')}
                placeholder={t('personalAgent.settings.examplesPlaceholder')}
                onChange={(event) => setExampleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (isComposing(event)) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addExample()
                  }
                }}
              />
              <SetButton
                variant="secondary"
                icon={<Icon icon={Add01Icon} size={14} />}
                disabled={saving || exampleDraft.trim().length === 0}
                onClick={addExample}
              >
                {t('personalAgent.settings.specialtiesAdd')}
              </SetButton>
            </div>
          )}
        </div>

        <PlainRow
          name={t('personalAgent.settings.defaultTargetLabel')}
          line={
            projectOptions.length === 0
              ? t('personalAgent.settings.defaultTargetNoGrants')
              : t('personalAgent.settings.defaultTargetHint')
          }
        >
          {projectOptions.length === 0 && !routing.defaultTarget ? (
            <SetButton variant="secondary" onClick={onJumpToAccess}>
              {t('personalAgent.settings.defaultTargetAddGrant')}
            </SetButton>
          ) : (
            <SettingSelect<string>
              label={t('personalAgent.settings.defaultTargetLabel')}
              value={currentTargetValue}
              disabled={saving}
              options={targetOptions}
              onChange={(value) => void saveRouting({ defaultTarget: decodeTarget(value) })}
            />
          )}
        </PlainRow>
      </div>
    </Section>
  )
}
