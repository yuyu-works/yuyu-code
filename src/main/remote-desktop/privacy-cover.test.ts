import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_REMOTE_DESKTOP_SETTINGS, privacyTime } from '@shared/remote-desktop'
import type { RemoteDesktopPrivacyChanged } from '@shared/remote-desktop-privacy'
import type { CoverRequest, CoverResult, CoverState, ScreenCover } from './plugin-bridge'
import { PrivacyScreen } from './privacy-screen'

const ok = { ok: true, inputBlocked: true, displays: [1], imageFailed: false }
const off = { ...ok, inputBlocked: false, displays: [] }
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
afterEach(() => {
  vi.useRealTimers()
})

function viewer(
  id = 'a',
  mode: 'control' | 'view' = 'control',
  deviceId = id,
  replaces: string | null = null,
) {
  return {
    viewerId: id,
    mode,
    caller: { deviceId, via: 'direct', kind: 'remote' },
    replaces,
    reports: [] as RemoteDesktopPrivacyChanged[],
    notices: [] as string[],
  }
}
function setup(auto = true, platform = 'darwin') {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 28, 12, 46, 59))
  const settings = {
    ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
    enabled: true,
    privacyScreen: auto,
    autoLockOnDisconnect: false,
  }
  const set = vi.fn<(r: CoverRequest) => Promise<CoverResult>>(async (r) => (r.on ? ok : off))
  const input = new Set<(k: 'move' | 'press') => void>()
  const states = new Set<(s: CoverState | null) => void>()
  const channel: ScreenCover = {
    set,
    terminate: vi.fn(),
    onLocalInput(fn) {
      input.add(fn)
      return () => input.delete(fn)
    },
    onState(fn) {
      states.add(fn)
      return () => states.delete(fn)
    },
  }
  const ask = vi.fn(async (): Promise<boolean | null> => null),
    lock = vi.fn(async () => true),
    warn = vi.fn(),
    idle = vi.fn(),
    reveal = vi.fn()
  const a = viewer(),
    b = viewer('b', 'view')
  const live = [a]
  const source = { enabled: true, channel: channel as ScreenCover | undefined }
  const screen = new PrivacyScreen<typeof a>(
    async () => source.channel,
    () => settings,
    async () => ({
      locale: 'en',
      hint: 'preview',
      current: async () => ({ path: '/private/example', thumbnail: '' }),
      choose: async () => null,
    }),
    warn,
    {
      channel: () => (source.enabled ? source.channel : undefined),
      viewers: () => live,
      lock,
      ask,
      windows: platform === 'win32',
      idle,
      reveal,
      changed: vi.fn(),
      send: (v, m) => v.reports.push(m),
      notice: (v, code) => v.notices.push(code),
    },
  )
  const cover = screen.cover
  const leave = (reason: 'owner' | 'abort' | 'stop' | 'change' = 'change') => {
    live.length = 0
    cover.sync(reason, a)
  }
  return {
    a,
    b,
    screen,
    cover,
    channel,
    settings,
    live,
    source,
    set,
    warn,
    idle,
    reveal,
    lock,
    ask,
    leave,
    commands: () => set.mock.calls.map(([r]) => r.on),
    state: (s: CoverState) => states.forEach((fn) => fn(s)),
    local: (kind: 'move' | 'press') => input.forEach((fn) => fn(kind)),
    lose: (why: ScreenCover['ended']) => {
      channel.ended = why
      source.channel = undefined
      states.forEach((fn) => fn(null))
    },
  }
}

it('covers before allowing a controller to stream', async () => {
  const { cover, a, set, lock } = setup()
  const result = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(result.promise)
  const stream = vi.fn()
  const open = cover.open(a).then(stream)
  await tick(300)
  expect(stream).not.toHaveBeenCalled()
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ on: true, lockIfHostGone: true }))
  result.resolve(ok)
  await open
  expect(stream).toHaveBeenCalledOnce()
  expect(lock).not.toHaveBeenCalled()
})

it('requires a current cover before operating a locked screen', async () => {
  const { a, cover, set, state, settings } = setup()
  settings.privacyLook = 'black'
  const first = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(first.promise)
  cover.lockChanged(true)
  const open = cover.open(a)
  expect(cover.canOperate).toBe(false)
  await tick(3000)
  await open
  expect(cover.canOperate).toBe(false)
  first.resolve(ok)
  await tick()
  expect(cover.canOperate).toBe(true)
  state({ ...ok, ok: false })
  expect(cover.canOperate).toBe(false)
  state({ ...ok, displays: [1, 2], inputBlocked: false })
  expect(cover.canOperate).toBe(true)
  state({ ...ok, displays: [] })
  expect(cover.canOperate).toBe(false)
  cover.lockChanged(false)
  expect(cover.canOperate).toBe(false)
})

