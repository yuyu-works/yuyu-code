// The user's order of each computer's Bots. The computer keeps it, so every device shows the same
// one. The view store holds it as last read, for the sidebar to draw before the computer answers
// and while it is away, and is all there is for a computer from before it kept one.

import { placeBots } from '@shared/bot-order'
import { toast } from '@renderer/components/ui/toast'
import { botKey, errorMessage, hostAt, isAnswerLost, rawBotId } from '@renderer/lib/host'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useBotsStore } from './bots'
import { THIS_COMPUTER, useViewStore } from './view'

const UNSENT_KEY = 'kettu.bot-order-unsent'

/** The computers, by id or `THIS_COMPUTER`, that have not taken the order set here yet. */
const unsent = new Set<string>(savedUnsent())
/** The computers from before they kept an order. */
const older = new Set<string>()
/** The last order on its way to each computer; the answer to an earlier one is out of date. */
const sending = new Map<string, symbol>()

function savedUnsent(): string[] {
  const saved = readJson<unknown>(UNSENT_KEY, [])
  return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []
}

function setUnsent(key: string, on: boolean): void {
  if (unsent.has(key) === on) return
  if (on) unsent.add(key)
  else unsent.delete(key)
  writeJson(UNSENT_KEY, [...unsent])
}

/** Puts a computer's Bots in `ids` order in the sidebar, among the others' where it mixes them. */
function show(key: string, ids: readonly string[]): void {
  useViewStore.setState((state) => {
    const mixed = state.globalBotOrder
    const placed =
      mixed.length > 0 ? placeBots([...new Set([...mixed, ...ids])], ids) : state.globalBotOrder
    if (state.botOrder[key]?.join() === ids.join() && placed.join() === mixed.join()) return state
    return { botOrder: { ...state.botOrder, [key]: [...ids] }, globalBotOrder: placed }
  })
}

/** Takes the order a computer keeps: read with its Bots, or told of as it changes. */
export function receiveBotOrder(hostId: string | null, order: readonly string[] | undefined): void {
  const key = hostId ?? THIS_COMPUTER
  if (order === undefined) {
    older.add(key)
    setUnsent(key, false)
    return
  }
  older.delete(key)
  if (sending.has(key)) return
  const own = useViewStore.getState().botOrder[key] ?? []
  if (own.length === 0) setUnsent(key, false)
  if (unsent.has(key)) void send(hostId, own, false)
  else if (order.length > 0) take(hostId, order)
  else if (own.length > 1) void send(hostId, own, true)
}

/** Puts a computer's Bots in `ids` order, here at once and then on that computer. */
export function setBotOrder(hostId: string | null, ids: readonly string[]): void {
  const key = hostId ?? THIS_COMPUTER
  show(key, ids)
  if (older.has(key)) return
  setUnsent(key, true)
  void send(hostId, ids, false)
}

function take(hostId: string | null, order: readonly string[]): void {
  show(
    hostId ?? THIS_COMPUTER,
    order.map((id) => botKey(hostId, id)),
  )
}

/** `ifUnset` hands over the order kept here from before the computer had one. */
async function send(
  hostId: string | null,
  ids: readonly string[],
  ifUnset: boolean,
): Promise<void> {
  const key = hostId ?? THIS_COMPUTER
  const turn = Symbol(key)
  sending.set(key, turn)
  try {
    const { order } = await hostAt(hostId, 'bots.setOrder', {
      order: ids.map(rawBotId),
      ...(ifUnset ? { ifUnset } : {}),
    })
    if (sending.get(key) !== turn) return
    setUnsent(key, false)
    if (order.length > 0) take(hostId, order)
  } catch (error) {
    // Without an answer it stays unsent, and goes again with the computer's next list.
    if (sending.get(key) !== turn || isAnswerLost(error)) return
    setUnsent(key, false)
    if (ifUnset) return
    toast(errorMessage(error), undefined, { tone: 'warning' })
    void useBotsStore.getState().load(hostId)
  } finally {
    if (sending.get(key) === turn) sending.delete(key)
  }
}
