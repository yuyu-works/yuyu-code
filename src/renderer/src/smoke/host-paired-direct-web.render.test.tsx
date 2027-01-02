import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const HOST_A = 'a'.repeat(32)
const baseKettu = window.kettu as unknown as Record<PropertyKey, unknown>

Object.defineProperty(window, 'kettu', {
  configurable: true,
  value: new Proxy(baseKettu, {
    get(target, key) {
      if (key === 'client') return 'web'
      if (key === 'hosted' || key === 'relayPage') return undefined
      return target[key]
    },
  }),
})

let TooltipProvider: typeof import('@renderer/components/ui/tooltip').TooltipProvider
let BotUnavailable: typeof import('@renderer/features/bots/bot-unavailable').BotUnavailable
let loadMarkdown: typeof import('@renderer/features/session/markdown/preload').loadMarkdown
let SafeMarkdown: typeof import('@renderer/features/session/markdown/safe-markdown').SafeMarkdown
let SessionView: typeof import('@renderer/features/session/session-view').SessionView
let applyLanguage: typeof import('@renderer/lib/i18n').applyLanguage
let multiHost: boolean
let useHostsStore: typeof import('@renderer/stores/hosts').useHostsStore
let seedStores: typeof import('./fixtures').seedStores
let settle: typeof import('./fixtures').settle

beforeAll(async () => {
  const [tooltip, bot, preload, md, session, i18n, platform, hosts, fixtures] = await Promise.all([
    import('@renderer/components/ui/tooltip'),
    import('@renderer/features/bots/bot-unavailable'),
    import('@renderer/features/session/markdown/preload'),
    import('@renderer/features/session/markdown/safe-markdown'),
    import('@renderer/features/session/session-view'),
    import('@renderer/lib/i18n'),
    import('@renderer/lib/platform'),
    import('@renderer/stores/hosts'),
    import('./fixtures'),
  ])
  TooltipProvider = tooltip.TooltipProvider
  BotUnavailable = bot.BotUnavailable
  loadMarkdown = preload.loadMarkdown
  SafeMarkdown = md.SafeMarkdown
  SessionView = session.SessionView
  applyLanguage = i18n.applyLanguage
  multiHost = platform.multiHost
  useHostsStore = hosts.useHostsStore
  seedStores = fixtures.seedStores
  settle = fixtures.settle
  await loadMarkdown()
}, 60_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('direct web hostPaired behavior (!multiHost)', () => {
  it('treats other computers as unpaired across Bot, Session, and Markdown links without spinning', async () => {
    expect(multiHost).toBe(false)
    await applyLanguage('en')
    seedStores()
    await settle()
    // Direct web never loads a paired-hosts list, so hosts status stays null.
    useHostsStore.setState({ status: null, kept: [] })

    const remoteRequest = vi.fn(async () => ({ summary: null }))
    Object.assign(baseKettu, {
      hosts: {
        ...(baseKettu.hosts as Record<string, unknown>),
        request: remoteRequest,
      },
    })

    const { container } = render(
      <TooltipProvider>
        <BotUnavailable
          hostId={HOST_A}
          hostName="Box A"
          offline={false}
          hostLoading={false}
          botsLoaded
          retrying={false}
          onRetry={() => {}}
        />
        <SessionView sessionId={`kettu-host:${HOST_A}:job`} embedded />
        <div data-md-ref>
          <SafeMarkdown markdown={`[Other](yuyu://session/${HOST_A}/job)`} inboxHostId={null} />
        </div>
      </TooltipProvider>,
    )
    await settle()

    // Bot page says not paired instead of spinning on loading.
    const botEl = container.querySelector('[data-bot-unavailable]')!
    expect(botEl.getAttribute('data-bot-unavailable')).toBe('unpaired')
    expect(botEl.textContent).toContain('That computer is not paired')
    expect(botEl.textContent).not.toContain('That computer is not paired.')

    // Session page says not paired instead of Host is offline or probing another host.
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('That computer is not paired')
    expect(alert.textContent).not.toContain('That computer is not paired.')
    expect(alert.textContent).toContain('Pair the computer that has this session to open it.')
    expect(remoteRequest).not.toHaveBeenCalled()

    // Markdown link renders inert with an unpaired tooltip rather than a clickable button.
    const mdRef = container.querySelector('[data-md-ref]')!
    expect(mdRef.querySelector('button')).toBeNull()
    expect(mdRef.querySelector('[title*="not paired"]')?.textContent).toBe('Other')
  })
})