it('waits for a renewed cover check and honors an explicit opt-out', async () => {
  const { a, cover, set, state } = setup(false)
  await cover.open(a)
  expect(cover.canOperate).toBe(true)
  cover.request(a, true)
  expect(cover.canOperate).toBe(false)
  await tick()
  expect(cover.canOperate).toBe(true)
  const renewed = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(renewed.promise)
  cover.refresh()
  expect(cover.canOperate).toBe(false)
  await tick()
  state({ ...ok, ok: false })
  renewed.resolve(ok)
  await tick()
  expect(cover.canOperate).toBe(false)
  cover.request(a, false)
  await tick()
  expect(cover.canOperate).toBe(true)
})

it.each(['view', 'local', 'agent'])('leaves %s connections alone', async (kind) => {
  const { cover, a, set, lock } = setup()
  if (kind === 'view') a.mode = 'view'
  else if (kind === 'local') a.caller.via = 'local'
  else a.caller.kind = 'agent'
  await cover.open(a)
  expect(set).not.toHaveBeenCalled()
  expect(lock).not.toHaveBeenCalled()
})

it('covers on promotion from read-only', async () => {
  const { a, cover, commands } = setup()
  a.mode = 'view'
  await cover.open(a)
  a.mode = 'control'
  cover.sync()
  await tick()
  expect(commands()).toEqual([true])
})

