import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PluginPageResultEvent,
  PluginPickAnswer,
  PluginPickProgress,
  PluginPickRequest,
} from '@shared/plugin-files'
import { MEDIA_LIMITS, type ProcessedImage } from '@shared/plugin-media'
import type { PluginCallContext, PluginInvocationContext } from './call'
import { PluginFilePicks } from './file-picks'
import { covers, PluginMedia, type MediaOrigin } from './media'

const pixel = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const png: ProcessedImage = {
  mime: 'image/png',
  width: 1,
  height: 1,
  data: pixel,
  thumbnail: pixel,
}
const denied = { code: 'permission_denied' }
const origin = { pluginId: 'photo', portId: 'window', instance: 'pg_1' }

/** One press of a button on a page: each has an invocation of its own. */
function press(more: Partial<PluginInvocationContext> = {}): PluginCallContext {
  const { pluginId, portId, instance } = origin
  return {
    pluginId: more.pluginId ?? pluginId,
    permissions: ['yuyu.files.pick'],
    invocation: {
      id: 'inv',
      kind: 'pageAction',
      pluginId,
      generation: 1,
      submissionKey: 'press',
      portId,
      deviceId: null,
      pageInstance: instance,
      ...more,
    },
  }
}

function fixture() {
  const opened: PluginPickRequest[] = []
  const told: { pluginId: string; result: PluginPageResultEvent }[] = []
  const shown: PluginPickProgress[] = []
  const state = {
    image: png as ProcessedImage | null,
    granted: true,
    listening: Promise.resolve(),
    closed: [] as MediaOrigin[],
  }
  const media = new PluginMedia({
    device: (portId) => (portId === 'phone' ? 'phone' : null),
    generation: () => (state.granted ? 1 : null),
    parse: async () => state.image,
  })
  // Reading files is what the tests of the image store are for: every path is one image here.
  const read = vi.spyOn(media, 'pick').mockImplementation((from, paths, accept) => {
    const images = paths.map(() => pixel)
    return PluginMedia.prototype.pick.call(media, from, images, accept)
  })
  const picks = new PluginFilePicks({
    window: (portId) => (portId === 'phone' ? null : 7),
    pageOpen: (page) => !state.closed.some((closed) => covers(closed, page)),
    title: (pluginId) => `The ${pluginId} plugin`,
    open: (request) => {
      opened.push(request)
    },
    media,
    tell: (pluginId, result) => {
      told.push({ pluginId, result })
      return state.listening
    },
    show: (_page, _action, progress) => {
      shown.push(progress)
    },
  })
  const last = () => opened.at(-1)!.id
  const answer = (value: PluginPickAnswer) => picks.answer(last(), value)
  /** Presses the button and has main open the picker, which is where the user chooses. */
  async function open(input?: unknown, context = press()): Promise<string> {
    const call = picks.pick(context, input)
    answer({ state: 'opened' })
    return (await call).pending
  }
  async function choose(count: number): Promise<PluginPageResultEvent> {
    const before = told.length
    answer({ state: 'chosen', paths: Array.from({ length: count }, (_, i) => `/chosen/${i}`) })
    await vi.waitFor(() => expect(told).toHaveLength(before + 1))
    return told.at(-1)!.result
  }
  return { picks, media, read, opened, told, shown, state, answer, open, choose }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('images a user chooses for a page', () => {
  it('opens the picker over the window of the page and gives the script references alone', async () => {
    const { opened, told, open, choose } = fixture()
    const pending = await open({ multiple: true, maxItems: 3, accept: ['image/png'] })
    expect(opened).toEqual([
      { id: pending, windowId: 7, title: 'The photo plugin', accept: ['image/png'], maxItems: 3 },
    ])
    const result = await choose(2)
    const item = {
      ref: expect.stringMatching(/^pm_/),
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: pixel.length,
      expiresAt: expect.any(Number),
    }
    expect(told).toEqual([{ pluginId: 'photo', result }])
    expect(result).toEqual({
      instance: 'pg_1',
      pending,
      outcome: 'accepted',
      value: { items: [item, item] },
    })
  })

  it('takes a closed picker for an answer, not for an error', async () => {
    const { told, read, answer, open } = fixture()
    const pending = await open()
    answer({ state: 'cancelled' })
    expect(told).toEqual([
      { pluginId: 'photo', result: { instance: 'pg_1', pending, outcome: 'declined' } },
    ])
    expect(read).not.toHaveBeenCalled()
  })

  it('tells the window at once why none came, and of the end when the script is done', async () => {
    const { shown, state, answer, open } = fixture()
    const script = Promise.withResolvers<void>()
    state.listening = script.promise
    await open()
    answer({ state: 'refused', code: 'unavailable' })
    expect(shown).toEqual([{ state: 'failed', problem: 'unavailable' }])
    script.resolve()
    await vi.waitFor(() => expect(shown).toHaveLength(2))
    expect(shown.at(-1)).toEqual({ state: 'done' })
  })

  it('answers no tool, no background work and no device', async () => {
    const { picks, opened } = fixture()
    for (const context of [
      { pluginId: 'photo', permissions: ['yuyu.files.pick'] },
      press({ kind: 'tool' }),
      press({ pageInstance: undefined }),
    ])
      await expect(picks.pick(context, {})).rejects.toMatchObject(denied)
    await expect(picks.pick(press({ portId: 'phone' }), {})).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(opened).toEqual([])
  })

  it.each([
    [{ maxItems: 2 }],
    [{ multiple: true, maxItems: MEDIA_LIMITS.items + 1 }],
    [{ multiple: true, maxItems: 0 }],
    [{ multiple: true, maxItems: 1.5 }],
    [{ multiple: 'yes' }],
    [{ accept: [] }],
    [{ accept: ['image/gif'] }],
    [{ accept: ['image/png', 'image/png'] }],
    [{ accept: 'image/png' }],
    [{ source: 'session' }],
    [{ path: '/etc/hosts' }],
    ['image/png'],
  ])('refuses %j before any picker opens', async (input) => {
    const { picks, opened } = fixture()
    await expect(picks.pick(press(), input)).rejects.toMatchObject({ code: 'invalid_params' })
    expect(opened).toEqual([])
  })

  it('opens one picker for a press, and one at a time in a window', async () => {
    const { picks, opened, answer, open } = fixture()
    const busy = { code: 'busy' }
    const first = press()
    await open({}, first)
    await expect(picks.pick(press(), {})).rejects.toMatchObject(busy)
    await expect(picks.pick(press({ pluginId: 'other' }), {})).rejects.toMatchObject(busy)
    answer({ state: 'cancelled' })
    // The press that opened it is used up, whatever became of its picker.
    await expect(picks.pick(first, {})).rejects.toMatchObject(busy)
    expect(opened).toHaveLength(1)
    await open({}, press())
    await open({}, press({ portId: 'another window' }))
    expect(opened).toHaveLength(3)
  })

  it('takes none of a choice that is too many, too much or not of the type asked for', async () => {
    const { media, state, read, open, choose, picks, opened } = fixture()
    const failed = (failureCode: string) => ({ outcome: 'failed', failureCode })
    await open({ multiple: true, maxItems: 2 })
    expect(await choose(3)).toMatchObject(failed('too_large'))
    expect(read).not.toHaveBeenCalled()

    await open({ accept: ['image/jpeg', 'image/webp'] })
    expect(await choose(1)).toMatchObject(failed('unsupported_type'))
    state.image = null
    await open()
    expect(await choose(1)).toMatchObject(failed('unavailable'))
    state.image = { ...png, data: new Uint8Array(MEDIA_LIMITS.fileBytes) }
    await open({ multiple: true })
    expect(await choose(4)).toMatchObject(failed('too_large'))
    state.granted = false
    await open()
    expect(await choose(1)).toMatchObject(failed('failed'))

    Object.assign(state, { image: png, granted: true })
    await open({ multiple: true })
    expect(await choose(MEDIA_LIMITS.items - 1)).toMatchObject({ outcome: 'accepted' })
    await open({ multiple: true })
    expect(await choose(2)).toMatchObject(failed('busy'))
    await open()
    expect(await choose(1)).toMatchObject({ outcome: 'accepted' })
    expect(media.full('photo')).toBe(true)
    const before = opened.length
    await expect(picks.pick(press(), {})).rejects.toMatchObject({ code: 'busy' })
    expect(opened).toHaveLength(before)
  })

  it('opens no picker once the page has closed, though its action still runs', async () => {
    const { picks, opened, state, open } = fixture()
    state.closed.push(origin)
    const late = picks.pick(press(), {})
    expect(opened).toEqual([])
    await expect(late).rejects.toMatchObject(denied)
    // Its window may show another page by now.
    await open({}, press({ pageInstance: 'pg_2' }))
    expect(opened).toHaveLength(1)
  })

  it('reads nothing the user chose after the page closed', async () => {
    const { picks, read, told, answer, open } = fixture()
    const waiting = picks.pick(press(), {})
    picks.close(origin)
    await expect(waiting).rejects.toMatchObject({ code: 'unavailable' })
    answer({ state: 'opened' })
    answer({ state: 'chosen', paths: ['/chosen/late'] })

    await open()
    picks.close({ ...origin, instance: 'pg_2' })
    picks.close(origin)
    answer({ state: 'chosen', paths: ['/chosen/late'] })
    expect(read).not.toHaveBeenCalled()
    expect(told).toEqual([])
  })

  it('tells no script of an import the page closed under, and its window that it is over', async () => {
    const { picks, media, told, shown, read, answer, open } = fixture()
    await open()
    answer({ state: 'chosen', paths: ['/chosen/0'] })
    picks.close(origin)
    media.close(origin)
    await expect(read.mock.results[0]!.value).rejects.toMatchObject(denied)
    expect(told).toEqual([])
    expect(shown).toEqual([{ state: 'importing', count: 1 }, { state: 'done' }])
    expect(media.full('photo')).toBe(false)
  })

  it('fails the call when main opens no picker, or says nothing in time', async () => {
    const { picks, told, answer } = fixture()
    for (const code of ['busy', 'unavailable'] as const) {
      const call = picks.pick(press(), {})
      answer({ state: 'refused', code })
      await expect(call).rejects.toMatchObject({ code })
    }
    const silent = picks.pick(press(), {})
    const outcome = expect(silent).rejects.toMatchObject({ code: 'unavailable' })
    await vi.runAllTimersAsync()
    await outcome
    expect(told).toEqual([])
    // Its window is free for the next press.
    const next = picks.pick(press(), {})
    answer({ state: 'opened' })
    await expect(next).resolves.toHaveProperty('pending')
  })

  it('voids a choice that took too long, and what the picker gives after that', async () => {
    const { read, told, answer, open } = fixture()
    const pending = await open()
    await vi.advanceTimersByTimeAsync(MEDIA_LIMITS.pickMs - 1)
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    const expired = { instance: 'pg_1', pending, outcome: 'expired' }
    expect(told).toEqual([{ pluginId: 'photo', result: expired }])
    answer({ state: 'chosen', paths: ['/chosen/late'] })
    expect(read).not.toHaveBeenCalled()
    expect(told).toHaveLength(1)
  })
})
