import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RunningSend } from '@shared/settings'
import type { AgentId, ConfigOption, SideChatView } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { clearDraft, readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import LegacySideChat from '@renderer/features/side-window/legacy-side'
import { loadSides, openSide } from '@renderer/features/side-window/side-actions'
import { forgetSessionHost, markSessionLocal } from '@renderer/lib/host'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { useSettingsStore } from '@renderer/stores/settings'
import { setSideOverride, useSideChatStore } from '@renderer/stores/side-chat'
import { useSidesStore } from '@renderer/stores/sides'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const agents = window.kettu.agents
const settings = useSettingsStore.getState().settings
const agentId = 'codex' as AgentId
const mod = window.kettu.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
const config: ConfigOption[] = [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    name: 'Model',
    value: 'first',
    choices: [
      { name: 'First model', value: 'first' },
      { name: 'Second model', value: 'second' },
    ],
  },
  {
    id: 'effort',
    category: 'thought_level',
    type: 'select',
    name: 'Effort',
    value: 'low',
    choices: [
      { name: 'Low', value: 'low' },
      { name: 'High', value: 'high' },
    ],
  },
  { id: 'fast', category: 'model_config', type: 'boolean', name: 'Fast', value: true },
]

afterEach(() => {
  cleanup()
  Object.assign(window.kettu, { agents })
  forgetSessionHost('pinned')
  clearDraft('pinned')
  useAgentOptionsStore.setState(useAgentOptionsStore.getInitialState())
  useAgentProvidersStore.setState(useAgentProvidersStore.getInitialState())
  useSettingsStore.setState({ settings })
  useThreadsStore.setState({ replicas: {} })
  useSideChatStore.setState(useSideChatStore.getInitialState())
  useSidesStore.setState(useSidesStore.getInitialState())
})

async function mount({
  bot = false,
  canSteer = true,
  sendKey = 'enter',
  runningSend = 'steer',
  receipt = Promise.resolve(),
}: {
  bot?: boolean
  canSteer?: boolean
  sendKey?: 'enter' | 'mod-enter'
  runningSend?: RunningSend
  receipt?: Promise<void>
} = {}) {
  seedStores()
  markSessionLocal('pinned')
  useSettingsStore.setState({
    settings: { ...settings, general: { ...settings.general, sendKey, runningSend } },
  })
  const sideChat: SideChatView = {
    route: 'codex',
    answerAgent: null,
    canSteer,
    entries: [
      {
        id: 'answer',
        route: 'codex',
        agentId,
        status: 'answering',
        question: 'First question',
        quote: null,
        answer: '',
        steps: [],
        error: null,
        saw: null,
        askedAt: 1,
        answeredAt: null,
      },
    ],
  }
  const session = { id: 'pinned', agentId, origin: bot ? 'bot_main' : 'user', config, sideChat }
  useThreadsStore.setState({ replicas: { pinned: { state: { session } } } as never })
  const ask = vi.fn<(params: unknown) => Promise<{ outcome: string }>>(async () => {
    await receipt
    return { outcome: 'steered' }
  })
  const request = async (method: string, params: unknown) => {
    if (method === 'sessions.sides') {
      throw Object.assign(new Error('old host'), { code: 'unknown_method' })
    }
    if (method === 'sessions.sideAsk') return ask(params)
    if (method === 'agents.options' || method === 'providers.list') return []
    if (method === 'agentProviders.listAll') return {}
    return { agents: [] }
  }
  Object.assign(window.kettu, { agents: { request } })
  await expect(loadSides('pinned')).resolves.toMatchObject({ way: 'old' })
  render(
    <TooltipProvider>
      <LegacySideChat sessionId="pinned" />
    </TooltipProvider>,
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.change(input, { target: { value: 'More context' } })
  return { input, ask }
}

it('steers only once while waiting for a legacy host and keeps a newer draft', async () => {
  const receipt = Promise.withResolvers<void>()
  const { input, ask } = await mount({ receipt: receipt.promise })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(ask).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: 'Next question' } })
  await act(async () => receipt.resolve())
  expect(ask.mock.calls).toMatchObject([[{ question: 'More context', mode: 'steer' }]])
  expect(input.value).toBe('Next question')
})

