import type { OwnRelayInit } from '@shared/host-control'
import { allowsOwnRelay, isAccessKey, ownRelayProblem } from '@shared/remote/own-relay'
import { MAX_ENABLED_OWN_RELAYS, isOwnRelayId } from '@shared/remote/relay'

/** One own relay entry as main sent it, null when invalid. */
const ownOf = (value: unknown, fallbackId = 'default'): OwnRelayInit | null => {
  const { id, name, url, pin, key } = (value ?? {}) as Record<string, unknown>
  if (typeof url !== 'string' || ownRelayProblem(url) !== null || !isAccessKey(key)) return null
  const resolvedId = typeof id === 'string' && isOwnRelayId(id) ? id : fallbackId
  const resolvedName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : null
  return {
    id: resolvedId,
    name: resolvedName,
    url,
    pin: typeof pin === 'string' ? pin : null,
    key,
  }
}

/** No list leaves the choice unrestricted. An empty list allows no self-hosted relay. */
export class OwnRelayPolicy {
  private allowed: string[] | undefined

  constructor(private readonly connect: (url: string, pin?: string) => WebSocket) {}

  get origins(): string[] | undefined {
    return this.allowed
  }

  setOrigins(origins: string[] | undefined): boolean {
    const previous = this.allowed
    this.allowed = origins
    return JSON.stringify(previous) !== JSON.stringify(origins)
  }

  // A retry or an accepted leg can outlive the settings that started it.
  readonly openSocket = (url: string, pin?: string): WebSocket => {
    if (!allowsOwnRelay(this.origins, url)) throw new Error('relay_not_allowed')
    return this.connect(url, pin)
  }

  parse(owns: unknown, own: unknown): OwnRelayInit[] {
    const out: OwnRelayInit[] = []
    const seenIds = new Set<string>()
    const seenUrls = new Set<string>()
    const add = (entry: OwnRelayInit | null): void => {
      if (!entry || out.length >= MAX_ENABLED_OWN_RELAYS) return
      if (!allowsOwnRelay(this.origins, entry.url)) return
      const id = entry.id ?? 'default'
      if (seenIds.has(id) || seenUrls.has(entry.url)) return
      seenIds.add(id)
      seenUrls.add(entry.url)
      out.push({ ...entry, id })
    }
    if (Array.isArray(owns)) {
      owns.forEach((raw, idx) => add(ownOf(raw, idx === 0 ? 'default' : `own-${idx + 1}`)))
    } else if (own !== undefined && own !== null) {
      add(ownOf(own, 'default'))
    }
    return out
  }
}
