import { isDeepStrictEqual } from 'node:util'
import { specInputs, type MarketServer } from '@shared/marketplace'

export interface DeviceEdit {
  device: string
  before: readonly MarketServer[] | null
}

interface Inputs {
  keys: Map<string, Map<string, string>>
  targets: Map<string, Map<string, string[]>>
}

interface Replacement {
  device: string
  original: MarketServer
  installed: MarketServer
  keys: Map<string, string>
  targets: Map<string, string[]>
}

// The settings owner derives the lists again on each edit. They are not part of the form.
function sameOriginal(server: MarketServer, original: MarketServer): boolean {
  return isDeepStrictEqual(
    { ...server, keyTargets: undefined },
    { ...original, keyTargets: undefined },
  )
}

/** Keep only the previous generation while a device waits for replacement sign-in. */
export class MarketReplacementKeys {
  private readonly pending = new Map<string, Replacement>()

  forget(id: string): void {
    this.pending.delete(id)
  }

  prune(
    edit: DeviceEdit | undefined,
    published: readonly MarketServer[],
    current: readonly MarketServer[],
    stored: Inputs,
    next: Inputs,
  ): void {
    if (!edit && !this.pending.size) return
    const previous = new Map(edit?.before?.map((server) => [server.id, server] as const))
    const written = new Map(published.map((server) => [server.id, server]))
    for (const id of this.pending.keys()) {
      if (!written.has(id)) this.forget(id)
    }
    for (const server of current) {
      const { id } = server
      const before = previous.get(id)
      const held = this.pending.get(id)
      // The write queue may already see the result of another edit.
      if (!isDeepStrictEqual(written.get(id), server)) {
        this.forget(id)
        continue
      }
      if (held) {
        if (isDeepStrictEqual(server, held.installed)) continue
        this.forget(id)
        if (
          edit?.device === held.device &&
          isDeepStrictEqual(before, held.installed) &&
          sameOriginal(server, held.original)
        ) {
          // Restore the exact approvals, including any that were still awaiting confirmation.
          next.keys.set(id, held.keys)
          next.targets.set(id, held.targets)
        }
        continue
      }
      if (!edit || !before || server.spec.type !== 'http' || !server.spec.oauth) continue
      if (before.source === 'plugin' || server.source === 'plugin') continue
      const keys = stored.keys.get(id)
      const targets = stored.targets.get(id)
      if (!keys || !targets || keys.size <= (next.keys.get(id)?.size ?? 0)) continue
      const declared = new Set(specInputs(before.spec).map((input) => input.name))
      if ([...keys.keys()].some((name) => !declared.has(name) || !targets.has(name))) continue
      this.pending.set(id, {
        device: edit.device,
        original: before,
        installed: server,
        keys,
        targets,
      })
    }
  }
}
