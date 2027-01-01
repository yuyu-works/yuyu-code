import { afterEach, expect, it, vi } from 'vitest'
import type { YuyuApi } from '@shared/ipc'

const flags = vi.hoisted(() => ({ hosted: true }))
vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  get HOSTED_TEAMS() {
    return flags.hosted
  },
}))

const exposed = vi.hoisted(() => new Map<string, object>())
const invoke = vi.hoisted(() => vi.fn<(channel: string) => Promise<null>>(async () => null))
const ipc = vi.hoisted(() => ({
  on: vi.fn<(channel: string, listener: (event: unknown, id: number) => void) => void>(),
  send: vi.fn(),
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: object) => void exposed.set(name, api),
  },
  ipcRenderer: { ...ipc, invoke },
  webUtils: {},
}))

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const realSystemVersion = Object.getOwnPropertyDescriptor(process, 'getSystemVersion')

/** Runs the preload as on `platform`, with the system version that only Electron's process gives. */
async function preload(platform: NodeJS.Platform = process.platform) {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform })
  Object.defineProperty(process, 'getSystemVersion', { configurable: true, value: () => '26.4.1' })
  vi.resetModules()
  await import('./index')
  return exposed.get('kettu')
}

// Other test files share this process, and the modules loaded in it.
afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  if (realSystemVersion) Object.defineProperty(process, 'getSystemVersion', realSystemVersion)
  else Reflect.deleteProperty(process, 'getSystemVersion')
  flags.hosted = true
  exposed.clear()
  ipc.on.mockClear()
  ipc.send.mockClear()
  vi.resetModules()
})

it('reports a failed reply before another draft runs out the quit deadline', async () => {
  const { app } = (await preload()) as YuyuApi
  const draft = Promise.withResolvers<void>()
  app.onBeforeQuitFlush!(() => draft.promise)
  app.onBeforeQuitFlush!(async () => false)
  const flush = ipc.on.mock.calls.find(([channel]) => channel === 'app:flush-before-quit')![1]
  ipc.send.mockClear()
  flush({}, 42)
  expect(ipc.send).toHaveBeenCalledWith('app:flush-before-quit-started', 42)
  await vi.waitFor(() => {
    expect(ipc.send).toHaveBeenCalledWith('app:flush-before-quit-done', 42, false)
  })
  draft.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(ipc.send).toHaveBeenCalledTimes(2)
})

it('never falls back to install if the download-only channel is unavailable', async () => {
  const { updates } = (await preload()) as YuyuApi
  invoke.mockClear().mockRejectedValueOnce(new Error('Unknown channel'))
  await expect(updates.downloadOnly!()).rejects.toThrow('Unknown channel')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('update:download-only')
  await updates.download()
  expect(invoke).toHaveBeenLastCalledWith('update:download')
})

it('gives the page no company servers, teams or tasks while the team edition is off', async () => {
  flags.hosted = false
  const api = await preload()
  expect(api).toHaveProperty('account')
  expect(api).not.toHaveProperty('instances')
  expect(api).not.toHaveProperty('teams')
  expect(api).not.toHaveProperty('teamTasks')
})

it("gives the page the system's version on a Mac", async () => {
  expect(await preload('darwin')).toMatchObject({ platform: 'darwin', macVersion: '26.4.1' })
})

it('makes signed invitation operations available without exposing company setup or tasks', async () => {
  flags.hosted = false
  invoke.mockClear()
  await preload()
  const off = invoke.mock.calls.slice()
  flags.hosted = true
  invoke.mockClear()
  const api = await preload()
  expect(api).toHaveProperty('teams.previewInviteWithChain')
  expect(api).not.toHaveProperty('instances')
  expect(api).not.toHaveProperty('teamTasks')
  expect(invoke.mock.calls).toEqual(off)
  expect(
    invoke.mock.calls.flat().filter((name) => /^(teams|team-tasks|instances):/.test(name)),
  ).toEqual([])
})

it('replays user presence to late subscribers and forwards checkPresence', async () => {
  const { app } = (await preload()) as YuyuApi
  const onPresence = ipc.on.mock.calls.find(([channel]) => channel === 'app:presence')![1]
  ;(onPresence as unknown as (event: unknown, present: boolean) => void)({}, false)
  const seen: boolean[] = []
  const off = app.onPresence!((present) => seen.push(present))
  expect(seen).toEqual([false])
  ;(onPresence as unknown as (event: unknown, present: boolean) => void)({}, true)
  expect(seen).toEqual([false, true])
  off()
  ;(onPresence as unknown as (event: unknown, present: boolean) => void)({}, false)
  expect(seen).toEqual([false, true])

  ipc.send.mockClear()
  app.checkPresence!()
  expect(ipc.send).toHaveBeenCalledWith('app:check-presence')
})