it('keeps the cover across takeover, a one second gap and overlapping routes', async () => {
  const { a, b, live, cover, commands, leave, lock, settings } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  a.mode = 'view'
  b.mode = 'control'
  live.push(b)
  cover.sync()
  leave()
  await tick(1000)
  live.push(b)
  await cover.open(b)
  const direct = viewer('direct', 'control', 'b', 'b')
  b.mode = 'view'
  live.push(direct)
  await cover.open(direct)
  live.shift()
  cover.sync()
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('accepts a manual cover without auto cover and tracks the device across routes', async () => {
  const { a, live, cover, commands, lock } = setup(false)
  await cover.open(a)
  cover.request(a, true)
  await tick()
  const direct = viewer('next', 'view', 'a', 'a')
  live.splice(0, 1, direct)
  cover.sync()
  cover.ready(direct)
  expect(direct.reports.at(-1)).toMatchObject({ state: 'on', removable: true })
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('removes without locking and remembers the choice only for this control', async () => {
  const { a, live, cover, commands, lock, leave } = setup()
  await cover.open(a)
  cover.request(a, false)
  await tick()
  leave()
  const next = viewer('next', 'control', 'a', 'a')
  live.push(next)
  await cover.open(next)
  expect(commands()).toEqual([true, false])
  live.splice(0, 1, viewer('new', 'control', 'a'))
  await cover.open(live[0]!)
  expect(commands()).toEqual([true, false, true])
  expect(lock).not.toHaveBeenCalled()
})

it.each(['owner', 'auto', 'move', 'press'] as const)(
  'only releases after confirmed lock on %s',
  async (why) => {
    const { cover, a, commands, leave, lock, local, settings, idle } = setup()
    const done = Promise.withResolvers<boolean>()
    lock.mockReturnValueOnce(done.promise)
    settings.autoLockOnDisconnect = why === 'auto'
    await cover.open(a)
    leave(why === 'owner' ? 'owner' : 'change')
    if (why === 'move' || why === 'press') {
      expect(lock).not.toHaveBeenCalled()
      local(why)
    }
    await tick()
    expect(lock).toHaveBeenCalledOnce()
    expect(commands()).toEqual([true])
    done.resolve(true)
    await tick()
    expect(commands()).toEqual([true, false])
    expect(idle).toHaveBeenCalledOnce()
  },
)

it('leaves locking and removal to the helper during quit or update', async () => {
  const { cover, a, commands, lock, lose, leave } = setup()
  await cover.open(a)
  leave('stop')
  lose('stop')
  await tick(12000)
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('asks the helper to lock on host crash, including cover updates', async () => {
  const { cover, a, set } = setup()
  await cover.open(a)
  await tick(1000)
  expect(set.mock.calls.map(([r]) => r.on && r.lockIfHostGone)).toEqual([true, true])
})

it('locks immediately on helper crash even without auto lock', async () => {
  const { cover, a, lock, lose } = setup()
  await cover.open(a)
  lose('exit')
  expect(lock).toHaveBeenCalledOnce()
})

it('covers an already locked screen before unlock', async () => {
  const { cover, a, lock, commands } = setup()
  cover.lockChanged(true)
  await cover.open(a)
  cover.lockChanged(false)
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('keeps all displays covered across hotplug and retries a partial cover', async () => {
  const { cover, a, lock, state, commands, settings } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  cover.ready(a)
  state({ ...ok, displays: [1, 2] })
  expect(a.reports).toHaveLength(1)
  state({ ...ok, ok: false })
  expect(a.reports.at(-1)?.state).toBe('failed')
  await tick(4999)
  expect(commands()).toEqual([true])
  await tick(1)
  expect(commands()).toEqual([true, true])
  expect(a.notices).toEqual(['privacy_uncovered', 'privacy_covered'])
  expect(lock).not.toHaveBeenCalled()
})

it('bounds opening and replies at three seconds and reports late success', async () => {
  const { a, cover, set } = setup()
  const answer = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(answer.promise)
  const start = vi.fn()
  const open = cover.open(a).then(start)
  cover.ready(a)
  cover.request(a, true)
  await tick(2999)
  expect(start).not.toHaveBeenCalled()
  expect(a.reports).toHaveLength(0)
  await tick(1)
  await open
  expect(a.reports.at(-1)?.state).toBe('failed')
  answer.resolve(ok)
  await tick()
  expect(a.reports.at(-1)?.state).toBe('on')
  expect(a.notices).toEqual(['privacy_uncovered', 'privacy_covered'])
})

it('keeps the image after lock failure and retries on later input', async () => {
  const { a, cover, lock, local, warn, commands, leave, settings } = setup()
  settings.privacyLook = 'black'
  lock.mockResolvedValueOnce(false)
  await cover.open(a)
  leave('owner')
  await tick(4999)
  local('move')
  expect(lock).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledOnce()
  expect(commands()).toEqual([true])
  await tick(2)
  local('press')
  await tick()
  expect(commands()).toEqual([true, false])
})

it('requires a system lock event on Windows, even after the command succeeded', async () => {
  const { a, cover, leave, commands, warn, settings } = setup(true, 'win32')
  settings.privacyLook = 'black'
  await cover.open(a)
  leave('owner')
  await tick(3000)
  expect(commands()).toEqual([true])
  expect(warn).toHaveBeenCalledOnce()
  cover.lockChanged(true)
  await tick()
  expect(commands()).toEqual([true, false])
})

it('lets local input reclaim a manual read-only cover', async () => {
  const { a, cover, local, lock, commands } = setup(false)
  a.mode = 'view'
  await cover.open(a)
  cover.ready(a)
  cover.request(a, true)
  await tick()
  local('move')
  await tick()
  expect(lock).toHaveBeenCalledOnce()
  expect(commands()).toEqual([true, false])
  expect(a.reports.at(-1)).toMatchObject({ state: 'off', removable: false })
})

it('does not lock on an aborted open or a disabled setting', async () => {
  const { a, cover, settings, commands, lock, leave, live } = setup()
  await cover.open(a)
  leave('abort')
  await tick()
  settings.privacyScreen = false
  live.push(a)
  await cover.open(a)
  settings.privacyScreen = true
  cover.settingsChanged()
  await tick()
  settings.privacyScreen = false
  cover.settingsChanged()
  await tick()
  expect(commands()).toEqual([true, false, true, false])
  expect(lock).not.toHaveBeenCalled()
})

it.each(['disabled', 'unsupported'])('sends nothing when %s', async (reason) => {
  const { a, cover, source, set } = setup()
  if (reason === 'disabled') source.enabled = false
  else source.channel = undefined
  await cover.open(a)
  cover.ready(a)
  cover.request(a, true)
  expect(a.reports).toEqual([])
  expect(set).not.toHaveBeenCalled()
})

it('takes over a pending preview without waiting for it to return or uncovering', async () => {
  const { a, cover, screen, set, commands, local, reveal, settings } = setup()
  settings.privacyLook = 'black'
  const first = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(first.promise)
  const preview = screen.preview()
  await tick()
  const open = cover.open(a)
  await preview
  local('press')
  expect(commands()).toEqual([true])
  first.resolve(ok)
  await open
  await screen.preview()
  await tick(6000)
  expect(commands()).toEqual([true, true])
  expect(set.mock.calls[1]![0]).toMatchObject({ lockIfHostGone: true })
  expect(reveal).toHaveBeenCalledOnce()
})

it('waits for a preview release already in progress', async () => {
  const { a, cover, screen, set, commands, local } = setup()
  const end = Promise.withResolvers<CoverResult>()
  set.mockResolvedValueOnce(ok).mockReturnValueOnce(end.promise)
  const preview = screen.preview()
  await tick()
  local('press')
  await tick()
  const open = cover.open(a)
  await tick()
  expect(commands()).toEqual([true, false])
  end.resolve(off)
  await Promise.all([open, preview])
  expect(commands()).toEqual([true, false, true])
})

it('reports removal rights per viewer and refuses owner-demoted requests', async () => {
  const { a, b, live, cover, commands } = setup()
  live.push(b)
  await cover.open(a)
  cover.ready(a)
  cover.ready(b)
  cover.request(b, false)
  cover.request(b, true)
  expect(b.reports.map((m) => m.removable)).toEqual([false, false, false])
  a.mode = 'view'
  b.mode = 'control'
  cover.sync()
  expect(a.reports.at(-1)?.removable).toBe(false)
  expect(b.reports.at(-1)?.removable).toBe(true)
  cover.request(b, false)
  await tick()
  b.mode = 'view'
  cover.sync()
  cover.request(b, true, true)
  expect(b.reports.at(-1)).toMatchObject({ state: 'off', removable: false })
  cover.request(a, true)
  await tick()
  expect(a.reports.at(-1)).toMatchObject({ state: 'on', removable: true })
  expect(b.reports.at(-1)).toMatchObject({ state: 'on', removable: false })
  b.mode = 'control'
  cover.sync()
  expect(a.reports.at(-1)?.removable).toBe(false)
  expect(commands()).toEqual([true, false, true])
})

it('immediately retries on request and coalesces updates while writing', async () => {
  const { a, cover, set, commands } = setup()
  set.mockResolvedValueOnce({ ...ok, ok: false })
  await cover.open(a)
  cover.ready(a)
  expect(a.reports.at(-1)?.state).toBe('failed')
  const retry = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(retry.promise)
  cover.request(a, true)
  await tick()
  for (const x of [1, 2, 3])
    cover.pass({ passRects: [{ x, y: 0, width: 20, height: 40 }], passKeys: [] })
  expect(commands()).toEqual([true, true])
  retry.resolve(ok)
  await tick()
  expect(commands()).toEqual([true, true, true])
  expect(set.mock.calls[2]![0]).toMatchObject({ passRects: [{ x: 3 }] })
})

it('forces a stuck release only after three attempts', async () => {
  const { a, cover, set, channel, commands } = setup()
  await cover.open(a)
  set.mockResolvedValue({ ...off, inputBlocked: true })
  cover.request(a, false)
  await tick(1999)
  expect(channel.terminate).not.toHaveBeenCalled()
  await tick(1)
  expect(commands()).toEqual([true, false, false, false])
  expect(channel.terminate).toHaveBeenCalledOnce()
})

it('stops the helper after eight seconds without a removal reply following screen lock', async () => {
  const { a, cover, set, channel, leave, settings, lock, commands } = setup()
  settings.autoLockOnDisconnect = true
  await cover.open(a)
  set.mockReturnValue(new Promise(() => {}))
  leave()
  await tick()
  expect(lock).toHaveBeenCalledOnce()
  await tick(7999)
  expect(channel.terminate).not.toHaveBeenCalled()
  await tick(1)
  expect(channel.terminate).toHaveBeenCalledOnce()
  expect(commands()).toEqual([true, false])
  expect(lock).toHaveBeenCalledOnce()
})

it('allows six seconds for removal during the lock animation', async () => {
  const { a, cover, set, channel, leave, settings, commands } = setup()
  settings.autoLockOnDisconnect = true
  await cover.open(a)
  const slow = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(slow.promise)
  leave()
  await tick(6000)
  expect(cover.busy).toBe(true)
  slow.resolve(off)
  await tick()
  expect(cover.busy).toBe(false)
  await tick(2000)
  expect(channel.terminate).not.toHaveBeenCalled()
  expect(commands()).toEqual([true, false])
})

it('keeps the helper if a new cover supersedes a stalled removal', async () => {
  const { a, cover, set, channel, commands } = setup()
  await cover.open(a)
  set.mockReturnValueOnce(new Promise(() => {}))
  cover.request(a, false)
  await tick(7999)
  cover.request(a, true)
  await tick(1)
  expect(channel.terminate).not.toHaveBeenCalled()
  expect(commands()).toEqual([true, false, true])
})

it.each([true, false])(
  'terminates a withdrawn channel after lock or ten seconds (%s)',
  async (locked) => {
    const { a, cover, channel, lose, lock } = setup()
    lock.mockResolvedValue(locked)
    await cover.open(a)
    lose('withdrawn')
    await tick(9999)
    expect(channel.terminate).toHaveBeenCalledTimes(locked ? 1 : 0)
    await tick(1)
    expect(channel.terminate).toHaveBeenCalledOnce()
  },
)

const silent = () =>
  new Promise<CoverResult>((_, reject) => setTimeout(() => reject(new Error('no reply')), 10_000))

it.each(['clock', 'black', 'picture'] as const)(
  'locks an unattended computer once the helper stops answering behind the %s',
  async (look) => {
    const { a, cover, set, channel, settings, leave, lock } = setup()
    settings.privacyLook = look
    await cover.open(a)
    leave()
    set.mockImplementation(silent)
    await tick(5000)
    expect(lock).not.toHaveBeenCalled()
    await tick(66_000)
    expect(lock).toHaveBeenCalledOnce()
    await tick(8000)
    expect(channel.terminate).toHaveBeenCalledOnce()
  },
)

it('locks if the helper had already stopped answering when the controller left', async () => {
  const { a, cover, set, channel, settings, leave, lock } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  cover.ready(a)
  set.mockImplementation(silent)
  cover.refresh()
  await tick(10_000)
  expect(a.reports.at(-1)?.state).toBe('failed')
  leave()
  await tick()
  expect(lock).toHaveBeenCalledOnce()
  await tick(8000)
  expect(channel.terminate).toHaveBeenCalledOnce()
})

it('keeps checking an answering helper without locking', async () => {
  const { a, cover, commands, settings, leave, lock } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  leave()
  await tick(59_999)
  expect(commands()).toEqual([true])
  await tick(120_001)
  expect(commands()).toEqual([true, true, true, true])
  expect(lock).not.toHaveBeenCalled()
})

it.each([true, false])(
  'offers to remove the cover after three failed locks without local input (answering %s)',
  async (answers) => {
    const { a, cover, set, leave, lock, commands } = setup()
    lock.mockResolvedValue(false)
    await cover.open(a)
    if (!answers) set.mockImplementation(silent)
    leave('owner')
    await tick(9999)
    expect(cover.lockFailed).toBe(false)
    await tick(1)
    expect(cover.lockFailed).toBe(true)
    await tick(300_000)
    expect(lock).toHaveBeenCalledTimes(3)
    expect(commands()).not.toContain(false)
    cover.reclaim()
    await tick(10_000)
    expect(lock).toHaveBeenCalledTimes(4)
    expect(commands().at(-1)).toBe(false)
  },
)

it('still locks if the privacy screen is turned off during key release', async () => {
  const { a, cover, live, lock, settings, commands } = setup()
  settings.autoLockOnDisconnect = true
  await cover.open(a)
  live.length = 0
  cover.sync('change', undefined, new Promise(() => {}))
  await tick()
  expect(lock).not.toHaveBeenCalled()
  settings.privacyScreen = false
  cover.settingsChanged()
  await tick()
  expect(lock).toHaveBeenCalledOnce()
  expect(commands()).toEqual([true, false])
})

it('uses the minute tick alone to check a held clock cover', async () => {
  const { a, cover, commands, leave, lock } = setup()
  await cover.open(a)
  const timers = vi.getTimerCount()
  leave()
  expect(vi.getTimerCount()).toBe(timers)
  await tick(121_000)
  expect(commands()).toEqual([true, true, true, true])
  expect(lock).not.toHaveBeenCalled()
})

it('stops checking a held black cover when a controller returns', async () => {
  const { a, cover, live, commands, settings, leave, lock } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  leave()
  await tick(59_999)
  live.push(a)
  await cover.open(a)
  await tick(60_000)
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('cancels a scheduled lock retry when the helper is stopping', async () => {
  const { a, cover, leave, lock } = setup()
  lock.mockResolvedValue(false)
  await cover.open(a)
  leave('owner')
  await tick()
  leave('stop')
  await tick(10_000)
  expect(lock).toHaveBeenCalledOnce()
})

it('keeps the five second lock retry delay across partial cover reports', async () => {
  const { a, cover, leave, state, lock } = setup()
  lock.mockResolvedValue(false)
  await cover.open(a)
  leave()
  state({ ...ok, ok: false })
  await tick(100)
  state({ ...ok, ok: false })
  await tick(4899)
  expect(lock).toHaveBeenCalledOnce()
  await tick(1)
  expect(lock).toHaveBeenCalledTimes(2)
})

it('keeps a failed cover retry on a five second interval and reports success', async () => {
  const { a, cover, commands, set } = setup()
  set.mockResolvedValueOnce({ ...off, ok: false })
  await cover.open(a)
  cover.ready(a)
  await tick(4999)
  expect(commands()).toEqual([true])
  await tick(1)
  expect(commands()).toEqual([true, true])
  expect(a.reports.map((m) => m.state)).toEqual(['failed', 'on'])
})

it('falls back to a clock, updates at the minute, on wake and when changing the look', async () => {
  const { a, cover, settings, set, commands } = setup()
  settings.privacyLook = 'picture'
  set.mockResolvedValueOnce({ ...ok, imageFailed: true })
  await cover.open(a)
  expect(set.mock.calls[1]![0]).toMatchObject({ clock: { time: '12:46' } })
  await tick(1000)
  expect(set.mock.calls[2]![0]).toMatchObject({ clock: { time: '12:47' } })
  vi.setSystemTime(new Date(2026, 11, 28, 14, 34))
  cover.refresh()
  await tick()
  expect(set.mock.calls[3]![0]).toMatchObject({ clock: { time: privacyTime(new Date()) } })
  settings.privacyLook = 'black'
  cover.settingsChanged()
  await tick(60000)
  expect(commands()).toEqual([true, true, true, true, true])
  expect(set.mock.calls.at(-1)![0]).not.toHaveProperty('clock')
})

it('ignores late lock confirmation during a new session', async () => {
  const { a, cover, live, leave, lock, commands } = setup()
  const done = Promise.withResolvers<boolean>()
  lock.mockReturnValueOnce(done.promise)
  await cover.open(a)
  leave('owner')
  live.push(viewer('next'))
  await cover.open(live[0]!)
  done.resolve(true)
  await tick()
  expect(commands()).toEqual([true])
})

it('resumes auto cover for a different device after a route swap', async () => {
  const { a, cover, live, commands } = setup()
  await cover.open(a)
  cover.request(a, false)
  await tick()
  a.mode = 'view'
  const next = viewer('second', 'control', 'a')
  live.push(next)
  await cover.open(next)
  expect(commands()).toEqual([true, false])
  live.splice(0, 2, viewer('other'))
  await cover.open(live[0]!)
  expect(commands()).toEqual([true, false, true])
})

it('stops retrying an empty failed cover after disconnect', async () => {
  const { a, cover, set, leave, commands, lock } = setup()
  set.mockResolvedValueOnce({ ...off, ok: false })
  await cover.open(a)
  leave()
  await tick(61000)
  expect(cover.busy).toBe(false)
  expect(commands()).toEqual([true, false])
  expect(lock).not.toHaveBeenCalled()
})

it('does not issue another cover while handing quit over to the helper', async () => {
  const { a, cover, leave, commands, lock, local } = setup()
  await cover.open(a)
  leave('stop')
  cover.pass({ passKeys: [], passRects: [] })
  local('move')
  await tick(5000)
  expect(commands()).toEqual([true])
  expect(lock).not.toHaveBeenCalled()
})

it('keeps an existing cover on abort and releases it only on a system lock', async () => {
  const { a, cover, leave, commands, lock, live } = setup()
  await cover.open(a)
  leave()
  live.push(a)
  await cover.open(a)
  leave('abort')
  await tick()
  expect(commands()).toEqual([true])
  cover.lockChanged(true)
  await tick()
  expect(commands()).toEqual([true, false])
  expect(lock).not.toHaveBeenCalled()
})

it('replies once per slow manual request and once on recovery', async () => {
  const { a, cover, set } = setup(false)
  const result = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(result.promise)
  await cover.open(a)
  cover.ready(a)
  cover.request(a, true)
  cover.request(a, true)
  await tick(2999)
  expect(a.reports).toHaveLength(1)
  await tick(1)
  expect(a.reports.map((m) => m.state)).toEqual(['off', 'failed', 'failed'])
  result.resolve(ok)
  await tick()
  expect(a.reports.map((m) => m.state)).toEqual(['off', 'failed', 'failed', 'on'])
})

it('keeps the cover on a switch to an agent until local input', async () => {
  const { a, cover, live, local, commands, lock } = setup()
  await cover.open(a)
  const agent = viewer('agent')
  agent.caller.kind = 'agent'
  a.mode = 'view'
  live.push(agent)
  cover.sync()
  cover.ready(agent)
  expect(agent.reports).toHaveLength(0)
  expect(lock).not.toHaveBeenCalled()
  local('press')
  await tick()
  expect(commands()).toEqual([true, false])
})

it('takes over after the in-flight preview release without retrying it', async () => {
  const { a, screen, cover, set, commands, local } = setup()
  const end = Promise.withResolvers<CoverResult>()
  set.mockResolvedValueOnce(ok).mockReturnValueOnce(end.promise)
  const preview = screen.preview()
  await tick()
  local('press')
  await tick()
  const open = cover.open(a)
  end.resolve({ ...off, inputBlocked: true })
  await tick()
  expect(commands()).toEqual([true, false, true])
  await Promise.all([open, preview])
})

it('does not count a preview state as confirmation of a remote cover', async () => {
  const { a, screen, cover, set, state } = setup()
  const first = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(first.promise)
  const preview = screen.preview()
  await tick()
  const ready = vi.fn()
  const open = cover.open(a).then(ready)
  await preview
  state(ok)
  await tick()
  expect(ready).not.toHaveBeenCalled()
  first.resolve(ok)
  await open
  expect(set.mock.calls.at(-1)![0]).toMatchObject({ lockIfHostGone: true })
})

it('leaves disconnect locking to the host during a requested release', async () => {
  const { a, cover, set, settings, leave, lock } = setup()
  settings.autoLockOnDisconnect = true
  await cover.open(a)
  const slow = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(slow.promise)
  cover.request(a, false)
  await tick()
  const handlesLock = cover.handlesLock
  leave()
  slow.resolve(off)
  await tick()
  expect(handlesLock).toBe(false)
  expect(lock).not.toHaveBeenCalled()
})

it('reports the previous state while a release is slow', async () => {
  const { a, cover, set } = setup()
  await cover.open(a)
  cover.ready(a)
  const slow = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(slow.promise)
  cover.request(a, false)
  await tick(3000)
  expect(a.reports.map((m) => m.state)).toEqual(['on', 'on'])
  expect(a.notices).toEqual([])
  slow.resolve(off)
  await tick()
  expect(a.reports.at(-1)?.state).toBe('off')
})

it('gives a new controller three seconds when taking over a pending release', async () => {
  const { a, live, cover, set } = setup()
  await cover.open(a)
  const slow = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(slow.promise)
  cover.request(a, false)
  await tick(2900)
  a.mode = 'view'
  const next = viewer('next')
  live.push(next)
  const started = vi.fn()
  const open = cover.open(next).then(started)
  await tick(2999)
  expect(started).not.toHaveBeenCalled()
  expect(a.reports).toEqual([{ type: 'privacy.changed', state: 'on', removable: false }])
  await tick(1)
  await open
  expect(started).toHaveBeenCalledOnce()
  slow.resolve(off)
  await tick()
  expect(a.reports.at(-1)?.state).toBe('on')
})

it.each(['before', 'after'])(
  'clears the helper when displays vanish %s disconnect',
  async (when) => {
    const { a, cover, commands, state, leave } = setup()
    await cover.open(a)
    if (when === 'after') leave()
    state({ ...off, ok: false })
    if (when === 'before') leave()
    await tick(10000)
    expect(cover.busy).toBe(false)
    expect(commands()).toEqual([true, false])
  },
)

it('leaves locking to the host during a settings release but owns a confirmed release', async () => {
  const { a, cover, settings, set, leave } = setup()
  await cover.open(a)
  settings.privacyScreen = false
  cover.settingsChanged()
  expect(cover.handlesLock).toBe(false)
  await tick()
  settings.privacyScreen = true
  cover.settingsChanged()
  await tick()
  set.mockReturnValueOnce(new Promise(() => {}))
  leave('owner')
  await tick()
  expect(cover.handlesLock).toBe(true)
})

it('locks immediately on loss of a held cover and waits for cleanup before going idle', async () => {
  const { a, cover, lock, settings, set, leave, state, commands, idle } = setup()
  settings.privacyLook = 'black'
  await cover.open(a)
  leave()
  const cleanup = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(cleanup.promise)
  state({ ...off, ok: false })
  expect(lock).toHaveBeenCalledOnce()
  await tick()
  expect(commands()).toEqual([true, false])
  expect(lock.mock.invocationCallOrder[0]).toBeLessThan(set.mock.invocationCallOrder[1]!)
  expect(idle).not.toHaveBeenCalled()
  cleanup.resolve(off)
  await tick()
  expect(idle).toHaveBeenCalledOnce()
})

it('clears a pending cover that never took effect without locking', async () => {
  const { a, cover, lock, set, leave, commands } = setup()
  const first = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(first.promise)
  const open = cover.open(a)
  await tick()
  leave()
  first.resolve({ ...off, ok: false })
  await tick(3000)
  await open
  expect(commands()).toEqual([true, false])
  expect(lock).not.toHaveBeenCalled()
})

it('publishes loss of manual removal rights before local locking completes', async () => {
  const { a, cover, lock, local } = setup(false)
  a.mode = 'view'
  lock.mockReturnValueOnce(new Promise(() => {}))
  cover.request(a, true)
  await tick()
  expect(a.reports.at(-1)?.removable).toBe(true)
  local('press')
  expect(a.reports.at(-1)).toMatchObject({ state: 'on', removable: false })
})

it('keeps the clock fallback when a display event overtakes the picture reply', async () => {
  const { a, cover, settings, set, state } = setup()
  settings.privacyLook = 'picture'
  const first = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(first.promise)
  const open = cover.open(a)
  await tick()
  state(ok)
  await open
  first.resolve({ ...ok, imageFailed: true })
  await tick()
  expect(set.mock.calls[1]?.[0]).toHaveProperty('clock')
})

it('asks Windows about a missed lock event after three seconds', async () => {
  const { a, cover, ask, leave, commands, settings, warn } = setup(true, 'win32')
  settings.privacyLook = 'black'
  ask.mockResolvedValue(true)
  await cover.open(a)
  leave('owner')
  await tick(2999)
  expect(ask).not.toHaveBeenCalled()
  await tick(1)
  expect(ask).toHaveBeenCalledOnce()
  expect(commands()).toEqual([true, false])
  expect(warn).not.toHaveBeenCalled()
})

it.each(['disconnect', 'local input'])(
  'checks a remembered lock before release on %s',
  async (how) => {
    const { a, cover, ask, lock, leave, local, commands } = setup()
    const done = Promise.withResolvers<boolean>()
    lock.mockReturnValueOnce(done.promise)
    ask.mockResolvedValue(false)
    cover.lockChanged(true)
    if (how === 'disconnect') {
      await cover.open(a)
      leave()
    } else {
      a.mode = 'view'
      cover.request(a, true)
      await tick()
      local('move')
    }
    await tick()
    expect(ask).toHaveBeenCalledOnce()
    expect(lock).toHaveBeenCalledOnce()
    expect(commands()).toEqual([true])
    done.resolve(true)
    await tick()
    expect(commands()).toEqual([true, false])
  },
)

it('keeps a remembered lock when the system cannot answer', async () => {
  const { a, cover, ask, lock, leave, commands } = setup()
  cover.lockChanged(true)
  await cover.open(a)
  leave()
  await tick()
  expect(ask).toHaveBeenCalledOnce()
  expect(lock).not.toHaveBeenCalled()
  expect(commands()).toEqual([true, false])
})

it('ignores display events from a pending release until the new cover is written', async () => {
  const { a, cover, live, set, state, commands } = setup()
  await cover.open(a)
  const release = Promise.withResolvers<CoverResult>()
  const show = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(release.promise).mockReturnValueOnce(show.promise)
  cover.request(a, false)
  const next = viewer('next')
  live.splice(0, 1, next)
  const started = vi.fn()
  const open = cover.open(next).then(started)
  state(ok)
  await tick()
  expect(started).not.toHaveBeenCalled()
  release.resolve(off)
  await tick()
  expect(commands()).toEqual([true, false, true])
  expect(started).not.toHaveBeenCalled()
  show.resolve(ok)
  await open
  expect(started).toHaveBeenCalledOnce()
})

it('answers a renewed manual request separately from the previous release', async () => {
  const { a, cover, set } = setup()
  await cover.open(a)
  const release = Promise.withResolvers<CoverResult>()
  set.mockReturnValueOnce(release.promise)
  cover.request(a, false)
  await tick(2900)
  cover.request(a, true)
  expect(a.reports.map((m) => m.state)).toEqual(['on'])
  await tick(3000)
  expect(a.reports.map((m) => m.state)).toEqual(['on', 'failed'])
  release.resolve(off)
  await tick()
  expect(a.reports.map((m) => m.state)).toEqual(['on', 'failed', 'on'])
})
