import { specInputs, type MarketServer } from '@shared/marketplace'

interface Vault {
  keys: Map<string, Map<string, string>>
  targets: Map<string, Map<string, string[]>>
  oauth: Map<string, string>
}

type Arrival = { mcpValues?: object; mcpOauth?: object }

// Only a download or a file from before the marker can introduce early names.
// The empty name cannot be an input and represents the server's OAuth state.
export function earlyNames(
  { keys, oauth }: Vault,
  servers: readonly MarketServer[] | null,
  saved: unknown,
  arrival?: Arrival,
): Record<string, string[]> {
  const early: [string, string[]][] = []
  for (const id of new Set([...keys.keys(), ...oauth.keys()])) {
    const spec = servers?.find((s) => s.id === id)?.spec
    const declared = new Set(spec ? specInputs(spec).map((input) => input.name) : [])
    if (spec?.type === 'http' && spec.oauth !== undefined) declared.add('')
    const prior = (saved as Record<string, unknown> | undefined)?.[id]
    const names = [...(keys.get(id)?.keys() ?? [])]
    if (oauth.has(id)) names.push('')
    const waiting = names.filter((name) => {
      if (declared.has(name)) return false
      const arrived = name ? arrival?.mcpValues : arrival?.mcpOauth
      if (saved === undefined || (arrived && Object.hasOwn(arrived, id))) return true
      return Array.isArray(prior) && prior.includes(name)
    })
    if (waiting.length) early.push([id, waiting])
  }
  return Object.fromEntries(early)
}

// Drop overflow from the waiting entries first, never from installed inputs.
export function fitEarly(
  { keys, oauth, targets }: Vault,
  early: Record<string, string[]>,
  limit: number,
  inputs: number,
): boolean {
  for (const [id, names] of Object.entries(early)) {
    const values = keys.get(id)
    if (oauth.size > limit && names.includes('')) oauth.delete(id)
    if (!values) continue
    if (keys.size > limit && [...values.keys()].every((name) => names.includes(name))) {
      keys.delete(id)
      targets.delete(id)
    }
    for (const name of names) {
      if (values.size <= inputs) break
      values.delete(name)
      targets.get(id)?.delete(name)
    }
  }
  if (keys.size > limit || oauth.size > limit) return false
  return [...keys.values()].every((v) => v.size <= inputs)
}

// Work on copies until the smaller file has been written successfully.
export function withoutEarly<T extends Vault & { early?: Record<string, string[]> }>(store: T): T {
  const keys = new Map(store.keys)
  const targets = new Map(store.targets)
  const oauth = new Map(store.oauth)
  for (const [id, names] of Object.entries(store.early ?? {})) {
    if (names.includes('')) oauth.delete(id)
    const values = new Map(keys.get(id))
    const lists = new Map(targets.get(id))
    for (const name of names) {
      if (!name) continue
      values.delete(name)
      lists.delete(name)
    }
    if (values.size) keys.set(id, values)
    else keys.delete(id)
    if (lists.size) targets.set(id, lists)
    else targets.delete(id)
  }
  return { ...store, keys, targets, oauth, early: {} }
}
