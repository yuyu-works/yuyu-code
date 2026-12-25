// How the fields of a plugin's manifest are read: the shapes every part of it shares, and the
// error that names a field that does not fit.

export {
  badField,
  checkEntryName,
  isRecord,
  LANGUAGE,
  MAX_TEXT,
  refusal,
  shortTexts,
  texts,
  unknownValue,
} from './platform-fields'

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/**
 * A path a manifest names inside the package: `./` and parts with `/` between them, none of them
 * empty, `.` or `..`. Returns it without the `./`, or null when it could leave the package.
 */
export function packagePath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('./') || value.length > 512) return null
  const inner = value.slice(2)
  if (inner === '' || /[\\:*?"<>|]/.test(inner) || /\p{Cc}/u.test(inner)) return null
  const parts = inner.split('/')
  return parts.every(
    (part) =>
      part !== '' &&
      part !== '.' &&
      part !== '..' &&
      !/[. ]$/.test(part) &&
      !WINDOWS_RESERVED.test(part),
  )
    ? inner
    : null
}
