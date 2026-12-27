import { expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import type { BotView } from '@shared/bots'
import type { RoutineView } from '@shared/routines'
import { SubscriptionUses, type SubscriptionUsesHost } from './subscription-use'

const ELSEWHERE = encodeProviderModelChoice('openrouter', 'some/model')

const bot = (id: string, over: Partial<BotView> = {}): BotView =>
  ({ id, agentId: 'codex', model: null, paused: false, ...over }) as BotView

const routine = (id: string, over: Partial<RoutineView> = {}): RoutineView =>
  ({
    id,
    agentId: 'codex',
    enabled: true,
    options: [{ category: 'model', value: 'gpt-6' }],
    ...over,
  }) as unknown as RoutineView

function uses(lists: { routines?: RoutineView[]; bots?: BotView[]; problem?: boolean } = {}) {
  const seen: Record<string, unknown>[] = []
  const host: SubscriptionUsesHost = {
    routines: async () => ({
      routines: lists.routines ?? [],
      problem: lists.problem ? { reason: 'damaged', backup: null } : null,
    }),
    bots: async () => lists.bots ?? [],
    // A Bot's routine runs on what the Bot does.
    resolveRoutine: (botId) => {
      const own = lists.bots?.find(({ id }) => id === botId)
      return own ? { agentId: own.agentId, model: own.model } : null
    },
    counted: vi.fn((use) => seen.push(Object.fromEntries(use))),
  }
  return { it: new SubscriptionUses(host), seen }
}

it('counts what runs by itself on the subscription of each agent', async () => {
  const { it: counts, seen } = uses({
    bots: [
      bot('works'),
      bot('other', { agentId: 'claude-code' }),
      bot('paused', { paused: true }),
      bot('moved', { relocatedTo: { hostId: 'box' } as unknown as BotView['relocatedTo'] }),
      bot('elsewhere', { model: ELSEWHERE }),
    ],
    routines: [
      routine('on'),
      routine('off', { enabled: false }),
      routine('of-a-bot', { botId: 'other' }),
      routine('of-a-bot-elsewhere', { botId: 'elsewhere' }),
      routine('elsewhere', {
        options: [{ category: 'model', value: ELSEWHERE }] as unknown as RoutineView['options'],
      }),
    ],
  })
  await counts.start()
  expect(seen).toEqual([
    { codex: { routines: 1, bots: 1 }, 'claude-code': { routines: 1, bots: 1 } },
  ])
})

it('follows the changes the host tells, which are newer than a list asked for before', async () => {
  const { it: counts, seen } = uses({ bots: [bot('b'), bot('gone')], routines: [routine('r')] })
  const saw = (...events: unknown[]): void =>
    events.forEach((event) => counts.saw(event as HostEvent))
  const started = counts.start()
  saw(
    { type: 'bot.removed', botId: 'gone' },
    { type: 'routine.changed', routine: routine('r', { enabled: false }) },
  )
  // Nothing is told from half of it.
  expect(seen).toEqual([])
  await started
  expect(seen).toEqual([{ codex: { routines: 0, bots: 1 } }])
  saw({ type: 'session.removed', sessionId: 's' }, { type: 'bot.changed', bot: bot('b') })
  expect(seen).toHaveLength(1)
  saw({ type: 'routine.changed', routine: routine('new') }, { type: 'bot.removed', botId: 'b' })
  expect(seen.slice(1)).toEqual([
    { codex: { routines: 1, bots: 1 } },
    { codex: { routines: 1, bots: 0 } },
  ])
  saw({ type: 'routine.removed', routineId: 'new' })
  expect(seen.at(-1)).toEqual({})
})

it('tells no count while the routines could not be read', async () => {
  const { it: counts, seen } = uses({ bots: [bot('b')], problem: true })
  await counts.start()
  counts.saw({ type: 'bot.changed', bot: bot('new') } as HostEvent)
  expect(seen).toEqual([])
})
