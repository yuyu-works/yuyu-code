import { describe, expect, it } from 'vitest'
import type { PluginHookReply } from '@shared/plugin-host'
import { PluginPages, type PluginPagesDeps } from './pages'

interface Asked {
  name: string
  payload: Record<string, unknown>
}

function setup(over: Partial<PluginPagesDeps> = {}) {
  const asked: Asked[] = []
  const sent: { ports: string[]; page: string }[] = []
  const closed: string[] = []
  let answer: (asked: Asked) => unknown | Promise<unknown> = () => ({
    body: [
      {
        type: 'form',
        children: [{ type: 'textInput', id: 'name' }],
        submit: { action: 'go', label: 'Go' },
      },
      { type: 'textInput', id: 'note' },
      { type: 'button', action: 'more', label: 'More' },
    ],
  })
  let generation = 'g1'
  let on = true
  const timers: (() => void)[] = []
  let clock = 1_000
  const deps: PluginPagesDeps = {
    client: {
      activate: async () => {},
      hookReply: async (_pluginId, name, payload) => {
        const entry = { name, payload: payload as Record<string, unknown> }
        asked.push(entry)
        const value = await answer(entry)
        return { answers: value === undefined ? [] : [value], errors: [] } as PluginHookReply
      },
    },
    pages: (pluginId) =>
      on && pluginId === 'plug'
        ? { generation, pages: [{ id: 'studio' }, { id: 'detail' }] }
        : null,
    locale: () => 'zh-CN',
    window: (portId) => portId.startsWith('win'),
    send: (ports, event) => sent.push({ ports: [...ports].sort(), page: event.page }),
    closed: ({ instance }) => closed.push(instance),
    log: () => {},
    now: () => clock,
    schedule: (run) => {
      timers.push(run)
    },
    ...over,
  }
  const pages = new PluginPages(deps)
  return {
    pages,
    asked,
    sent,
    closed,
    timers,
    answerWith: (fn: typeof answer) => (answer = fn),
    update: () => (generation = 'g2'),
    turnOff: () => (on = false),
    tick: (ms: number) => (clock += ms),
  }
}

const win = { portId: 'win-1' }
const other = { portId: 'win-2' }

async function open(t: ReturnType<typeof setup>, ctx = win) {
  const reply = await t.pages.data(ctx, { pluginId: 'plug', pageId: 'studio', widthClass: 'wide' })
  if (!reply.result.ok) throw new Error(reply.result.error.code)
  return reply
}

