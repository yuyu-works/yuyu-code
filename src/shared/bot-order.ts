// The user's order of one computer's Bots. The computer keeps it, so every device shows the same
// one, and Bots it does not name come after the others, the oldest first.

/** The most Bots an order may name. */
export const MAX_BOT_ORDER = 500

/**
 * `ids` with the Bots of `wanted` in its order, in the places they held between them. The others
 * keep theirs, so a client that shows only some of a computer's Bots moves only those.
 */
export function placeBots(ids: readonly string[], wanted: readonly string[]): string[] {
  const held = new Set(ids)
  const next = [...new Set(wanted)].filter((id) => held.has(id))
  const moving = new Set(next)
  let at = 0
  return ids.map((id) => (moving.has(id) ? next[at++]! : id))
}
