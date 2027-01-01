interface Prefix {
  settledOutput: string
}

// Each appended slice can pin the entire input as it stood on that frame. In V8 a slice
// across a concatenation flattens it first. Do that in batches, preserving UTF-16 verbatim.
const BATCH_CHARS = 2048

export function compactPrefix<T extends Prefix>(state: T, previous?: T): T {
  const length = state.settledOutput.length
  if (
    !previous ||
    length < BATCH_CHARS ||
    Math.floor(length / BATCH_CHARS) === Math.floor(previous.settledOutput.length / BATCH_CHARS)
  ) {
    return state
  }
  return { ...state, settledOutput: (' ' + state.settledOutput).slice(1) }
}