describe('plugin pages', () => {
  it('asks the script with the instance, revision, width and locale, never the window', async () => {
    const t = setup()
    const reply = await open(t)
    expect(t.asked[0]).toEqual({
      name: 'yuyu.page.data',
      payload: {
        page: 'studio',
        instance: reply.instance,
        revision: 1,
        locale: 'zh-CN',
        widthClass: 'wide',
        features: expect.arrayContaining(['imageComposer', 'mediaGrid']),
        params: {},
      },
    })
  })

  it('keeps a page to the window that opened it', async () => {
    const t = setup()
    const { instance, revision } = await open(t)
    const action = { pluginId: 'plug', instance, revision, action: 'go', values: {} }
    expect((await t.pages.action(other, action)).result).toEqual({
      ok: false,
      error: { code: 'gone' },
    })
    const refresh = { pluginId: 'plug', pageId: 'studio', instance, widthClass: 'wide' as const }
    expect((await t.pages.data(other, refresh)).result).toEqual({
      ok: false,
      error: { code: 'gone' },
    })
    t.pages.close(other, { pluginId: 'plug', instance })
    expect(t.closed).toEqual([])
    expect(t.asked.map((a) => a.name)).toEqual(['yuyu.page.data'])
    expect((await t.pages.action(win, action)).result.ok).toBe(true)
  })

  it('opens no page for a paired device or a partial port', async () => {
    const t = setup()
    const reply = await t.pages.data(
      { portId: 'device-1' },
      { pluginId: 'plug', pageId: 'studio', widthClass: 'narrow' },
    )
    expect(reply.result).toEqual({ ok: false, error: { code: 'unavailable' } })
    expect(t.asked).toEqual([])
  })

  it('drops an answer that a newer read overtook', async () => {
    const t = setup()
    const { instance } = await open(t)
    let release!: () => void
    t.answerWith(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ body: [{ type: 'text', text: 'old' }] })
        }),
    )
    const refresh = { pluginId: 'plug', pageId: 'studio', instance, widthClass: 'wide' as const }
    const slow = t.pages.data(win, refresh)
    await Promise.resolve()
    const first = release
    t.answerWith(() => ({ body: [{ type: 'text', text: 'new' }] }))
    const fast = await t.pages.data(win, refresh)
    first()
    expect(fast.result.ok && fast.result.data.body[0]).toEqual({ type: 'text', text: 'new' })
    expect((await slow).result).toEqual({ ok: false, error: { code: 'stale' } })
  })

  it('runs only an enabled action the current revision drew, with its fields', async () => {
    const t = setup()
    const { instance, revision } = await open(t)
    const base = { pluginId: 'plug', instance, revision }
    const results = [
      await t.pages.action(win, { ...base, action: 'pay', values: {} }),
      await t.pages.action(win, { ...base, action: 'go', values: { other: 'x' } }),
      await t.pages.action(win, { ...base, revision: revision - 1, action: 'go', values: {} }),
      await t.pages.action(win, { ...base, action: 'go', values: { note: 'typed' } }),
      await t.pages.action(win, { ...base, action: 'more', values: { name: 'cat' } }),
    ]
    expect(results.map((r) => !r.result.ok && r.result.error.code)).toEqual([
      'invalid',
      'invalid',
      'stale',
      'invalid',
      'invalid',
    ])
    expect(t.asked.map((a) => a.name)).toEqual(['yuyu.page.data'])
    await t.pages.action(win, { ...base, action: 'go', values: { name: 'cat' } })
    expect(t.asked[1]).toEqual({
      name: 'yuyu.page.action',
      payload: {
        page: 'studio',
        instance,
        revision,
        action: 'go',
        values: { name: 'cat' },
        locale: 'zh-CN',
      },
    })
  })

  it('opens no page for an action that answers after the page was read again', async () => {
    const t = setup()
    const { instance, revision } = await open(t)
    let answerAction!: (value: unknown) => void
    const answer = new Promise((resolve) => {
      answerAction = resolve
    })
    t.answerWith(({ name }) => (name === 'yuyu.page.action' ? answer : { body: [] }))
    const late = t.pages.action(win, { pluginId: 'plug', instance, revision, action: 'more' })
    await Promise.resolve()
    await t.pages.data(win, { pluginId: 'plug', pageId: 'studio', instance, widthClass: 'wide' })
    answerAction({ open: { page: 'detail' }, notice: 'Done' })
    expect((await late).result).toEqual({ ok: false, error: { code: 'stale' } })
  })

  it('closes the pages of a window that went away and tells the script', async () => {
    const t = setup()
    const { instance, revision } = await open(t)
    t.pages.portClosed('win-1')
    expect(t.closed).toEqual([instance])
    expect(t.asked.at(-1)).toEqual({ name: 'yuyu.page.closed', payload: { instance } })
    const reply = await t.pages.action(win, {
      pluginId: 'plug',
      instance,
      revision,
      action: 'go',
      values: {},
    })
    expect(reply.result).toEqual({ ok: false, error: { code: 'gone' } })
  })

  it('leaves a page of a plugin that was turned off or updated', async () => {
    const t = setup()
    const { instance, revision } = await open(t)
    t.update()
    const action = { pluginId: 'plug', instance, revision, action: 'go', values: {} }
    expect((await t.pages.action(win, action)).result).toEqual({
      ok: false,
      error: { code: 'gone' },
    })
    t.turnOff()
    const reply = await t.pages.data(win, {
      pluginId: 'plug',
      pageId: 'studio',
      widthClass: 'wide',
    })
    expect(reply.result).toEqual({ ok: false, error: { code: 'not_found' } })
  })

  it('tells only the windows showing a page to read it again, at most twice a second', async () => {
    const t = setup()
    await open(t)
    await open(t, other)
    await t.pages.data(win, { pluginId: 'plug', pageId: 'detail', widthClass: 'wide' })
    expect(t.pages.invalidate('plug', { page: 'studio' })).toEqual({ queued: true })
    expect(t.pages.invalidate('plug', { page: 'studio' })).toEqual({ queued: true })
    expect(t.pages.invalidate('plug', { page: 'studio' })).toEqual({ queued: true })
    expect(t.sent).toEqual([
      { ports: ['win-1', 'win-2'], page: 'studio' },
      { ports: ['win-1', 'win-2'], page: 'studio' },
    ])
    expect(t.timers).toHaveLength(1)
    t.tick(1_000)
    t.timers[0]!()
    expect(t.sent).toHaveLength(3)
    expect(() => t.pages.invalidate('plug', { page: 'nope' })).toThrow()
  })

  it('coalesces invalidations even if the trailing timer wakes late', async () => {
    const t = setup()
    await open(t)
    const invalidate = () => t.pages.invalidate('plug', { page: 'studio' })
    invalidate()
    t.tick(900)
    invalidate()
    invalidate()
    t.tick(110)
    invalidate()
    t.timers[0]!()
    expect(t.sent).toHaveLength(3)
  })

  it('keeps to two reads in any second across the trailing one', async () => {
    const t = setup()
    await open(t)
    t.pages.invalidate('plug', { page: 'studio' })
    t.tick(900)
    t.pages.invalidate('plug', { page: 'studio' })
    t.tick(50)
    t.pages.invalidate('plug', { page: 'studio' })
    expect(t.sent).toHaveLength(2)
    t.tick(50)
    t.timers[0]!()
    expect(t.sent).toHaveLength(3)
    // 900 and 1000 are in the last second: a read now would be the third in it.
    t.tick(1)
    t.pages.invalidate('plug', { page: 'studio' })
    expect(t.sent).toHaveLength(3)
  })
})
