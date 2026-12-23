import { afterEach, expect, it, vi } from 'vitest'

const exposed = vi.hoisted(() => new Map<string, object>())

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: object) => void exposed.set(name, api),
  },
  ipcRenderer: { on: () => {}, send: () => {}, invoke: async () => null },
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
  exposed.clear()
  vi.resetModules()
})

it('gives the page no company servers, teams or tasks while the team edition is off', async () => {
  const api = await preload()
  expect(api).toHaveProperty('account')
  expect(api).not.toHaveProperty('instances')
  expect(api).not.toHaveProperty('teams')
  expect(api).not.toHaveProperty('teamTasks')
})

it("gives the page the system's version on a Mac", async () => {
  expect(await preload('darwin')).toMatchObject({ platform: 'darwin', macVersion: '26.4.1' })
})
