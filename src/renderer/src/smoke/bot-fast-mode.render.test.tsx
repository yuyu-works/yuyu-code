// Regression tests for #12356: exposing Fast Mode / speed tier in the Bot new-chat
// AgentModelPicker when the selected agent and model support it, hiding it when unsupported
// or outside new-chat mode, and propagating serviceTier into BotChatStart overrides.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentId, ConfigOption } from '@shared/thread'
import { SINCE_KETTU_0_2_0 } from '@shared/yuyu/kettu-version'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { AgentModelPicker, type AgentChoice } from '@renderer/features/bots/agent-model-picker'
import { prepareBotChat, resetBotPreparedForTests } from '@renderer/features/bots/bot-prepared'
import { StartAgentPicker } from '@renderer/features/bots/start-agent-picker'
import * as host from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
import { forgetHostAgents, setHostAgents, useAgentsStore } from '@renderer/stores/agents'
import { botChatStartOverride, resolveBotEmptyStart, useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const CODEX = 'codex' as AgentId

const FAST_BOOLEAN_OPT: ConfigOption = {
  id: 'fast-mode',
  name: 'Fast mode',
  category: 'model_config',
  type: 'boolean',
  value: false,
}

const MODEL_OPT: ConfigOption = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  value: 'gpt-5.4',
  choices: [
    { value: 'gpt-5.4', name: 'GPT-5.4' },
    { value: 'gpt-5.3-mini', name: 'GPT-5.3 Mini' },
  ],
}

beforeEach(() => {
  document.documentElement.dataset.reduceMotion = 'always'
  applyLanguage('en')
  seedStores()
  useAgentsStore.setState((s) => ({
    ...s,
    loaded: true,
    order: [CODEX],
    byId: {
      ...s.byId,
      [CODEX]: {
        ...(s.byId[CODEX] ?? {
          id: CODEX,
          harnessId: 'codex',
          harnessName: 'Codex',
          name: 'Codex',
          state: 'ready',
          disabled: false,
          cli: true,
          capabilities: {},
          account: { kind: 'account', label: 'Pro' },
        }),
        state: 'ready',
        disabled: false,
      } as never,
    },
  }))
  useAgentOptionsStore.setState({
    loaded: true,
    byId: {
      [CODEX]: {
        agentId: CODEX,
        config: [MODEL_OPT, FAST_BOOLEAN_OPT],
        levels: {},
        speeds: { 'gpt-5.4': FAST_BOOLEAN_OPT },
        noSpeeds: ['gpt-5.3-mini'],
        remembered: {},
        observedAt: 1,
      },
    },
    hosts: {},
    firstReads: {},
  })
})

afterEach(() => {
  cleanup()
  useAgentOptionsStore.setState({ loaded: false, byId: {}, hosts: {}, firstReads: {} })
})

