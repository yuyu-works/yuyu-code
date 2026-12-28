// Every approval card emitted by RequestCards must pass a localized MessageTemplate through
// permissionAttention so mobile/web clients can translate notifications in their own locale.

import { describe, expect, it, vi } from 'vitest'
import type { MessageTemplate } from '@shared/message-templates'
import { translate, type HostMessage } from '../i18n'
import { SessionEntryMap } from './entry-map'
import type { Live } from './live'
import { RequestCards, type RequestCardsHost } from './request-cards'

function makeLive(id: string): Live {
  return {
    id,
    record: { id, origin: 'user' },
    thread: {
      session: { id, status: 'running', title: `Title ${id}` },
      order: [],
      byId: {},
    },
    origins: new Map(),
    lateCards: new Set(),
    apps: new Map(),
    setups: new Map(),
  } as unknown as Live
}

describe('RequestCards localized attention templates', () => {
  function setup() {
    const live = new Map<string, Live>([
      ['s1', makeLive('s1')],
      ['main', makeLive('main')],
    ])
    const records = new Map([
      ['s1', live.get('s1')!.record],
      ['main', live.get('main')!.record],
    ])
    const attentionCalls: Array<{
      sessionId: string
      body: (MessageTemplate & HostMessage) | string
      id: string
    }> = []
    let seq = 0
    const host: RequestCardsHost = {
      deps: {
        events: { attention: vi.fn() },
      } as unknown as RequestCardsHost['deps'],
      records,
      live,
      originRequests: new Map(),
      deviceWaits: new SessionEntryMap(),
      surfaceWaits: new SessionEntryMap(),
      marketWaits: new SessionEntryMap(),
      marketAnswering: new SessionEntryMap(),
      settingsWaits: new SessionEntryMap(),
      routineWaits: new SessionEntryMap(),
      mcpWaits: new SessionEntryMap(),
      extensionWaits: new SessionEntryMap(),
      appRequests: new Map(),
      setupRequests: new Map(),
      now: () => 1_000,
      recordOf: (id) => records.get(id)!,
      touch: () => {},
      updateBadge: () => {},
      emit: (l, patches) => {
        for (const p of patches) {
          if (p.op === 'entry.add') {
            l.thread.order.push(p.entry.id)
            l.thread.byId[p.entry.id] = p.entry
          }
        }
        return true
      },
      waitingCountOf: () => 0,
      controlNote: () => {},
      update: () => {},
      nextId: () => `e-${++seq}`,
      persist: () => {},
      inFrontForUnread: () => false,
      revive: async (id) => live.get(id)!,
      titleOf: (l) => l.thread.session.title ?? l.id,
      permissionAttention: (sessionId, _kind, _title, body, request) => {
        attentionCalls.push({ sessionId, body, id: request.id })
      },
      stopWaiting: () => {},
    }
    return { cards: new RequestCards(host), host, attentionCalls }
  }

  it('passes the paired origin of a settings confirmation to the waiting writer', async () => {
    const { cards } = setup()
    const card = cards.settingsAsked('s1', { items: [] }, 1000)!
    cards.answerSettings('s1', card.entryId, 'change', { id: 'phone', name: 'Phone' })
    expect(await card.answer).toEqual({ decision: 'change', remote: true })
  })

  it('routes all 12 card attention calls through permissionAttention with localized templates', async () => {
    const { cards, host, attentionCalls } = setup()

    const device = cards.deviceAccessAsked('s1', 'dev-1', 'iPhone', 50)
    const surface = cards.surfaceAccessAsked(
      's1',
      { surface: 'browser', id: 'tab-1', name: 'Docs' },
      { readOnly: false, browserTarget: true },
      50,
    )
    const market = cards.marketAsked(
      's1',
      { action: 'publish', item: { kind: 'skill', name: 'Helper', description: '' } } as never,
      50,
    )
    const settings = cards.settingsAsked('s1', { items: [{ key: 'a' }, { key: 'b' }] } as never, 50)
    const mcp = cards.mcpAsked('s1', { server: { title: 'Linear' }, items: [] } as never, 50)
    const extension = cards.extensionAsked(
      's1',
      { install: { title: 'Weather' }, items: [] } as never,
      50,
    )
    const routine = cards.routineAsked(
      's1',
      { action: 'create', routine: { name: 'Daily' } } as never,
      50,
    )

    try {
      cards.browserOriginAsked('s1', 1, 'https://example.com')
      cards.computerAppAsked('s1', 10, { id: 'com.apple.Safari', name: 'Safari' } as never)
      await cards.mirrorComputerAppToBotMain(
        'main',
        10,
        { id: 'com.apple.Safari', name: 'Safari' } as never,
        's1',
        'Work',
      )
      cards.computerSetupAsked('s1', 20, ['accessibility'])
      await cards.mirrorComputerSetupToBotMain('main', 20, ['accessibility'], 's1', 'Work')

      expect(host.deps.events.attention).not.toHaveBeenCalled()
      expect(attentionCalls).toHaveLength(12)
      expect(
        attentionCalls.map(({ body }) => (typeof body === 'string' ? body : body.key)),
      ).toEqual([
        'attention.deviceAccess',
        'attention.browserTargetAccess',
        'attention.marketPublish',
        'attention.settingsChange',
        'attention.mcpAdd',
        'attention.extensionInstall',
        'attention.routineCreate',
        'attention.browserOrigin',
        'attention.computerApp',
        'attention.computerApp',
        'attention.computerSetup',
        'attention.computerSetup',
      ])
      for (const { body } of attentionCalls) {
        expect(typeof body).toBe('object')
        expect(translate(body as HostMessage).length).toBeGreaterThan(0)
      }
    } finally {
      if (market) cards.settleMarket('s1', market.entryId, { decision: 'expired' })
      if (settings) cards.settleSettings('s1', settings.entryId, { decision: 'expired' })
      if (mcp) cards.settleMcp('s1', mcp.entryId, { decision: 'expired' })
      if (extension) cards.settleExtension('s1', extension.entryId, { decision: 'expired' })
      if (routine) cards.settleRoutine('s1', routine.entryId, { decision: 'expired' })
      for (const resolve of host.deviceWaits.takeAll()) resolve('timeout')
      for (const resolve of host.surfaceWaits.takeAll()) resolve('timeout')
      await Promise.allSettled([
        device,
        surface,
        market?.answer,
        settings?.answer,
        mcp?.answer,
        extension?.answer,
        routine?.answer,
      ])
    }
  })
})
