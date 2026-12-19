export function versionCode(version: string): number
export function highlightOf(notes: string, heading: string, colon: string): string
export function androidLatest(release: {
  version: string
  size: number
  sha256: string
  publishedAt: Date
  notes: string
  downloads: string
}): {
  version: string
  versionCode: number
  tag: string
  url: string
  publishedAt: number
  size: number
  sha256: string
  notes: string
}
