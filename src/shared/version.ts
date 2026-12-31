// Shared by host version checks and the Marketplace, including clients that load no UI catalogs.
export const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/

type Parts = [number, number, number, string | null]

function versionParts(version: string): Parts | null {
  const match = VERSION.exec(version)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4]?.slice(1) ?? null]
}

/** Orders versions by their numbers; a pre-release comes before its release. */
export function compareVersions(a: string, b: string): number {
  const x = versionParts(a)
  const y = versionParts(b)
  if (!x || !y) return a.localeCompare(b)
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number)
  }
  if (x[3] === y[3]) return 0
  if (x[3] === null) return 1
  if (y[3] === null) return -1
  return x[3].localeCompare(y[3], 'en', { numeric: true })
}

/** The minor version after the highest of `versions`, for a version that adds something. */
export function nextMinor(versions: readonly string[]): string {
  const highest = [...versions].sort(compareVersions).at(-1)
  const parts = highest ? versionParts(highest) : null
  return parts ? `${parts[0]}.${parts[1] + 1}.0` : '1.0.0'
}

/** The patch after the highest of `versions`, which a version without one of its own takes. */
export function nextPatch(versions: readonly string[]): string {
  const highest = [...versions].sort(compareVersions).at(-1)
  const parts = highest ? versionParts(highest) : null
  if (!parts) return '1.0.0'
  // A pre-release's release is the next version up from it.
  return parts[3] !== null
    ? `${parts[0]}.${parts[1]}.${parts[2]}`
    : `${parts[0]}.${parts[1]}.${parts[2] + 1}`
}
