// Reed-Solomon erasure coding over GF(256), with a systematic Cauchy
// matrix. Row and column indices are distinct because parity follows data.
const exp = new Uint8Array(510)
const log = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  exp[i] = exp[i + 255] = x
  log[x] = i
  x = (x << 1) ^ (x & 128 ? 0x11d : 0)
}
const products = Array.from({ length: 256 }, (_, a) =>
  Uint8Array.from({ length: 256 }, (_, b) => (a && b ? exp[log[a] + log[b]] : 0)),
)

function reciprocal(x: number): number {
  return exp[255 - log[x]]
}

function accumulate(out: Uint8Array, shard: Uint8Array, factor: number): void {
  const table = products[factor]
  for (let i = 0; i < out.length; i++) out[i] ^= table[shard[i]]
}

// Generate one shard at send time so a large key frame doesn't monopolize a tick.
export function parityShard(data: Uint8Array[], index: number): Uint8Array {
  const out = new Uint8Array(data[0].length)
  for (let i = 0; i < data.length; i++) accumulate(out, data[i], reciprocal(index ^ i))
  return out
}

// Solve only for missing data. The caller supplies distinct, equal-sized
// shards indexed by their positions in the block, including parity.
export function repair(shards: Map<number, Uint8Array>, count: number): boolean {
  if (shards.size < count) return false
  const missing: number[] = []
  for (let i = 0; i < count; i++) if (!shards.has(i)) missing.push(i)
  if (!missing.length) return true

  const rows = []
  for (const [index, shard] of shards) {
    if (index < count) continue
    const rhs = new Uint8Array(shard)
    for (let i = 0; i < count; i++) {
      const known = shards.get(i)
      if (known) accumulate(rhs, known, reciprocal(index ^ i))
    }
    rows.push({ coefficients: Uint8Array.from(missing, (i) => reciprocal(index ^ i)), rhs })
    if (rows.length === missing.length) break
  }

  // Every square submatrix is invertible, including each leading minor.
  for (let i = 0; i < rows.length; i++) {
    const pivot = rows[i]
    const scale = products[reciprocal(pivot.coefficients[i])]
    for (const vector of [pivot.coefficients, pivot.rhs]) {
      for (let j = 0; j < vector.length; j++) vector[j] = scale[vector[j]]
    }
    for (const row of rows) {
      if (row === pivot) continue
      const factor = row.coefficients[i]
      accumulate(row.coefficients, pivot.coefficients, factor)
      accumulate(row.rhs, pivot.rhs, factor)
    }
  }
  for (let i = 0; i < rows.length; i++) shards.set(missing[i], rows[i].rhs)
  return true
}
