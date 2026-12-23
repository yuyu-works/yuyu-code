import { randomUUID } from 'node:crypto'
import type { HostEvent } from '@shared/agent-host'
import type { PluginSource } from '@shared/plugins'

type Owner = { title: string; source: PluginSource; origin?: string | null; dir: string }

interface Prompt {
  pluginId: string
  permission: string
  ports: Set<string>
  result: Promise<boolean | null>
  finish(allow: boolean | null): void
}

/** A prompt belongs to a live installation, not merely a plugin name. */
export class PluginPermissionPrompts {
  private readonly pending = new Map<string, Prompt>()

  constructor(
    private readonly deps: {
      owner(id: string, permission: string): Owner | null
      windows(): string[]
      send(ports: Iterable<string>, event: HostEvent): void
    },
  ) {}

  /**
   * What the user says; null when no answer that counts came, as with no window to ask in, another
   * question of the plugin still open, or its time over.
   */
  ask(pluginId: string, permission: string): Promise<boolean | null> {
    const owner = this.deps.owner(pluginId, permission)
    const ports = new Set(this.deps.windows())
    if (!owner || !ports.size) return Promise.resolve(null)
    for (const prompt of this.pending.values()) {
      if (prompt.pluginId === pluginId) {
        return prompt.permission === permission ? prompt.result : Promise.resolve(null)
      }
    }

    const installDir = owner.dir
    const requestId = randomUUID()
    // Leave time for the call itself within the script's usual 30-second answer window.
    const timeout = 20_000
    const expiresAt = Date.now() + timeout
    const { promise, resolve } = Promise.withResolvers<boolean | null>()
    const finish = (allow: boolean | null): void => {
      if (!this.pending.delete(requestId)) return
      clearTimeout(timer)
      const stands =
        Date.now() < expiresAt && this.deps.owner(pluginId, permission)?.dir === installDir
      resolve(stands ? allow : null)
      this.deps.send(ports, { type: 'plugins.permissionSettled', requestId })
    }
    const timer = setTimeout(() => finish(null), timeout)
    this.pending.set(requestId, { pluginId, permission, ports, result: promise, finish })
    this.deps.send(ports, {
      type: 'plugins.permissionAsked',
      ask: {
        requestId,
        pluginId,
        title: owner.title,
        source: owner.source,
        ...(owner.origin !== undefined ? { origin: owner.origin } : {}),
        permission,
        expiresAt,
      },
    })
    return promise
  }

  answer(requestId: string, allow: boolean, portId: string): void {
    const prompt = this.pending.get(requestId)
    if (prompt?.ports.has(portId) && this.deps.windows().includes(portId)) prompt.finish(allow)
  }

  portClosed(portId: string): void {
    for (const prompt of this.pending.values()) {
      prompt.ports.delete(portId)
      if (!prompt.ports.size) prompt.finish(null)
    }
  }

  cancel(pluginId?: string): void {
    for (const prompt of this.pending.values()) {
      if (pluginId === undefined || prompt.pluginId === pluginId) prompt.finish(null)
    }
  }
}
