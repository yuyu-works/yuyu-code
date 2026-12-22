import { expect, it, vi } from 'vitest'

const exposed = vi.hoisted(() => new Map<string, object>())

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: object) => void exposed.set(name, api),
  },
  ipcRenderer: { on: () => {}, send: () => {}, invoke: async () => null },
  webUtils: {},
}))

it('gives the page no company servers or teams while the team edition is off', async () => {
  await import('./index')
  const api = exposed.get('kettu')
  expect(api).toHaveProperty('account')
  expect(api).not.toHaveProperty('instances')
  expect(api).not.toHaveProperty('teams')
})
