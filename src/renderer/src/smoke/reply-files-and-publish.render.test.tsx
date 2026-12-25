import { cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  BotChannelReplyEntry as BotChannelReplyItem,
  MarketPublishAsk,
  ThreadEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { checkRows } from '@renderer/features/marketplace/publish-review-model'
import { BotChannelReplyEntry } from '@renderer/features/session/entries/bot-channel-reply-entry'
import { PublishDetails } from '@renderer/features/session/entries/market-publish-entry'
import { applyLanguage } from '@renderer/lib/i18n'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'reply-and-publish-smoke'

MotionGlobalConfig.skipAnimations = true

function seedThread(entries: ThreadEntry[]): void {
  useThreadsStore.setState({
    replicas: {
      [SESSION]: {
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        state: {
          order: entries.map((e) => e.id),
          byId: Object.fromEntries(entries.map((e) => [e.id, e])),
          session: {
            id: SESSION,
            agentId: 'claude-code',
            projectPath: '/Users/me/code/app',
            status: 'awaiting_permission',
            origin: 'user',
            parentId: null,
            title: SESSION,
            commands: [],
            config: [],
            queue: [],
            turnStartedAt: 1,
          },
        },
      },
    } as never,
  })
}

function protectedRoots(): ShadowRoot[] {
  return [...document.querySelectorAll('[data-kettu-protected]')]
    .map((host) => host.shadowRoot)
    .filter((root): root is ShadowRoot => root !== null)
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
    el.remove()
  }
})

describe('BotChannelReplyEntry file names', () => {
  it('wraps long outgoing attachment file names instead of truncating them with ellipsis', async () => {
    const longName =
      '2026-12-26_production_incident_postmortem_and_full_verification_export_final.tar.gz'
    const entry: BotChannelReplyItem = {
      kind: 'bot_channel_reply',
      id: 'reply-long-file',
      botId: 'release-bot',
      replyId: 'rep-1',
      channelKey: 'acme:chat',
      channelTitle: 'Acme Chat',
      chatTitle: 'Release group',
      sendAs: null,
      ask: null,
      state: 'waiting',
      body: 'Here is the report.',
      files: [{ name: longName, size: 4096, kind: 'file' }],
      at: Date.now(),
      after: null,
    }
    seedThread([entry])
    render(
      <TooltipProvider>
        <BotChannelReplyEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()

    const fileRow = protectedRoots()
      .map((root) => root.querySelector('li.ks-bot-reply__file'))
      .find((el) => el !== null)
    expect(fileRow).not.toBeNull()
    const nameSpan = [...fileRow!.querySelectorAll('span')].find(
      (span) => span.textContent === longName,
    )
    expect(nameSpan).toBeTruthy()
    expect(nameSpan!.classList.contains('truncate')).toBe(false)
    expect(nameSpan!.classList.contains('wrap-anywhere')).toBe(true)
  })
})

describe('MarketPublish native-only plugin checks', () => {
  function makeAsk(overrides: Partial<MarketPublishAsk> = {}): MarketPublishAsk {
    return {
      action: 'publish',
      item: {
        name: 'Native Helper',
        slug: 'native-helper',
        kind: 'agent-plugin',
        harness: null,
        description: 'Bundles a native helper binary',
      },
      listingId: null,
      version: '1.0.0',
      previous: null,
      installs: 0,
      visibility: 'public',
      notes: null,
      adds: [],
      runs: [],
      manifest: 'plugin.json',
      folder: '~/plugins/native-helper',
      files: [{ path: 'plugin.json', size: 256 }],
      bytes: 256,
      changes: null,
      publisher: null,
      ...overrides,
    }
  }

  it('does not claim runsNothing when a plugin bundles only a native program', () => {
    const t = ((key: string) => key) as unknown as Parameters<typeof checkRows>[2]
    const cases: [string, Partial<MarketPublishAsk>][] = [
      [
        'plugin.native flag',
        { plugin: { script: null, permissions: [], notes: [], native: true } },
      ],
      ['native permission', { plugin: { script: null, permissions: ['native'], notes: [] } }],
      [
        'native adds group',
        {
          adds: [{ label: 'native', items: ['darwin arm64'] }],
          plugin: { script: null, permissions: [], notes: [] },
        },
      ],
    ]

    for (const [label, overrides] of cases) {
      const ask = makeAsk(overrides)
      const { container } = render(
        <TooltipProvider>
          <PublishDetails entry={ask} details={false} />
        </TooltipProvider>,
      )
      expect(container.textContent, label).not.toContain('Runs nothing on install')
      expect(container.textContent, label).toContain('Within the limits')
      const runsRow = checkRows(ask, [], t).find((row) => row.id === 'runs')
      expect(runsRow?.title, label).not.toBe('publishFlow.review.check.runsNothing')
      cleanup()
    }

    const plain = makeAsk({ plugin: { script: null, permissions: [], notes: [] } })
    const { container } = render(
      <TooltipProvider>
        <PublishDetails entry={plain} details={false} />
      </TooltipProvider>,
    )
    expect(container.textContent).toContain('Runs nothing on install')
    const plainRow = checkRows(plain, [], t).find((row) => row.id === 'runs')
    expect(plainRow?.title).toBe('publishFlow.review.check.runsNothing')
  })
})