describe('Bot chat speeds on paired computers', () => {
  const home = 'studio'
  const botId = host.botKey(home, 'paired-bot')
  const choice = { agentId: CODEX, model: 'gpt-5.4', effort: 'high', mode: 'plan' }

  function setVersion(version: string) {
    const status = useHostsStore.getState().status!
    useHostsStore.setState({
      status: {
        ...status,
        hosts: status.hosts!.map((h) => (h.id === home ? { ...h, version } : h)),
      },
    })
  }

  beforeEach(() => {
    setHostAgents(home, [useAgentsStore.getState().byId[CODEX]!])
    useAgentOptionsStore.setState((s) => ({ hosts: { [home]: s.byId } }))
    useBotsStore.setState({ homes: { [botId]: home } })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetBotPreparedForTests()
    forgetHostAgents(home)
    host.forgetBotHost(botId, home)
    useBotsStore.setState({ homes: {}, emptyStart: {} })
  })

  it.each([
    { version: '0.2.17', supported: false },
    { version: SINCE_KETTU_0_2_0, supported: true },
  ])('gates the channel speed picker on $version', async ({ version, supported }) => {
    setVersion(version)
    const bot = { ...useBotsStore.getState().byId['release-bot']!, id: botId, model: choice.model }
    render(
      <TooltipProvider>
        <StartAgentPicker bot={bot} start={null} onChange={vi.fn()} />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(Boolean(screen.queryByRole('switch', { name: /Fast mode/i }))).toBe(supported)
  })

  it.each([
    { version: '0.2.17', serviceTier: 'fast', supported: false },
    { version: '0.2.18', serviceTier: 'default', supported: false },
    { version: '', serviceTier: 'fast', supported: false },
    { version: SINCE_KETTU_0_2_0, serviceTier: 'fast', supported: true },
    { version: SINCE_KETTU_0_2_0, serviceTier: 'default', supported: true },
  ])('gates $serviceTier on $version', async ({ version, serviceTier, supported }) => {
    setVersion(version)
    const bot = { ...useBotsStore.getState().byId['release-bot']!, id: 'paired-bot' }
    const request = vi
      .spyOn(host, 'hostAt')
      .mockResolvedValueOnce({ preparedId: null })
      .mockResolvedValue({ bot, sessionId: 'started' })
    const start = { ...choice, serviceTier }
    const expected = supported ? { ...start } : choice
    await prepareBotChat({ hostId: home, botId, chatId: 'main', ...start, level: 'read' })
    await useBotsStore.getState().sendMain(botId, 'main', 'Hello', { start })
    await useBotsStore.getState().sendChat(botId, 'side', 'Hi', { start })
    expect(request.mock.calls).toStrictEqual([
      [home, 'bots.prepareChat', { botId, chatId: 'main', start: expected }],
      [home, 'bots.sendChat', { botId, chatId: 'main', text: 'Hello', start: expected }],
      [home, 'bots.sendChat', { botId, chatId: 'side', text: 'Hi', start: expected }],
    ])
    expect(start.serviceTier).toBe(serviceTier)
  })

  it('omits a saved tier on old channel and webhook hosts without changing the draft', async () => {
    setVersion('0.2.17')
    const bot = { ...useBotsStore.getState().byId['release-bot']!, id: 'paired-bot' }
    const request = vi.spyOn(host, 'hostAt').mockResolvedValue(bot)
    const start = { ...choice, serviceTier: 'fast' }
    const store = useBotsStore.getState()
    await store.bindChannel(botId, 'plugin:demo:chat', { start })
    await store.updateWebhook(botId, 'hook', { start })
    expect(request.mock.calls[0]?.[2]).toMatchObject({ binding: { start: choice } })
    expect(request.mock.calls[1]?.[2]).toMatchObject({ changes: { start: choice } })
    expect(request.mock.calls[0]?.[2]).not.toHaveProperty('binding.start.serviceTier')
    expect(request.mock.calls[1]?.[2]).not.toHaveProperty('changes.start.serviceTier')
    expect(start.serviceTier).toBe('fast')
  })

  it('remembers a speed-only change to a draft after picking its model', () => {
    setVersion(SINCE_KETTU_0_2_0)
    const key = `${botId}:main`
    const { setEmptyStart } = useBotsStore.getState()
    setEmptyStart(key, { ...choice, serviceTier: 'fast' })
    setEmptyStart(key, { ...choice, serviceTier: 'default' })
    expect(useBotsStore.getState().emptyStart[key]).toEqual({ ...choice, serviceTier: 'default' })
  })
})

describe('#12356 Bot new-chat AgentModelPicker Fast Mode toggle', () => {
  it('shows Fast mode toggle when allowServiceTier is set and selected model supports it, and updates serviceTier', async () => {
    const onChange = vi.fn<(next: AgentChoice) => void>()
    render(
      <TooltipProvider>
        <AgentModelPicker
          hostId={null}
          owner="Dev Bot"
          allowServiceTier
          value={{ agentId: CODEX, model: 'gpt-5.4', effort: null, serviceTier: null }}
          onChange={onChange}
        />
      </TooltipProvider>,
    )
    await settle()

    // Open the picker popover.
    fireEvent.click(screen.getByRole('button'))
    await settle()

    const fastSwitch = screen.getByRole('switch', { name: /Fast mode/i })
    expect(fastSwitch.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(fastSwitch)
    expect(onChange).toHaveBeenCalledWith({
      agentId: CODEX,
      model: 'gpt-5.4',
      effort: null,
      serviceTier: 'fast',
    })
  })

  it('hides Fast mode toggle when selected model is in noSpeeds or allowServiceTier is false', async () => {
    const onChange = vi.fn()
    const unsupported = render(
      <TooltipProvider>
        <AgentModelPicker
          hostId={null}
          owner="Dev Bot"
          allowServiceTier
          value={{ agentId: CODEX, model: 'gpt-5.3-mini', effort: null, serviceTier: null }}
          onChange={onChange}
        />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(screen.queryByRole('switch', { name: /Fast mode/i })).toBeNull()
    unsupported.unmount()

    // Without allowServiceTier (e.g. Bot settings), Fast mode stays hidden even on gpt-5.4.
    render(
      <TooltipProvider>
        <AgentModelPicker
          hostId={null}
          owner="Dev Bot"
          value={{ agentId: CODEX, model: 'gpt-5.4', effort: null }}
          onChange={onChange}
        />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(screen.queryByRole('switch', { name: /Fast mode/i })).toBeNull()
  })

  it('includes serviceTier in botChatStartOverride only when explicitly set', () => {
    const bot = { agentId: CODEX, model: 'gpt-5.4', effort: null }
    const defaultStart = resolveBotEmptyStart(bot, null)
    expect(botChatStartOverride(bot, defaultStart)).toBeUndefined()

    const fastStart = { ...defaultStart, serviceTier: 'fast' }
    expect(botChatStartOverride(bot, fastStart)).toEqual({
      agentId: CODEX,
      model: 'gpt-5.4',
      effort: null,
      serviceTier: 'fast',
    })
  })
})
