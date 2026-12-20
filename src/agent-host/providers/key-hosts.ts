// yuyu: Keeps a provider's key on the hosts of the addresses its user picked or typed.

import {
  PROVIDER_PROTOCOLS,
  type ProviderBalanceSpec,
  type ProviderEndpoints,
  type ProviderPreset,
} from '@shared/providers'
import { isGivenFor, keyOriginsOf } from '@shared/yuyu/key-origins'
import { readerBalanceUrl } from './balance'

const trimmed = (url: string | undefined): string => url?.trim().replace(/\/+$/, '') ?? ''

function hostOf(url: string | undefined): string | null {
  try {
    return new URL(url ?? '').host.toLowerCase()
  } catch {
    return null
  }
}

/** Whether the preset lists every one of the addresses, so that none is the user's own. */
export function presetListsEndpoints(
  preset: Pick<ProviderPreset, 'endpoints' | 'routes'>,
  endpoints: ProviderEndpoints,
): boolean {
  const lists = [preset.endpoints, ...(preset.routes ?? []).map((route) => route.endpoints)]
  const used = PROVIDER_PROTOCOLS.filter((protocol) => trimmed(endpoints[protocol]))
  return (
    used.length > 0 &&
    used.every((protocol) =>
      lists.some((list) => trimmed(list[protocol]) === trimmed(endpoints[protocol])),
    )
  )
}

/**
 * Keep a typed balance address in the settings, but discard a vendor default beside a relay.
 * Storing the address does not authorize sending credentials there.
 */
export function ownBalanceSpec(
  spec: ProviderBalanceSpec | null | undefined,
  endpoints: ProviderEndpoints,
  preset: Pick<ProviderPreset, 'balance'> | null,
): ProviderBalanceSpec | null {
  if (!spec) return null
  const readerUrl = readerBalanceUrl(spec.reader)
  const url = spec.url ?? readerUrl
  // Without an address of its own, the reading asks the provider's.
  if (!url) return spec
  const host = hostOf(url)
  const brought = preset ? [hostOf(readerUrl), hostOf(preset.balance?.url)] : []
  const typed = spec.url !== undefined && !brought.includes(host)
  const inUse = PROVIDER_PROTOCOLS.some((protocol) => hostOf(endpoints[protocol]) === host)
  return typed || (host !== null && inUse) ? spec : null
}

/** What is stored here for other addresses than the present ones, and not in use until they match. */
export interface HeldCredentials {
  /** Where the stored key may go. */
  keyOrigins?: string[]
  /** Headers that hold a key, which are no longer among the provider's. */
  headers?: { values: Record<string, string>; origins: string[] }
}

type PresetAddresses = Pick<ProviderPreset, 'endpoints' | 'routes'>

/** The origins of every address a preset lists for its vendor. */
export function presetOriginsOf({ endpoints, routes }: PresetAddresses): string[] {
  const lists = [endpoints, ...(routes ?? []).map((route) => route.endpoints)]
  return [...new Set(lists.flatMap(keyOriginsOf))]
}

/**
 * Every origin a key given for `origins` may go to. All of one vendor's, as its preset lists them,
 * are one; `known` are those of the preset on another computer, which may be a newer one.
 */
export function allowedOrigins(
  origins: readonly string[],
  preset: PresetAddresses | null,
  known: readonly string[] = [],
): readonly string[] {
  if (!preset || origins.length === 0) return origins
  const vendor = [...new Set([...presetOriginsOf(preset), ...known])]
  return origins.every((origin) => vendor.includes(origin)) ? vendor : origins
}

/** Whether a key may go to the addresses. */
export function mayGoTo(
  origins: readonly string[],
  endpoints: ProviderEndpoints,
  preset: PresetAddresses | null,
  known?: readonly string[],
): boolean {
  return isGivenFor(allowedOrigins(origins, preset, known), endpoints)
}

/** A reader with no fixed URL only queries the provider's own endpoints. */
export function mayReadBalance(
  spec: ProviderBalanceSpec | null,
  endpoints: ProviderEndpoints,
  preset: PresetAddresses | null,
  known?: readonly string[],
): boolean {
  const url = spec && (spec.url ?? readerBalanceUrl(spec.reader))
  return !url || mayGoTo(keyOriginsOf(endpoints), { chat: url }, preset, known)
}

/** Hold credentials for their original hosts so they work again if the addresses are restored. */
export function holdCredentials(
  own: {
    endpoints: ProviderEndpoints
    headers: Record<string, string>
    held?: HeldCredentials
  },
  endpoints: ProviderEndpoints,
  preset: PresetAddresses | null,
  known?: readonly string[],
): { headers: Record<string, string>; held: HeldCredentials | undefined } {
  const origins = keyOriginsOf(own.endpoints)
  const keyOrigins = own.held?.keyOrigins ?? origins
  const sets = [{ values: own.headers, origins }, own.held?.headers].filter(
    (set) => set !== undefined && Object.keys(set.values).length > 0,
  )
  const used = sets.find((set) => mayGoTo(set!.origins, endpoints, preset, known))
  const headers = sets.find((set) => set !== used)
  const held: HeldCredentials = {
    ...(mayGoTo(keyOrigins, endpoints, preset, known) ? {} : { keyOrigins }),
    ...(headers ? { headers } : {}),
  }
  return {
    headers: used?.values ?? {},
    held: Object.keys(held).length > 0 ? held : undefined,
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []

export function parseHeldCredentials(raw: unknown): HeldCredentials | undefined {
  if (!isRecord(raw)) return undefined
  const { keyOrigins, headers } = raw
  const held: HeldCredentials = {
    // Present but damaged, it still says that the key is for other addresses.
    ...(keyOrigins === undefined ? {} : { keyOrigins: textsOf(keyOrigins) }),
    ...(isRecord(headers) && isRecord(headers.values)
      ? {
          headers: {
            values: Object.fromEntries(
              Object.entries(headers.values).filter(
                (entry): entry is [string, string] => typeof entry[1] === 'string',
              ),
            ),
            origins: textsOf(headers.origins),
          },
        }
      : {}),
  }
  return Object.keys(held).length > 0 ? held : undefined
}
