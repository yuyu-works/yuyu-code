// Most range requests include the same year of history. Keep one bounded, immutable prefix
// in the worker and read the moving tail directly. A write into the prefix drops it in full.
import { DOLLARS } from '@shared/usage'
import type { PricedBucket } from './summary'
import { PRICES } from './model'

const LIMIT = 4 * 1024 * 1024
const BLOCK = 512
const WORDS = 16
const AMOUNTS = 2
type Chunk = { counts: Uint32Array; amounts: Float64Array; foreign?: Float64Array }

// Intern repeated project and model names. Keep prices as doubles. If any counter cannot
// round-trip through a word the query still sees the original row, and we skip caching.
class History {
  private chunks: Chunk[] = []
  private names: string[] = []
  private size = 0
  private bytes = 1024

  append(row: PricedBucket, names: Map<string, number>): boolean {
    const index = this.size % BLOCK
    if (index === 0) {
      this.bytes += BLOCK * (WORDS * 4 + AMOUNTS * 8) + 512
      if (this.bytes > LIMIT) return false
      this.chunks.push({
        counts: new Uint32Array(BLOCK * WORDS),
        amounts: new Float64Array(BLOCK * AMOUNTS),
      })
    }
    const chunk = this.chunks.at(-1)!
    const { counts, amounts } = chunk
    const i = index * WORDS
    for (let column = 0; column < WORDS; column++) {
      const value = row[column === 15 ? 16 : column]!
      if (typeof value === 'string') {
        let id = names.get(value)
        if (id === undefined) {
          this.bytes += 64 + 2 * value.length
          if (this.bytes > LIMIT) return false
          id = this.names.length
          names.set(value, id)
          this.names.push(value)
        }
        counts[i + column] = id
      } else {
        if (value >>> 0 !== value) return false
        counts[i + column] = value
      }
    }
    const j = index * AMOUNTS
    amounts[j] = row[15] ?? NaN
    amounts[j + 1] = row[17]
    // Dollar rows already have the billed amount in the normal price columns.
    if (row[5] !== DOLLARS) {
      if (!chunk.foreign) {
        this.bytes += BLOCK * AMOUNTS * 8 + 256
        if (this.bytes > LIMIT) return false
        chunk.foreign = new Float64Array(BLOCK * AMOUNTS)
      }
      chunk.foreign[j] = row[18]
      chunk.foreign[j + 1] = row[19]
    }
    this.size++
    return true
  }

  *rows(): Iterable<PricedBucket> {
    // The collector consumes each row synchronously and never keeps a reference to it.
    const row = [] as unknown as PricedBucket
    let remaining = this.size
    for (const { counts, amounts, foreign } of this.chunks) {
      for (
        let i = 0, j = 0;
        i < counts.length && remaining > 0;
        i += WORDS, j += AMOUNTS, remaining--
      ) {
        row[0] = counts[i]!
        for (let k = 1; k <= 5; k++) row[k] = this.names[counts[i + k]!]!
        for (let k = 6; k < 15; k++) row[k] = counts[i + k]!
        row[15] = Number.isNaN(amounts[j]!) ? null : amounts[j]!
        row[16] = counts[i + 15]!
        row[17] = amounts[j + 1]!
        row[18] = foreign?.[j] ?? 0
        row[19] = foreign?.[j + 1] ?? 0
        yield row
      }
    }
  }
}

export class SummaryHistory {
  private entry: {
    from: number
    to: number
    version: number
    prices: string
    history: History
  } | null = null

  invalidate(quarter?: number): void {
    if (
      quarter === undefined ||
      (this.entry && quarter >= this.entry.from && quarter < this.entry.to)
    )
      this.entry = null
  }

  *read(
    from: number,
    to: number,
    now: number,
    version: number,
    query: (start: number, end: number) => Iterable<PricedBucket>,
  ): Iterable<PricedBucket> {
    const entry = this.entry
    if (
      entry &&
      entry.from === from &&
      entry.to <= to &&
      entry.version === version &&
      entry.prices === PRICES.asOf
    ) {
      yield* entry.history.rows()
      yield* query(entry.to, to)
      return
    }
    // Short requests (tiles, menus, exports) must not evict a whole heatmap.
    const until = Math.min(now, to)
    if (until - from < 96 * 30) {
      yield* query(from, to)
      return
    }
    this.entry = null
    const names = new Map<string, number>()
    let history: History | null = new History()
    for (const row of query(from, to)) {
      if (history && row[0] < until && !history.append(row, names)) history = null
      yield row
    }
    if (history) this.entry = { from, to: until, version, prices: PRICES.asOf, history }
  }
}
