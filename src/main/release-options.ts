import {
  isReleaseHighlightLang,
  isReleaseHighlightTheme,
  type ReleaseHighlightRequestOptions,
  type ReleaseNotesRangeRequestOptions,
  type ReleaseNotesRequestOptions,
} from '@shared/updates'

export function releaseHighlightOptions(value: unknown): ReleaseHighlightRequestOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Release highlight options must be an object')
  }
  const record = value as { lang?: unknown; theme?: unknown; revalidate?: unknown }
  if (!isReleaseHighlightLang(record.lang)) {
    throw new Error('Release highlight "lang" must be "zh" or "en"')
  }
  if (!isReleaseHighlightTheme(record.theme)) {
    throw new Error('Release highlight "theme" must be "light" or "dark"')
  }
  if (record.revalidate !== undefined && typeof record.revalidate !== 'boolean') {
    throw new Error('Release highlight "revalidate" must be a boolean')
  }
  return {
    lang: record.lang,
    theme: record.theme,
    ...(record.revalidate ? { revalidate: true } : {}),
  }
}

export function releaseNotesOptions(value: unknown): ReleaseNotesRequestOptions | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Release notes options must be an object')
  }
  const revalidate = (value as { revalidate?: unknown }).revalidate
  if (revalidate !== undefined && typeof revalidate !== 'boolean') {
    throw new Error('Release notes "revalidate" must be a boolean')
  }
  return revalidate ? { revalidate: true } : undefined
}

export function releaseNotesRangeOptions(
  value: unknown,
): ReleaseNotesRangeRequestOptions | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Release notes range options must be an object')
  }
  const record = value as { revalidate?: unknown; fromVersion?: unknown; limit?: unknown }
  if (record.revalidate !== undefined && typeof record.revalidate !== 'boolean') {
    throw new Error('Release notes "revalidate" must be a boolean')
  }
  if (
    record.fromVersion !== undefined &&
    record.fromVersion !== null &&
    typeof record.fromVersion !== 'string'
  ) {
    throw new Error('Release notes "fromVersion" must be a string or null')
  }
  if (
    record.limit !== undefined &&
    (typeof record.limit !== 'number' || !Number.isFinite(record.limit) || record.limit <= 0)
  ) {
    throw new Error('Release notes "limit" must be a positive number')
  }
  return {
    ...(record.revalidate ? { revalidate: true } : {}),
    ...(record.fromVersion !== undefined ? { fromVersion: record.fromVersion } : {}),
    ...(record.limit !== undefined ? { limit: record.limit } : {}),
  }
}
