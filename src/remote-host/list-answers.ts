import { CONDITIONAL_LISTS, LIST_ETAG_FEATURE, type Welcome } from '@shared/remote/protocol'

const LIMIT = 4 * 1024 * 1024

interface Entry {
  bytes: Buffer
  etag: string
  cost: number
}

export interface ListRead {
  key: string
  generation: number
  tag: string
}

/** One link's immutable JSON copies. A hit still needs a fresh answer from the host. */
export class ListAnswers {
  private readonly entries = new Map<string, Entry>()
  private used = 0
  private scope?: string
  private generation = 0

  welcome(welcome?: Welcome): void {
    const scope =
      welcome?.features.includes(LIST_ETAG_FEATURE) && welcome.listEpoch
        ? JSON.stringify([welcome.listEpoch, welcome.account, welcome.device.id])
        : undefined
    if (scope !== this.scope) this.clear()
    this.scope = scope
  }

  clear(): void {
    this.generation++
    this.entries.clear()
    this.used = 0
  }

  begin({ method, params }: Record<string, unknown>): ListRead | undefined {
    if (!this.scope || !CONDITIONAL_LISTS.has(method)) return
    const key = JSON.stringify({ method, params })
    if (Buffer.byteLength(key) > LIMIT) return
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
    return { key, generation: this.generation, tag: entry?.etag ?? '' }
  }

  current(read: ListRead): boolean {
    return read.generation === this.generation
  }

  restore(read: ListRead, tag: unknown): unknown {
    const entry = this.entries.get(read.key)
    if (this.current(read) && entry && entry.etag === tag && tag === read.tag) {
      return JSON.parse(entry.bytes.toString())
    }
    return undefined
  }

  save(read: ListRead, etag: unknown, json: string): void {
    if (!this.current(read) || typeof etag !== 'string' || !/^[a-f0-9]{64}$/.test(etag)) return
    const cost = Buffer.byteLength(read.key) + etag.length + Buffer.byteLength(json)
    if (cost > LIMIT) return
    this.remove(read.key)
    while (this.used + cost > LIMIT) this.remove(this.entries.keys().next().value!)
    this.entries.set(read.key, { etag, bytes: Buffer.from(json), cost })
    this.used += cost
  }

  private remove(key: string): void {
    this.used -= this.entries.get(key)?.cost ?? 0
    this.entries.delete(key)
  }
}
