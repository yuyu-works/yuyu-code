import { act, cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotRequest } from '@shared/bots'
import type { ComputerUseView } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { HandoffTaskRow } from '@renderer/features/bots/bot-handoff-task-row'
import { BotTopBar } from '@renderer/features/bots/bot-workbench'
import { ExternalColumn } from '@renderer/features/bots/external/column'
import ComputerPane from '@renderer/features/computer/computer-pane'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useBrowserStore } from '@renderer/stores/browser'
import {
  remoteDesktopSessionKey,
  resetRemoteDesktopSessionsForTest,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores } from './fixtures'

// happy-dom rejects the control pill's cancelled layout animation on the first frame.
MotionGlobalConfig.skipAnimations = true

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  resetRemoteDesktopSessionsForTest()
  useBotsStore.setState({ requestsById: {} })
  useBrowserStore.setState({ bySession: {} })
  useThreadsStore.setState({ replicas: {} })
  vi.unstubAllGlobals()
})

function showComputer(computer: ComputerUseView) {
  useThreadsStore.setState({
    replicas: { running: { state: { order: [], byId: {}, session: { computer } } } } as never,
  })
  return render(
    <TooltipProvider>
      <ComputerPane panel="running" />
    </TooltipProvider>,
  )
}

it('shows the live local window label without a leading dot', async () => {
  // happy-dom checks the stream type but leaves track enumeration to the fixture.
  const stream = Object.assign(new window.MediaStream(), {
    getTracks: () => [],
    getVideoTracks: () => [],
  })
  const mediaDevices = { getDisplayMedia: async () => stream }
  vi.stubGlobal(
    'navigator',
    new Proxy(navigator, {
      get: (target, key) => (key === 'mediaDevices' ? mediaDevices : Reflect.get(target, key)),
    }),
  )
  const pane = showComputer({ app: 'Notes', window: { id: 1, title: 'Demo' } })
  await act(async () => {})
  const tag = pane.getByText('Live', { selector: '.kp-cph__live' })
  expect(tag.childElementCount).toBe(0)
})

it('shows the remote label without a leading dot after the first frame', () => {
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => ({ send() {}, close() {}, onMessage: () => () => {} }),
    request: vi.fn().mockResolvedValue({ agentOperator: null }),
  })
  const remoteHost = { hostId: 'studio', hostName: 'Studio' }
  const pane = showComputer({ app: 'Notes', remoteHost })
  const key = remoteDesktopSessionKey(remoteHost.hostId)
  act(() => {
    useRemoteDesktopSessionsStore.setState(({ byKey }) => ({
      byKey: { [key]: { ...byKey[key]!, phase: 'live', hasFirstFrame: true } },
    }))
  })
  const tag = pane.getByText('Live', { selector: '.kp-cph__live' })
  expect(tag.childElementCount).toBe(0)
})

it('keeps the waiting count and tint without a dot when the Bot column is closed', () => {
  const bot = { ...useBotsStore.getState().byId['release-bot']!, mainSessionId: 'waiting' }
  const bar = render(
    <TooltipProvider>
      <BotTopBar bot={bot} columnOpen={false} />
    </TooltipProvider>,
  )
  const button = bar.getByRole('button', { name: '1 waiting' })
  expect(button.getAttribute('data-tone')).toBe('fox')
  expect(button.querySelector('.kbp-fdot')).toBeNull()
})

it('keeps an icon for the browser action when a narrow bar hides its label', () => {
  const bot = useBotsStore.getState().byId['release-bot']!
  const browser = { tabs: [{ id: 'tab' }], agentTab: 'tab', control: { kind: 'asks' } }
  useBrowserStore.setState({ bySession: { 'bot-main': browser } as never })
  const { container } = render(
    <TooltipProvider>
      <BotTopBar bot={bot} chatSessionId="bot-main" onToggleBrowser={() => {}} />
    </TooltipProvider>,
  )
  const toggle = container.querySelector('[data-bot-browser-toggle][data-tone="fox"]')!
  expect(toggle.textContent).toContain('Needs you')
  expect(toggle.querySelector('.kbp-fdot')).toBeNull()
  expect(toggle.querySelector('svg')).not.toBeNull()
})

it('keeps a waiting handoff status without a dot', () => {
  const bot = useBotsStore.getState().byId['release-bot']!
  const request = {
    id: 'work',
    status: 'waiting_user',
    source: { kind: 'handoff', handoffId: 'review' },
  } as BotRequest
  useBotsStore.setState({ requestsById: { work: request } })
  const { container } = render(
    <HandoffTaskRow
      bot={bot}
      handoff={{
        id: 'review',
        fromBotId: bot.id,
        toBotId: 'reviewer',
        fromSessionId: 'bot-main',
        title: 'Review',
        chain: ['reviewer'],
        status: 'running',
        createdAt: Date.now(),
        endedAt: null,
      }}
    />,
  )
  const status = container.querySelector('.kbp-it__m')!
  expect(status.textContent).toBeTruthy()
  expect(status.querySelector('.kbp-fdot')).toBeNull()
})

it.each(['idle', 'waiting', 'offline'])('uses a text tag for an %s external Bot', (state) => {
  const bot = useBotsStore.getState().byId['release-bot']!
  const { container } = render(
    <TooltipProvider>
      <ExternalColumn
        bot={state === 'waiting' ? { ...bot, mainSessionId: 'waiting' } : bot}
        provider="muse"
        hostName="Studio"
        offline={state === 'offline'}
        floating={false}
        onClose={() => {}}
      />
    </TooltipProvider>,
  )
  const status = container.querySelector('.kbp-id__st')!
  expect(status.textContent).toContain('Studio')
  expect(status.querySelector('.kbp-fdot, .kbp-idle-dot, .kbp-status-dot')).toBeNull()
})
