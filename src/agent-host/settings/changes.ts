export class Refusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Refusal'
  }
}

export function fields(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (input === undefined) return {}
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Refusal('The arguments must be an object.')
  }
  const o = input as Record<string, unknown>
  const unknown = Object.keys(o).find((key) => !allowed.includes(key))
  if (unknown !== undefined) throw new Refusal(`Unknown argument ${unknown}.`)
  return o
}

/** An undo refused because a row changed again since: its line no longer offers it. */
export class StaleUndo extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaleUndo'
  }
}
