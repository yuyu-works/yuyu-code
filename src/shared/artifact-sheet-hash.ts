/**
 * Deterministic 64-bit (16-hex-char) non-cryptographic fingerprint of canonical workbook JSON,
 * split into two independent 32-bit FNV-1a lanes so identical target texts match cleanly across
 * unmount/reopen even for empty insertions or deletions.
 */
export function hashWorkbookText(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x050c5d1f
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 ^= code & 0xff
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= (code >>> 8) ^ (code & 0xff)
    h2 = Math.imul(h2, 0x01000193) ^ (i & 0xff)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}
