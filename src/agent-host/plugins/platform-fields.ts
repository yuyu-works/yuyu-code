// Rules shared by the script format and the independently negotiated platform entry.
import { entryNameProblem } from '@shared/plugin-pages'
import {
  PLUGIN_TOOL_LIMITS,
  type PluginRefusalCode,
  type PluginTexts,
  type PluginToolArgument,
} from '@shared/plugins'
import { HostError } from '../errors'
import { t } from '../i18n'

export const MAX_TEXT = 2_000
export const MAX_LIST = 64
export const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
// Reject control characters and bidi overrides that hide displayed text.
export const UNPRINTABLE_LINE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u
export const UNPRINTABLE_TEXT = /(?![\t\n])[\p{Cc}\u202a-\u202e\u2066-\u2069]/u

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The names of permissions, which a later app may have more of. A bad domain is only a mistake.
export const PERMISSION_SHAPE = /^(?!network:)[a-z][\w.:*-]{0,199}$/i

// The reason for a format this app does not read says to update by itself.
const UPDATE_MAY_HELP: ReadonlySet<PluginRefusalCode> = new Set([
  'app_too_old',
  'api_unsupported',
  'schema_unsupported',
  'permission_unsupported',
  'value_unsupported',
])

/** Why a package is not installed, as the request's error. */
export function refusal(
  reason: string,
  code: PluginRefusalCode = 'invalid_manifest',
  updateMayHelp = UPDATE_MAY_HELP.has(code),
): HostError {
  const text = updateMayHelp ? 'plugins.invalidUpdate' : 'plugins.invalid'
  return new HostError('invalid_params', t(text, { reason }), { refused: code })
}

/** A value of a later version of the format, where this app must know each one. */
export function unknownValue(field: string, value: unknown): HostError {
  return typeof value === 'string'
    ? refusal(t('plugins.value', { field, value: value.slice(0, 100) }), 'value_unsupported')
    : badField(field)
}

export function badField(field: string): HostError {
  return refusal(t('plugins.field', { field }))
}

export function checkEntryName(
  label: string,
  field: string,
  kind: 'page' | 'plugin' = 'page',
): void {
  const problem = entryNameProblem(label)
  if (problem === null) return
  if (problem === 'system') {
    const key = kind === 'plugin' ? 'plugins.reservedPluginName' : 'plugins.slotReservedName'
    throw refusal(t(key, { name: label.trim() }))
  }
  throw badField(field)
}

export function optionalText(o: Record<string, unknown>, key: string, where = key): string | null {
  const value = o[key]
  if (value === undefined) return null
  if (typeof value !== 'string' || value.length > MAX_TEXT) throw badField(where)
  return value
}

export function texts(value: unknown, field: string): PluginTexts {
  if (value === undefined) return {}
  if (typeof value === 'string') {
    if (value.length > MAX_TEXT) throw badField(field)
    return { en: value }
  }
  if (!isRecord(value)) throw badField(field)
  const out: PluginTexts = {}
  for (const [language, text] of Object.entries(value)) {
    if (!LANGUAGE.test(language) || typeof text !== 'string' || text.length > MAX_TEXT) {
      throw badField(`${field}.${language}`)
    }
    out[language] = text
  }
  return out
}

/** A text by language whose every language is within `max`. */
export function shortTexts(value: unknown, field: string, max: number): PluginTexts {
  const out = texts(value, field)
  for (const [language, text] of Object.entries(out)) {
    if (text.length > max) throw badField(`${field}.${language}`)
  }
  return out
}

export const TOOL_ARGUMENT_TYPES = ['string', 'number', 'integer', 'boolean'] as const

export function toolArgument(raw: unknown, at: string): PluginToolArgument {
  if (!isRecord(raw)) throw badField(at)
  const type = (TOOL_ARGUMENT_TYPES as readonly unknown[]).includes(raw.type)
    ? (raw.type as PluginToolArgument['type'])
    : null
  if (type === null) throw unknownValue(`${at}.type`, raw.type)
  for (const key of Object.keys(raw)) {
    if (!['type', 'description', 'enum', 'minimum', 'maximum'].includes(key)) {
      throw badField(`${at}.${key.slice(0, 100)}`)
    }
  }
  const argument: PluginToolArgument = { type }
  const description = optionalText(raw, 'description', `${at}.description`)
  if (description !== null) argument.description = description
  if (raw.enum !== undefined) {
    const values = raw.enum
    if (
      type !== 'string' ||
      !Array.isArray(values) ||
      values.length === 0 ||
      values.length > PLUGIN_TOOL_LIMITS.enumValues ||
      !values.every(
        (value) => typeof value === 'string' && value.length <= PLUGIN_TOOL_LIMITS.enumChars,
      )
    ) {
      throw badField(`${at}.enum`)
    }
    argument.enum = values as string[]
  }
  for (const bound of ['minimum', 'maximum'] as const) {
    const value = raw[bound]
    if (value === undefined) continue
    if (
      type === 'string' ||
      type === 'boolean' ||
      typeof value !== 'number' ||
      !Number.isFinite(value)
    ) {
      throw badField(`${at}.${bound}`)
    }
    argument[bound] = value
  }
  return argument
}
