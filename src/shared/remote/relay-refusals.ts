import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

function fingerprint(token: string): string {
  return bytesToHex(sha256(utf8ToBytes(token)))
}

/** A renewal can race a refusal. Remember only a digest per node, with '' for main. */
export class RelayRefusals {
  private readonly refused = new Map<string, string>()

  get size(): number {
    return this.refused.size
  }

  clear(): void {
    this.refused.clear()
  }

  add(id: string, token: string): void {
    this.refused.set(id, fingerprint(token))
  }

  rejected(id: string, token: string): boolean {
    const previous = this.refused.get(id)
    if (!previous) return false
    if (previous === fingerprint(token)) return true
    this.refused.delete(id)
    return false
  }
}
