import { randomUUID } from 'node:crypto'
import type { HostToMain } from '@shared/host-control'
import { PluginCallError } from '@shared/plugin-host'
import type { ProfileRequest } from '@shared/plugin-profiles'

export class ProfileRequests {
  private readonly pending = new Map<string, (value: unknown) => void>()

  constructor(private readonly send: (message: HostToMain) => void) {}

  request(pluginId: string, query: ProfileRequest): Promise<unknown> {
    if (this.pending.size >= 32) throw new PluginCallError('busy', 'Profile requests are busy')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.finish(id, undefined), 15000)
      timer.unref?.()
      this.pending.set(id, (value) => {
        clearTimeout(timer)
        if (value === undefined) reject(new PluginCallError('unavailable', 'Profiles unavailable'))
        else resolve(value)
      })
      try {
        this.send({ type: 'host:profile-request', pluginId, query, id })
      } catch {
        this.finish(id, undefined)
      }
    })
  }

  finish(id: string, value: unknown) {
    const settle = this.pending.get(id)
    this.pending.delete(id)
    settle?.(value)
  }
}
