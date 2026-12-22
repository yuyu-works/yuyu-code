import { expect, it, vi } from 'vitest'
import './index'

const exposed = vi.hoisted(() => new Map<string, object>())

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: object) => void exposed.set(name, api),
  },
  ipcRenderer: { on: () => {}, send: () => {}, invoke: async () => null },
  webUtils: {},
}))

it('gives the page no company servers, teams or tasks while the team edition is off', () => {
  const api = exposed.get('kettu')
  expect(api).toHaveProperty('account')
  expect(api).not.toHaveProperty('instances')
  expect(api).not.toHaveProperty('teams')
  expect(api).not.toHaveProperty('teamTasks')
})
