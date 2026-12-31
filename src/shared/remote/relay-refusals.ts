import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

function fingerprint(token: string): string {
  return bytesToHex(sha256(utf8ToBytes(token)))
}

const MAX_PER_NODE = 16
const MAX_NODES = 64
const LIFETIME = 24 * 3_600_000

/** Late refusals may arrive out of order. Keep only bounded, login-scoped fingerprints. */
export class RelayRefusals {
  private readonly refused = new Map<string, Map<string, number>>()

  constructor(private readonly now = () => performance.now()) {}

  get size(): number {
    return this.refused.size
  }

  clear(): void {
    this.refused.clear()
  }

  add(id: string, token: string): void {
    const entries = this.refused.get(id) ?? new Map<string, number>()
    const key = fingerprint(token)
    entries.delete(key)
    entries.set(key, this.now() + LIFETIME)
    if (entries.size > MAX_PER_NODE) entries.delete(entries.keys().next().value!)
    this.refused.delete(id)
    this.refused.set(id, entries)
    if (this.refused.size > MAX_NODES) this.refused.delete(this.refused.keys().next().value!)
  }

  rejected(id: string, token: string): boolean {
    const entries = this.refused.get(id)
    if (!entries) return false
    const now = this.now()
    for (const [key, deadline] of entries) if (deadline <= now) entries.delete(key)
    if (!entries.size) this.refused.delete(id)
    return entries.has(fingerprint(token))
  }
}
