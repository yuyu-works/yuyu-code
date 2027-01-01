import { specInputs, type MarketServer, type McpSpec } from '@shared/marketplace'
import {
  fixedKeysOf,
  isListOfKey,
  listOfInput,
  mcpTargetOf,
  plainInput,
  withoutTargets,
} from '@shared/yuyu/mcp-key-targets'

type Keys = Map<string, Map<string, string>>
type Targets = Map<string, Map<string, string[]>>

interface PreviousInputs {
  keys: Map<string, string> | undefined
  targets: Map<string, string[]> | undefined
}

/** The inputs of a spec by name, with whether each is a header. */
export function inputsOf(spec: McpSpec): Map<string, boolean> {
  return new Map(specInputs(spec).map((input) => [input.name, spec.type === 'http']))
}

/** The lists of `inputs` for their server as it is now, each with what `given` says of it. */
export function inputTargets(
  server: MarketServer | undefined,
  inputs: ReadonlyMap<string, string>,
  given: (name: string, value: string) => string[],
): Map<string, string[]> {
  return new Map(
    [...inputs].map(([name, value]) => [
      name,
      listOfInput(server, name, { value, targets: given(name, value) }),
    ]),
  )
}

// Only lists inferred without a server can be migrated on removal. An empty list read
// from the file or supplied by sync is an explicit restriction and must stay empty.
const inferredWithoutServer = new WeakSet<Map<string, string[]>>()

export function targetsForUndo(
  original: MarketServer,
  keys: Map<string, string>,
  targets: Map<string, string[]> | undefined,
): Map<string, string[]> | undefined {
  if (targets && !inferredWithoutServer.has(targets)) return targets
  return firstTargets(new Map([[original.id, keys]]), [original]).get(original.id)
}

/**
 * For a store from before these: each value is for its server as the settings have known it. One
 * that its server has no input for is for nothing, so it goes without a question.
 */
export function firstTargets(keys: Keys, servers: readonly MarketServer[]): Targets {
  return new Map(
    [...keys].map(([id, inputs]) => {
      const server = servers.find((each) => each.id === id)
      const declared = server && inputsOf(server.spec)
      const here = server ? [mcpTargetOf(server)] : []
      const given = (name: string): string[] =>
        server?.keyTargets?.[name] ?? (declared?.has(name) ? here : [])
      const lists = inputTargets(server, inputs, given)
      if (!server) inferredWithoutServer.add(lists)
      return [id, lists]
    }),
  )
}

/**
 * The inputs that are no keys, or name an address, where a server gets something else than before:
 * it was `previous`, or nobody here knows what it was, and `inputs` replace the values in `before`.
 */
export function movedInputs(
  { spec }: MarketServer,
  previous: McpSpec | undefined,
  before: PreviousInputs,
  inputs: ReadonlyMap<string, string>,
): string[] {
  const { keys, targets } = before
  const declared = new Map(specInputs(spec).map((input) => [input.name, input]))
  const had = previous && inputsOf(previous)
  return [...new Set([...(keys?.keys() ?? []), ...inputs.keys()])].filter((name) => {
    const input = declared.get(name)
    const told = (value: string | undefined, secret: boolean): string | null =>
      value === undefined ? null : plainInput(spec.type, { ...input, name, secret }, value)
    const list = targets?.get(name) ?? []
    // A value gets its list from the first server here that takes it.
    const isNew = had ? !had.has(name) : list.length === 0
    // One that was no key counts as such until now, also when its server just began to call it one.
    const wasKey = input?.secret !== false && isListOfKey(list)
    const was = isNew ? null : told(keys?.get(name), wasKey)
    return was !== (input ? told(inputs.get(name), input.secret) : null)
  })
}

/**
 * What the keys of a server were given for after such a change. One that stays keeps its list. A
 * server can take its address from another input, so the keys beside one that moved are asked for
 * again.
 */
export function nextTargets(
  server: MarketServer | undefined,
  previous: McpSpec | undefined,
  before: PreviousInputs,
  inputs: ReadonlyMap<string, string>,
  given: (name: string, kept: string[] | undefined) => string[],
): Map<string, string[]> {
  const { keys, targets } = before
  const moved = server ? movedInputs(server, previous, before, inputs) : []
  const next = inputTargets(server, inputs, (name, value) => {
    const list = targets?.get(name) ?? []
    const changed = moved.some((each) => each !== name)
    const kept = changed && server && inputsOf(server.spec).has(name) ? withoutTargets(list) : list
    return given(name, keys?.get(name) === value ? kept : undefined)
  })
  for (const { value } of server ? fixedKeysOf(server.spec) : []) {
    const list = moved.length > 0 ? [] : targets?.get(value)
    if (list && !next.has(value)) next.set(value, list)
  }
  return next
}

/**
 * The list a value came with. While the server here has no input for one that came along, they are
 * for a server that is still to come, so none of them is let go to the one that is here.
 */
export function listsFrom(
  server: MarketServer | undefined,
  names: Iterable<string>,
  lists: (name: string) => string[] | undefined,
): (name: string) => string[] | undefined {
  const declared = server && inputsOf(server.spec)
  if (!declared || [...names].every((name) => declared.has(name))) return lists
  return (name) => (declared.has(name) ? withoutTargets(lists(name) ?? []) : lists(name))
}
