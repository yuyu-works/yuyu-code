// Renderer smoke tests for Bot delivery card & Inbox pending-delivery guards:
// - Active (`running`) or triaging (`triaging: true`) deliveries never flash Waiting-for-you buttons or Inbox hand-offs
// - A historical PR number does not mean the pull request is still open
// - No-rule deliveries (`rule: null`, no PR) keep all three actions

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDelivery } from '@shared/bot-delivery'
import type { BotRequest, BotView } from '@shared/bots'
import type { BotDeliveryEntry as BotDeliveryThreadEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { buildInboxSenders } from '@renderer/features/inbox/senders-model'
import { BotDeliveryEntry } from '@renderer/features/session/entries/bot-delivery-entry'
import * as host from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const BOT_ID = 'bot-issue'
const CHAT_ID = 'bot-main-chat'

function makeBot(): BotView {
  return {
    id: BOT_ID,
    name: 'Github Issue',
    handle: 'github-issue',
    description: '',
    roleMarkdown: '',
    agentId: 'codex',
    grants: [],
    limits: { maxConcurrent: 4, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
    paused: false,
    mainSessionId: CHAT_ID,
    defaultChatId: 'main',
    chats: [
      {
        id: 'main',
        kind: 'main',
        sessionId: CHAT_ID,
        title: 'Main',
        archived: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    status: 'idle',
    unread: false,
    activeCount: 0,
    needsYouCount: 0,
    pendingHostCount: 0,
    todayCount: 1,
    memoryCount: 0,
    channelReplies: [],
    grantAsks: [],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as BotView
}

function makeRequest(id: string, status: BotRequest['status'], delivery: BotDelivery): BotRequest {
  return {
    id,
    botId: BOT_ID,
    taskId: `task-${id}`,
    title: 'Fix Kettu#12422',
    prompt: 'Fix #12422',
    source: { kind: 'main', sessionId: CHAT_ID, hostId: null },
    targetHostId: null,
    targetHostName: 'Local Mac',
    targetPlatform: 'darwin',
    projectPath: '/local/repo',
    projectName: 'KettuAI',
    agentId: 'codex',
    level: 'full',
    visibility: 'project',
    worktree: true,
    branch: 'kettu/fix-12422',
    sessionId: `work-${id}`,
    status,
    summary: null,
    error: null,
    dedupKey: null,
    createdAt: 1000,
    updatedAt: 2000,
    startedAt: 1000,
    endedAt: status === 'delivered' ? 2000 : null,
    archivedAt: null,
    worktreeBase: 'dev',
    delivery,
  } as unknown as BotRequest
}

function mountDeliveryCard(request: BotRequest, home: string | null = null, live = true) {
  const entryId = `entry-${request.id}`
  const entry: BotDeliveryThreadEntry = {
    id: entryId,
    kind: 'bot_delivery',
    after: null,
    botId: BOT_ID,
    requestId: request.id,
    title: request.title,
    projectName: request.projectName,
    projectPath: request.projectPath,
    targetHostId: null,
    branch: request.branch,
    sessionId: request.sessionId,
    delivery: request.delivery!,
  }
  useBotsStore.setState({
    byId: { [BOT_ID]: makeBot() },
    homes: { [BOT_ID]: home },
    requestsById: live ? { [request.id]: request } : {},
  })
  useThreadsStore.setState({
    replicas: {
      [CHAT_ID]: {
        state: {
          session: { id: CHAT_ID, status: 'ready' },
          entries: [entry],
          byId: { [entryId]: entry },
        },
      },
    },
  } as never)
  return render(
    <TooltipProvider>
      <BotDeliveryEntry sessionId={CHAT_ID} entryId={entryId} />
    </TooltipProvider>,
  )
}

// yuyu: both quiet and waiting controls live inside the protected card.
function cardActions(request: BotRequest, waiting = false) {
  const view = mountDeliveryCard(request)
  if (!waiting) expect(view.container.querySelector('[data-attn]')).toBeNull()
  const card = queryProtectedEntryControl(`entry-${request.id}`, '.ks-botcard')
  if (!card) throw new Error(`Missing protected delivery card for ${request.id}`)
  expect(card.hasAttribute('data-attn')).toBe(waiting)
  return within(card)
}

const STUCK_WITH_PR: BotDelivery = {
  summary: 'Fix sync dotfile export (#12422)',
  checks: [{ name: 'Tests', ok: true, count: 82 }],
  checksMs: 32_000,
  rule: 'Open a --base dev PR and merge when CI is green.',
  steps: [
    { kind: 'push', state: 'done' },
    { kind: 'pr', state: 'done', pr: 13067 },
    { kind: 'ci', state: 'failed', passed: 8, total: 10 },
    { kind: 'merge', state: 'todo', into: 'dev' },
    { kind: 'cleanup', state: 'todo' },
  ],
  base: 'dev',
  added: 40,
  removed: 8,
  files: 3,
  stoppedAt: 2000,
  reportedAt: 1500,
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
})

describe('Bot delivery card and Inbox pending-delivery guards', () => {
  it('excludes running and triaging deliveries from Inbox pendingDeliveries', () => {
    const bot = makeBot()
    const runningReq = makeRequest('r-running', 'running', STUCK_WITH_PR)
    const triagingReq = makeRequest('r-triaging', 'delivered', { ...STUCK_WITH_PR, triaging: true })
    const stuckReq = makeRequest('r-stuck', 'delivered', STUCK_WITH_PR)

    const onlyActive = buildInboxSenders({
      byId: {},
      hosts: {},
      mutedByHost: {},
      remindersById: {},
      botRequestsById: { [runningReq.id]: runningReq, [triagingReq.id]: triagingReq },
      botsById: { [BOT_ID]: bot },
      sessionsById: {},
      routinesById: {},
      tasksById: {},
      now: 5000,
    })
    expect(onlyActive.senders).toHaveLength(0)
    expect(onlyActive.badge.handOffs).toBe(0)

    const withStuck = buildInboxSenders({
      byId: {},
      hosts: {},
      mutedByHost: {},
      remindersById: {},
      botRequestsById: {
        [runningReq.id]: runningReq,
        [triagingReq.id]: triagingReq,
        [stuckReq.id]: stuckReq,
      },
      botsById: { [BOT_ID]: bot },
      sessionsById: {},
      routinesById: {},
      tasksById: {},
      now: 5000,
    })
    expect(withStuck.senders).toHaveLength(1)
    expect(withStuck.senders[0]!.pendingDeliveries.map((r) => r.id)).toEqual(['r-stuck'])
  })

  it('keeps running and triaging delivery cards out of attention/decision state', () => {
    const running = cardActions(makeRequest('r-run', 'running', STUCK_WITH_PR))
    expect(running.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(running.queryByRole('button', { name: /Merge into dev/i })).toBeNull()
    expect(running.queryByRole('button', { name: /Discard/i })).toBeNull()
    cleanup()

    const triaging = cardActions(
      makeRequest('r-triage', 'delivered', { ...STUCK_WITH_PR, triaging: true }),
    )
    expect(triaging.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(triaging.queryByRole('button', { name: /Merge into dev/i })).toBeNull()
    expect(triaging.queryByRole('button', { name: /Discard/i })).toBeNull()
  })

  it.each(['running', 'delivered'] as const)(
    'keeps actions on a %s delivery from an older Bot home',
    (status) => {
      const home = 'studio'
      const paired = useHostsStore.getState().status!
      useHostsStore.setState({
        status: {
          ...paired,
          hosts: paired.hosts!.map((h) => (h.id === home ? { ...h, version: '0.2.17' } : h)),
        },
      })
      // yuyu: older hosts publish the card before the work turn ends. Accept both chat markers.
      const request = makeRequest('remote', status, {
        ...STUCK_WITH_PR,
        rule: null,
        steps: [],
        stoppedAt: undefined,
        ...(status === 'delivered' ? { passedAt: 2_500, passedInChat: true as const } : {}),
      })
      mountDeliveryCard(request, home)
      const card = within(queryProtectedEntryControl('entry-remote', '.ks-botcard')!)
      expect(card.getByRole('button', { name: /Push and open PR/i })).toBeTruthy()
      expect(card.getByRole('button', { name: /Merge into dev/i })).toBeTruthy()
      expect(card.getByRole('button', { name: /Discard/i })).toBeTruthy()
    },
  )

  it('answers a two-field delivery before the older work record loads', async () => {
    const home = 'studio'
    const request = makeRequest('old-card', 'delivered', {
      summary: 'Ready to deliver',
      reportedAt: 1500,
    } as BotDelivery)
    host.learnBotRequestHost(request.id, home)
    const send = vi.spyOn(host, 'hostAt').mockResolvedValue({ ...request, delivery: STUCK_WITH_PR })
    try {
      mountDeliveryCard(request, home, false)
      const card = within(queryProtectedEntryControl('entry-old-card', '.ks-botcard')!)
      expect(card.getByRole('button', { name: /Discard/i })).toBeTruthy()
      expect(card.getByRole('button', { name: /Push and open PR/i })).toBeTruthy()
      fireEvent.click(card.getByRole('button', { name: /Merge into the base branch/i }))
      await settle()
      expect(send).toHaveBeenCalledWith(home, 'bots.deliveryAction', {
        requestId: request.id,
        action: 'merge',
      })
    } finally {
      send.mockRestore()
      host.learnBotRequestHost(request.id, null)
    }
  })

  it('keeps viewing and cleanup on a delivery replaced by a new attempt', () => {
    const previous = makeRequest('previous', 'delivered', { ...STUCK_WITH_PR, passedInChat: true })
    const card = cardActions({ ...previous, supersededBy: 'retry' })
    expect(card.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(card.queryByRole('button', { name: /Merge into dev/i })).toBeNull()
    expect(card.getByRole('button', { name: /Discard/i })).toBeTruthy()
    expect(card.getByRole('button', { name: /Open session/i })).toBeTruthy()
    expect(card.getByRole('button', { name: /View changes/i })).toBeTruthy()
  })

  it('offers Push & open PR for both a historical PR and a rule-less card', () => {
    const stuck = cardActions(makeRequest('r-pr-stuck', 'delivered', STUCK_WITH_PR), true)
    // yuyu: the worker checks for an open PR before retrying a delivery with an old number.
    expect(stuck.getByRole('button', { name: /Push and open PR/i })).toBeTruthy()
    expect(stuck.getByRole('button', { name: /Merge into dev/i })).toBeTruthy()
    expect(stuck.getByRole('button', { name: /Discard/i })).toBeTruthy()
    cleanup()

    const noRule: BotDelivery = {
      summary: 'Update README',
      checks: [{ name: 'Lint', ok: true }],
      checksMs: 1000,
      rule: null,
      steps: [],
      base: 'dev',
      added: 4,
      removed: 1,
      files: 1,
      reportedAt: 1500,
    }
    const unruled = cardActions(makeRequest('r-no-rule', 'delivered', noRule), true)
    expect(unruled.getByRole('button', { name: /Push and open PR/i })).toBeTruthy()
    expect(unruled.getByRole('button', { name: /Merge into dev/i })).toBeTruthy()
    expect(unruled.getByRole('button', { name: /Discard/i })).toBeTruthy()
  })

  it('keeps Merge, Push & open PR, and Discard rendered after a Bot chat follow-up (passedInChat), while hiding them after genuine work-session rework (#13184)', () => {
    const afterFollowUp: BotDelivery = {
      summary: 'Fix auth token refresh',
      checks: [{ name: 'Tests', ok: true, count: 12 }],
      checksMs: 4_000,
      rule: null,
      steps: [],
      base: 'main',
      added: 18,
      removed: 4,
      files: 2,
      passedInChat: true,
      reportedAt: 1_500,
    }
    // yuyu: accept the earlier two-field report and the chat-only marker.
    for (const delivery of [afterFollowUp, { ...afterFollowUp, passedAt: 2_500 }]) {
      const followUp = cardActions(makeRequest('r-followup', 'delivered', delivery))
      expect(followUp.getByRole('button', { name: /Merge into main/i })).toBeTruthy()
      expect(followUp.getByRole('button', { name: /Push and open PR/i })).toBeTruthy()
      expect(followUp.getByRole('button', { name: /Discard/i })).toBeTruthy()
      cleanup()
    }

    const reworked: BotDelivery = {
      ...afterFollowUp,
      passedAt: 2_500,
    }
    delete reworked.passedInChat
    const reworkedCard = cardActions(makeRequest('r-reworked', 'delivered', reworked))
    expect(screen.queryByRole('button', { name: /Merge into main/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Discard/i })).toBeNull()
    expect(reworkedCard.queryByRole('button', { name: /Merge into main/i })).toBeNull()
    expect(reworkedCard.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(reworkedCard.queryByRole('button', { name: /Discard/i })).toBeNull()
    expect(reworkedCard.getByText(/Continued in chat/i)).toBeTruthy()
  })
})
