import { afterEach, expect, it, vi } from 'vitest'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  isRemoteDesktopLocalMethod,
  isRemoteDesktopRemoteMethod,
  type PrivacyLook,
} from '@shared/remote-desktop'
import { RemoteDesktopHostService } from './host-service'
import type { CoverRequest, CoverResult, ScreenCover, CoverState } from './plugin-bridge'
import { privacyContent, PrivacyScreen } from './privacy-screen'

afterEach(() => {
  vi.useRealTimers()
})

const ok = { ok: true, displays: [3], inputBlocked: true, imageFailed: false }

function setup(privacyLook: PrivacyLook = 'clock') {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 28, 12, 46))
  const set = vi.fn<(request: CoverRequest) => Promise<CoverResult>>().mockResolvedValue(ok)
  const input = new Set<(kind: 'move' | 'press') => void>()
  const states = new Set<(state: CoverState | null) => void>()
  const cover: ScreenCover = {
    set,
    onLocalInput(fn) {
      input.add(fn)
      return () => input.delete(fn)
    },
    onState(fn) {
      states.add(fn)
      return () => states.delete(fn)
    },
  }
  const current = vi.fn(async (): Promise<{ path: string; thumbnail: string } | null> => ({
    path: '/local/cover.jpg',
    thumbnail: 'data:preview',
  }))
  const choose = vi.fn(async () => 'data:new')
  const settings = {
    ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
    enabled: true,
    privacyScreen: true,
    privacyLook,
  }
  const ready = vi.fn(async (): Promise<ScreenCover | undefined> => cover)
  const screen = new PrivacyScreen(
    ready,
    () => settings,
    async () => ({ current, choose, locale: 'zh-CN', hint: 'preview' }),
  )
  return {
    screen,
    set,
    current,
    ready,
    choose,
    settings,
    input,
    states,
    emit: (kind: 'move' | 'press') => input.forEach((fn) => fn(kind)),
  }
}

it('formats the clock in the chosen language, with the system hour cycle', () => {
  const date = new Date(2026, 11, 28, 12, 46)
  expect(privacyContent('clock', null, date, 'zh-CN')).toEqual({
    clock: { date: '12月28日 周一', time: '12:46' },
  })
  expect(privacyContent('picture', null, date, 'en')).toEqual({
    clock: { date: 'Monday, December 28', time: '12:46' },
  })
  expect(privacyContent('black', null, date, 'en')).toEqual({})
})

it('starts five seconds at acknowledgement, ignoring movement and repeat starts', async () => {
  const { screen, set, emit, input, states } = setup()
  const start = Promise.withResolvers<CoverResult>()
  const end = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(start.promise).mockReturnValueOnce(end.promise)
  const done = screen.preview()
  expect(screen.preview()).toBe(done)
  await vi.advanceTimersByTimeAsync(6000)
  expect(set.mock.calls).toEqual([
    [
      {
        on: true,
        hint: 'preview',
        lockIfHostGone: false,
        clock: { date: '12月28日 周一', time: '12:46' },
      },
    ],
  ])
  start.resolve(ok)
  await vi.advanceTimersByTimeAsync(4999)
  emit('move')
  await vi.advanceTimersByTimeAsync(0)
  expect(set).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(set).toHaveBeenLastCalledWith({ on: false })
  expect(screen.preview()).toBe(done)
  end.resolve({ ...ok, inputBlocked: false, displays: [] })
  await done
  expect([input.size, states.size]).toEqual([0, 0])
})

it('ends on press even before the first reply and never covers again on a late image failure', async () => {
  const { screen, set, emit } = setup('picture')
  const start = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(start.promise)
  const done = screen.preview()
  await vi.advanceTimersByTimeAsync(0)
  emit('press')
  await done
  start.resolve({ ...ok, imageFailed: true })
  await vi.advanceTimersByTimeAsync(6000)
  expect(set.mock.calls.map(([r]) => r.on)).toEqual([true, false])
})

it('sends the picture only to the program and falls back to the clock without restarting the timer', async () => {
  const { screen, set, emit } = setup('picture')
  expect(await screen.info()).toEqual({ supported: true, thumbnail: 'data:preview' })
  set.mockResolvedValueOnce({ ...ok, imageFailed: true })
  const done = screen.preview()
  await vi.advanceTimersByTimeAsync(0)
  expect(set.mock.calls[0]![0]).toEqual({
    on: true,
    image: '/local/cover.jpg',
    hint: 'preview',
    lockIfHostGone: false,
  })
  expect(set.mock.calls[1]![0]).toMatchObject({ clock: { time: '12:46' } })
  emit('press')
  await done
  expect(set).toHaveBeenLastCalledWith({ on: false })
})

it('uses the clock for a corrupt copy and removes even a partial cover', async () => {
  const { screen, current, set } = setup('picture')
  current.mockResolvedValue(null)
  set.mockResolvedValueOnce({ ...ok, ok: false })
  await expect(screen.preview()).rejects.toThrow()
  expect(set.mock.calls[0]![0]).toMatchObject({ clock: { time: '12:46' } })
  expect(set).toHaveBeenLastCalledWith({ on: false })
})

it('ends immediately if the program exits during preview', async () => {
  const { screen, states, set } = setup()
  const done = screen.preview()
  await vi.advanceTimersByTimeAsync(0)
  states.forEach((fn) => fn(null))
  await expect(done).rejects.toThrow()
  expect(set).toHaveBeenCalledTimes(1)
})

it('sends nothing and opens no picker for a helper with no cover support', async () => {
  const { screen, ready, set, choose } = setup()
  ready.mockResolvedValue(undefined)
  expect(await screen.info()).toEqual({ supported: false, thumbnail: null })
  await expect(screen.preview()).rejects.toThrow()
  await expect(screen.choose()).rejects.toThrow()
  expect(set).not.toHaveBeenCalled()
  expect(choose).not.toHaveBeenCalled()
})

it('rejects paired callers for every picture and preview method', async () => {
  const service = new RemoteDesktopHostService({
    supported: true,
    program: null,
    getSettings: () => DEFAULT_REMOTE_DESKTOP_SETTINGS,
  })
  try {
    for (const method of [
      'remoteDesktop.privacyInfo',
      'remoteDesktop.choosePrivacyPicture',
      'remoteDesktop.previewPrivacy',
    ]) {
      expect(isRemoteDesktopLocalMethod(method)).toBe(true)
      expect(isRemoteDesktopRemoteMethod(method)).toBe(false)
      await expect(
        service.handleRequest(
          { kind: 'remote', role: 'owner', deviceId: 'phone', via: 'direct', deviceName: 'Phone' },
          method,
          {},
        ),
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
  } finally {
    await service.dispose()
  }
})
