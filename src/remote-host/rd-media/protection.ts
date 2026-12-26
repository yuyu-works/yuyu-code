import { BLOCK } from './packet'

// Small, finite table of binomial tails. Aim for at least 99% probability
// of receiving k shards in a single pass, rounded up to whole packets.
const counts = new Uint8Array((BLOCK + 1) * 36)
function independent(k: number, loss: number): number {
  const percent = Math.min(35, Math.ceil(loss * 100))
  const slot = k * 36 + percent
  if (counts[slot]) return counts[slot]
  const p = percent / 100
  const limit = Math.ceil(k * 0.8)
  for (let m = 1; m < limit; m++) {
    const n = k + m
    let term = (1 - p) ** n
    let probability = term
    for (let i = 1; i <= m; i++) {
      term *= ((n - i + 1) * p) / (i * (1 - p))
      probability += term
    }
    if (probability >= 0.99) return (counts[slot] = m)
  }
  return (counts[slot] = limit)
}

export class Protection {
  loss = 0.03
  private history: { total: number; missing: number }[] = []
  private fractions?: number[]

  record(total: number, missing: number): void {
    this.history.push({ total, missing })
    if (this.history.length > 200) this.history.shift()
    this.fractions = undefined
  }

  count(k: number, spare: boolean): number {
    const usual = independent(k, this.loss + 0.015)
    if (this.history.length < 30) return usual
    this.fractions ??= this.history.map((b) => b.missing / b.total).sort((a, b) => a - b)
    const p = this.fractions[Math.floor(this.fractions.length * (spare ? 0.98 : 0.93))]
    return Math.max(usual, Math.ceil(k * Math.min(0.8, p / (1 - p))))
  }

  // Inflate the loss threshold by the observed dispersion relative to
  // independent drops. Bursts alone are poor evidence of congestion.
  dispersion(): number {
    if (this.history.length < 30) return 1.5
    const n = this.history.reduce((sum, b) => sum + b.total, 0)
    const p = Math.min(
      0.995,
      Math.max(0.005, this.history.reduce((sum, b) => sum + b.missing, 0) / n),
    )
    const variance = this.history.reduce((sum, b) => sum + (b.missing - b.total * p) ** 2, 0)
    return Math.max(1, Math.sqrt(variance / (n * p * (1 - p))))
  }
}
