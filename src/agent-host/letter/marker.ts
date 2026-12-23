// Tells YUYU.API which requests come from Yuyu Code, so that credit only Yuyu Code may spend can
// pay for them. The header holds the app's version and nothing else. It goes to the addresses the
// bundled preset lists and to no other provider, nor to an address the user typed over the preset's.

import { HARNESS_PROTOCOL_LIMITS } from '@shared/agent-providers'
import type { ProviderProtocol } from '@shared/providers'
import type { HarnessId } from '@shared/thread'
import type { AcquireBridgeLeaseInput, BridgeTokenLease } from '../bridge'
import { presetOriginsOf } from '../providers/key-hosts'
import bundledPresets from '../providers/presets.json'
import type { Fetch } from '../proxy-fetch'

const MARKER = 'X-Yuyu-Code'
const MARKER_VALUE = /^[0-9A-Za-z.+-]{1,40}$/

/** How long a session waits for a bridge it needs for the marker alone. */
const BRIDGE_WAIT_MS = 3_000

type HeaderMap = Record<string, string>

/** The headers a request to `url` goes out with: `headers` themselves when it gets no marker. */
export type RequestMarker = (headers: HeaderMap, url: string) => HeaderMap

/** YUYU.API's own addresses, with one more in development to run against a local one. */
export function yuyuApiOrigins(devAddress?: string): ReadonlySet<string> {
  const preset = bundledPresets.presets.find(({ id }) => id === 'yuyu')
  const origins = new Set(preset ? presetOriginsOf(preset) : [])
  const dev = devAddress ? URL.parse(devAddress) : null
  if (dev) origins.add(dev.origin)
  return origins
}

export function requestMarker(origins: ReadonlySet<string>, appVersion: string): RequestMarker {
  if (!MARKER_VALUE.test(appVersion)) return (headers) => headers
  return (headers, url) => {
    const target = URL.parse(url)
    if (!target || !origins.has(target.origin)) return headers
    const others = Object.entries(headers).filter(
      ([name]) => name.trim().toLowerCase() !== MARKER.toLowerCase(),
    )
    return { ...Object.fromEntries(others), [MARKER]: appVersion }
  }
}

/** A fetch whose requests carry the marker where they get one. */
export function markingFetch(fetchFn: Fetch, mark: RequestMarker | undefined): Fetch {
  if (!mark) return fetchFn
  return ((input: Parameters<Fetch>[0], init?: RequestInit) => {
    const marker = input instanceof Request ? undefined : mark({}, String(input))[MARKER]
    if (!marker) return fetchFn(input, init)
    const headers = new Headers(init?.headers)
    headers.set(MARKER, marker)
    return fetchFn(input, { ...init, headers })
  }) as Fetch
}

/** Whether a harness sends these headers on a protocol itself. */
export function sendsHeaders(
  harnessId: HarnessId,
  protocol: ProviderProtocol,
  headers: HeaderMap,
): boolean {
  const limit = HARNESS_PROTOCOL_LIMITS[harnessId]?.[protocol]?.headers ?? true
  if (Object.keys(headers).length === 0) return true
  return typeof limit === 'function' ? limit(headers) : limit
}

/**
 * A lease on the bridge for a session that needs it only to send the marker, or null when the
 * bridge fails or is not ready soon, as while it downloads: the session then goes without.
 */
export async function leaseForMarker(
  bridge: { acquireLease(input: AcquireBridgeLeaseInput): Promise<BridgeTokenLease> } | undefined,
  input: AcquireBridgeLeaseInput,
): Promise<BridgeTokenLease | null> {
  if (!bridge) return null
  const asked = bridge.acquireLease(input).catch(() => null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), BRIDGE_WAIT_MS)
  })
  const first = await Promise.race([asked, late])
  clearTimeout(timer)
  if (first !== 'late') return first
  void asked.then((lease) => lease?.release())
  return null
}