it('uses the alternate queue shortcut with the modified Enter preference', async () => {
  const { input, ask } = await mount({ sendKey: 'mod-enter' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(ask).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter', ...mod, shiftKey: true })
  await settle()
  expect(ask.mock.calls).toMatchObject([[{ mode: 'queue' }]])
})

it('falls back to queue for an answer that cannot be steered', async () => {
  const { input, ask } = await mount({ canSteer: false })
  fireEvent.keyDown(input, { key: 'Enter' })
  await settle()
  expect(ask.mock.calls).toMatchObject([[{ mode: 'queue' }]])
})

it('falls back to steer for quick replies from both the side input and /btw', async () => {
  const { input, ask } = await mount({ runningSend: 'quickReply' })
  fireEvent.keyDown(input, { key: 'Enter' })
  await settle()
  fireEvent.change(input, { target: { value: 'Later' } })
  fireEvent.keyDown(input, { key: 'Enter', ...mod })
  await settle()
  act(() => {
    writeDraft('pinned', '/btw Explain')
    openSide('pinned', { command: '/btw Explain', question: 'Explain' })
  })
  await settle()
  expect(ask.mock.calls).toMatchObject([
    [{ question: 'More context', mode: 'steer' }],
    [{ question: 'Later', mode: 'queue' }],
    [{ question: 'Explain', mode: 'steer' }],
  ])
})

it('keeps a refused steer ready for immediate retry with the same shortcut', async () => {
  const { input, ask } = await mount({ runningSend: 'queue' })
  ask.mockRejectedValueOnce(new Error('refused'))
  fireEvent.keyDown(input, { key: 'Enter', ...mod })
  await settle()
  expect(input.value).toBe('More context')
  expect(screen.getByRole('alert').textContent).toContain('refused')
  fireEvent.keyDown(input, { key: 'Enter', ...mod })
  await settle()
  const sent = { mode: 'steer', question: 'More context' }
  expect(ask.mock.calls).toMatchObject([[sent], [sent]])
  expect(input.value).toBe('')
})

it('sends model, effort and explicit fast picks only with the side question', async () => {
  const { ask } = await mount({ runningSend: 'queue' })
  for (const name of ['Second model', 'High', 'Off']) {
    if (!screen.queryByRole('menu')) {
      fireEvent.click(screen.getByRole('button', { name: 'Model' }))
      await settle()
    }
    fireEvent.click(screen.getByRole('menuitemradio', { name }))
    await settle()
  }
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  expect(ask.mock.calls).toMatchObject([
    [{ mode: 'queue', model: 'second', effort: 'high', fast: false }],
  ])
  expect(config[0]?.value).toBe('first')
})

it('uses the same side model for /btw on an older host', async () => {
  const { ask, input } = await mount()
  const command = '/btw More detail'
  act(() => {
    setSideOverride('pinned', { model: 'second', effort: 'high', fast: false })
    writeDraft('pinned', command)
    openSide('pinned', { command, question: 'More detail' })
  })
  await settle()
  expect(ask.mock.calls).toMatchObject([
    [{ question: 'More detail', model: 'second', effort: 'high', fast: false }],
  ])
  expect(readDraft('pinned')).toBe('')
  expect(input.value).toBe('More context')
})

it('keeps Bot main chat questions on the original queue path', async () => {
  const { ask } = await mount({ bot: true })
  act(() => setSideOverride('pinned', { model: 'second' }))
  expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  expect(ask.mock.calls).toMatchObject([[{ mode: 'queue' }]])
  expect(ask.mock.calls[0]?.[0]).not.toHaveProperty('model')
})
