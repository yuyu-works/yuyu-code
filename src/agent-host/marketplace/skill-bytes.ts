export const BYTES_PER_MB = 1024 * 1024

export function formatSkillBytes(bytes: number, minDisplayMb?: number): string {
  if (bytes >= BYTES_PER_MB) {
    const mb = bytes / BYTES_PER_MB
    const fixed = mb.toFixed(1)
    if (minDisplayMb !== undefined && Number(fixed) <= minDisplayMb) {
      return `${(Math.ceil(mb * 10) / 10).toFixed(1)} MB`
    }
    return `${fixed} MB`
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${bytes} B`
}
