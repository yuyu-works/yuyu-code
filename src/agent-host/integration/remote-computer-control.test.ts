import { expect, it } from 'vitest'
import type { RemoteComputerControlAction } from '@shared/computer-use'
import { startTestHost } from '../testing/harness'

it('distinguishes failed screen control from a confirmed empty hold on a paired host', async () => {
  const device = { id: 'a'.repeat(32), name: 'Laptop' }
  const actions: RemoteComputerControlAction[] = []
  const host = await startTestHost({
    hostBridge: async (call) => {
      if (call.kind !== 'remote_desktop_agent_control') return { ok: true, data: [] }
      expect(call.deviceId).toBe(device.id)
      actions.push(call.action)
      if (call.action === 'hand-back') {
        return { ok: false, code: 'failed', message: 'Screen control timed out' }
      }
      if (call.action === 'release') throw new Error('Screen bridge disconnected')
      return { ok: true, data: { hold: null } }
    },
  })
  try {
    const port = host.connect(device)
    const control = (action: RemoteComputerControlAction) =>
      port.request('computer.remoteControl', { sourceSessionId: 'session-a', action })
    await expect(control('hand-back')).rejects.toThrow('Screen control timed out')
    await expect(control('release')).rejects.toThrow('Screen bridge disconnected')
    await expect(control('take-over')).resolves.toEqual({ hold: null })
    expect(actions).toEqual(['hand-back', 'release', 'take-over'])
  } finally {
    await host.stop()
  }
})
