import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SideChatAgent } from '@shared/agent-host'
import {
  decodeProviderModelChoice,
  encodeProviderModelChoice,
  isKettuManagedModelChoice,
  resolveProviderEffortOption,
} from '@shared/agent-providers'
import { harnessOf } from '@shared/agents'
import { carriedLevel } from '@shared/effort'
import { offeredProviderModels } from '@shared/providers'
import { findSpeedOption, translateSpeedValue } from '@shared/speed-option'
import type { AgentId } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { useLevelName } from '@renderer/features/session/composer/level-name'
import { isSelect } from '@renderer/features/session/composer/options'
import { preparedConfig, withOwnModels } from '@renderer/features/session/new-session/start-options'
import { host, sessionHost } from '@renderer/lib/host'
import { nameWords } from '@renderer/lib/host-words'
import {
  loadAgentOptions,
  optionsLoaded,
  optionsOn,
  readHostAgentOptions,
  useAgentOptionsStore,
} from '@renderer/stores/agent-options'
import {
  ensureHostModelProviders,
  hostProviderStateOf,
  usableBoundProvidersFor,
  useAgentProvidersStore,
} from '@renderer/stores/agent-providers'
import { agentName } from '@renderer/stores/agents'
import {
  FOLLOW_SESSION_OVERRIDE,
  setSideOverride,
  type SideConfigOverride,
} from '@renderer/stores/side-chat'
import { useThreadsStore } from '@renderer/stores/threads'

/** The old protocol keeps all picks on the side question, including a different answering agent. */
export function LegacySideControls({
  sessionId,
  agentId,
  own,
  override,
  disabled,
}: {
  sessionId: string
  agentId: AgentId
  own: boolean
  override: SideConfigOverride
  disabled: boolean
}) {
  const { t } = useTranslation('composer')
  const levelName = useLevelName()
  const hostId = sessionHost(sessionId)
  const [others, setOthers] = useState<SideChatAgent[]>([])
  const read = useRef(0)
  const target = own && override.agentId ? override.agentId : agentId
  const sessionConfig = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.config)
  const sessionProvider = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.provider)
  const cached = useAgentOptionsStore((s) => optionsOn(s, hostId)[target])
  const sources = useAgentProvidersStore((s) => hostProviderStateOf(s.byHost, hostId))

  function refresh(open: boolean) {
    if (!open) return
    ensureHostModelProviders(hostId)
    if (!optionsLoaded(useAgentOptionsStore.getState(), hostId)) {
      void (hostId === null ? loadAgentOptions() : readHostAgentOptions(hostId)).catch(() => {})
    }
    if (!own) return
    const turn = ++read.current
    void host('sessions.sideAgents', { sessionId })
      .then(({ agents }) => {
        if (turn === read.current) setOthers(agents.filter((a) => a.agentId !== agentId))
      })
      .catch(() => {})
  }

  const followsSession = own && target === agentId
  const base =
    followsSession && sessionConfig?.length
      ? withOwnModels(sessionConfig, cached)
      : (cached?.config ?? [])
  const liveModel = base.find((o) => o.category === 'model' && isSelect(o))
  const model = liveModel ?? cached?.config.find((o) => o.category === 'model' && isSelect(o))
  const config = !liveModel && model ? [model, ...base] : base
  const currentModel =
    followsSession && sessionProvider
      ? encodeProviderModelChoice(sessionProvider.providerId, sessionProvider.model)
      : model?.value
  const providers = sources?.providers ?? []
  const bindings = sources?.configs[target]
  const models = bindings?.officialDisabled
    ? []
    : (model?.choices ?? [])
        .filter((c) => !isKettuManagedModelChoice(c))
        .map((c) => ({ value: c.value, name: nameWords(c) }))
  for (const { provider, binding } of usableBoundProvidersFor(target, bindings, providers)) {
    const list = offeredProviderModels(provider)
    const fallback = binding.mainModel?.trim()
    const offered = list.length || !fallback ? list : [{ id: fallback, name: fallback }]
    for (const entry of offered) {
      models.push({
        value: encodeProviderModelChoice(provider.id, entry.id),
        name: `${provider.name} · ${entry.name || entry.id}`,
      })
    }
  }

  function optionsFor(value: string | null) {
    const provider = value && decodeProviderModelChoice(value)
    const options = preparedConfig(
      config,
      cached?.levels ?? {},
      model && value ? { [model.id]: value } : {},
      cached?.noLevels,
      cached?.speeds,
      cached?.noSpeeds,
    )
    const level = options.find((o) => o.category === 'thought_level')
    const effort = provider
      ? resolveProviderEffortOption({
          harnessId: harnessOf(target),
          providerView: { providerId: provider.providerId, model: provider.modelId },
          providerRecord: providers.find((p) => p.id === provider.providerId),
          knownLevels: cached?.levels,
          fallbackOption: undefined,
          pickedValue: undefined,
        })
      : level
    const speed =
      provider || (!value && followsSession && sessionProvider)
        ? undefined
        : findSpeedOption(options)
    return { effort, fast: speed && translateSpeedValue(speed, 'fast', true) !== null }
  }

  const { effort, fast } = optionsFor(override.model)
  const label = models.find((m) => m.value === (override.model ?? currentModel))?.name
  const group = (
    name: string,
    selected: string | null,
    choices: { name: string; value: string }[],
    pick: (value: string | null) => void,
    fallback: string = t('controls.defaultTag'),
  ) => (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{name}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={selected ?? ''} onValueChange={(value) => pick(value || null)}>
        <DropdownMenuRadioItem value="">{fallback}</DropdownMenuRadioItem>
        {choices.map((choice) => (
          <DropdownMenuRadioItem key={choice.value} value={choice.value}>
            {choice.name}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )

  return (
    <DropdownMenu onOpenChange={refresh}>
      <DropdownMenuTrigger
        render={<Button size="sm" variant="outline" className="max-w-full" />}
        disabled={disabled}
        aria-label={t('controls.model')}
      >
        <span className="truncate">{label ?? agentName(target, hostId)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="max-w-72">
        {own &&
          (others.length > 0 || override.agentId) &&
          group(
            t('controls.optionNames.agent'),
            override.agentId,
            others.map((a) => ({ name: a.name, value: a.agentId })),
            (value) =>
              setSideOverride(sessionId, {
                ...FOLLOW_SESSION_OVERRIDE,
                agentId: others.find((a) => a.agentId === value)?.agentId ?? null,
              }),
            agentName(agentId, hostId),
          )}
        {group(t('controls.model'), override.model, models, (model) => {
          const next = optionsFor(model)
          setSideOverride(sessionId, {
            model,
            effort: override.effort && carriedLevel(next.effort, override.effort),
            fast: next.fast ? override.fast : null,
          })
        })}
        {isSelect(effort) &&
          group(
            t('controls.effort'),
            override.effort,
            effort.choices.map(({ value, name }) => ({ value, name: levelName(value, name) })),
            (effort) => setSideOverride(sessionId, { effort }),
          )}
        {fast &&
          group(
            t('controls.fastMode'),
            override.fast === null ? null : String(override.fast),
            [
              { value: 'true', name: t('controls.choices.on') },
              { value: 'false', name: t('controls.choices.off') },
            ],
            (value) =>
              setSideOverride(sessionId, { fast: value === null ? null : value === 'true' }),
          )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
