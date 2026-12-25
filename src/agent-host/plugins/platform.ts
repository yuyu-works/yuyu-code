// Platform declarations never register script calls, pages or credentials on their own.
import { isDeepStrictEqual } from 'node:util'
import satisfies from 'semver/functions/satisfies'
import gtr from 'semver/ranges/gtr'
import validVersion from 'semver/functions/valid'
import validRange from 'semver/ranges/valid'
import { classifyHost } from '@shared/network-host'
import {
  pluginCapabilities,
  PLANNED_PERMISSIONS,
  PLUGIN_PLATFORMS,
  PLATFORM_LIMITS,
  PLATFORM_PERMISSIONS,
  type PlatformOperation,
  type PlatformProfile,
  type PlatformSecret,
  type PlatformTool,
  type PluginPlatform,
} from '@shared/plugin-platform'
import { entryNameProblem, isReservedEntryIcon } from '@shared/plugin-pages'
import { isPluginViewIcon, PLUGIN_VIEW_LIMITS } from '@shared/plugin-views'
import {
  appRelease,
  isPluginPermission,
  PLUGIN_SETTING_KEY,
  PLUGIN_TOOL_LIMITS,
  PLUGIN_TOOL_NAME,
  YUYU_PLUGIN_NAMESPACE,
  type PluginTexts,
} from '@shared/plugins'
import { t } from '../i18n'
import type { YuyuEntry } from './manifest'
import {
  MAX_LIST,
  MAX_TEXT,
  PERMISSION_SHAPE,
  TOOL_ARGUMENT_TYPES,
  UNPRINTABLE_LINE,
  UNPRINTABLE_TEXT,
  badField,
  isRecord,
  refusal,
  shortTexts,
  toolArgument,
} from './platform-fields'

const WHERE = `extensions["${YUYU_PLUGIN_NAMESPACE}"]`
const CAPABILITY = /^yuyu\.[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*@[1-9][0-9]*$/
const ID = /^[a-z][a-z0-9-]*$/
const SECRET_FIELDS = new Set(['key', 'type', 'title', 'required', 'sync', 'access'])
const PLATFORM_TOOL_LIMITS = { tools: 16, arguments: 16 } as const

export const YUYU_FIELDS = new Set([
  'app',
  'platform',
  'requires',
  'optional',
  'permissions',
  'optionalPermissions',
  'pages',
  'sidebar',
  'settings',
  'profiles',
  'tools',
])

export const PLATFORM_FIELDS = {
  'yuyu.pages': new Set(['id', 'title', 'icon']),
  'yuyu.sidebar': new Set(['id', 'page', 'title', 'icon']),
  'yuyu.settings': SECRET_FIELDS,
  'yuyu.profiles': new Set([
    'id',
    'kind',
    'auth',
    'secret',
    'secretKey',
    'downloadDomains',
    'operations',
  ]),
  'yuyu.profiles.secret': SECRET_FIELDS,
  'yuyu.profiles.operations': new Set([
    'id',
    'method',
    'path',
    'body',
    'parameters',
    'result',
    'poll',
  ]),
  'yuyu.tools': new Set(['name', 'description', 'intent', 'page', 'input']),
}

export const PLATFORM_VALUES = {
  'yuyu.settings.access': ['read', 'inject'],
  'yuyu.profiles.kind': ['endpoint'],
  'yuyu.profiles.auth': ['bearer', 'x-goog-api-key'],
  'yuyu.profiles.operations.method': ['POST'],
  'yuyu.profiles.operations.body': ['json', 'multipart'],
  'yuyu.profiles.result.kind': ['binary', 'json'],
  'yuyu.profiles.result.as': ['base64', 'dataUrl', 'url', 'auto'],
  'yuyu.tools.input.type': [...TOOL_ARGUMENT_TYPES, 'media[]', 'jobRef'],
} as const

function member<T extends string>(value: unknown, choices: readonly T[], at: string): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) throw badField(at)
  return value as T
}

function object(value: unknown, fields: ReadonlySet<string>, at: string) {
  if (!isRecord(value)) throw badField(at)
  for (const key of Object.keys(value)) {
    if (!fields.has(key)) throw badField(`${at}.${key.slice(0, 100)}`)
  }
  return value
}

function list<T>(
  value: unknown,
  max: number,
  at: string,
  read: (entry: unknown, at: string) => T,
): T[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max) throw badField(at)
  return value.map((entry: unknown, i) => read(entry, `${at}[${i}]`))
}

function unique(items: readonly string[], at: string) {
  if (new Set(items).size !== items.length) throw badField(at)
}

function names(value: unknown, at: string, accepts: (name: string) => boolean): string[] {
  const entries = list(value, MAX_LIST, at, (name, field) => {
    if (typeof name !== 'string' || name.length > 200 || !accepts(name)) throw badField(field)
    return name
  })
  unique(entries, at)
  return entries
}

function id(value: unknown, at: string) {
  if (typeof value !== 'string' || value.length > PLATFORM_LIMITS.idChars || !ID.test(value))
    throw badField(`${at}.id`)
  return value
}

function title(value: unknown, at: string): PluginTexts {
  const localized = shortTexts(value, `${at}.title`, PLUGIN_VIEW_LIMITS.title)
  if (Object.keys(localized).length === 0) throw badField(`${at}.title`)
  for (const label of Object.values(localized)) {
    if (!label.trim() || UNPRINTABLE_LINE.test(label)) throw badField(`${at}.title`)
  }
  return localized
}

function icon(value: unknown, at: string) {
  if (value === undefined) return {}
  if (value !== 'image' && value !== 'images' && !isPluginViewIcon(value))
    throw badField(`${at}.icon`)
  // An entry must not wear the icon of settings, an account, signing in or an approval.
  if (isReservedEntryIcon(value)) throw badField(`${at}.icon`)
  return { icon: value }
}

/** A page's or sidebar entry's name, in every language, must not pass for the app's own. */
function entryTitle(value: unknown, at: string): PluginTexts {
  const localized = title(value, at)
  if (Object.values(localized).some(entryNameProblem)) throw badField(`${at}.title`)
  return localized
}

function secret(value: unknown, at: string): PlatformSecret {
  const raw = object(value, SECRET_FIELDS, at)
  const { key, type } = raw
  if (typeof key !== 'string' || !PLUGIN_SETTING_KEY.test(key)) throw badField(`${at}.key`)
  if (type !== 'secret') throw badField(`${at}.type`)
  const access =
    raw.access === undefined
      ? 'read'
      : member(raw.access, PLATFORM_VALUES['yuyu.settings.access'], `${at}.access`)
  if (raw.required !== undefined && typeof raw.required !== 'boolean')
    throw badField(`${at}.required`)
  if (raw.sync !== undefined && typeof raw.sync !== 'boolean') throw badField(`${at}.sync`)
  // Omission opts a readable secret into credential sync. It must never opt in an injected one.
  if (access === 'inject' && raw.sync !== false) throw badField(`${at}.sync`)
  return {
    key,
    type,
    title: title(raw.title, at),
    required: raw.required === true,
    access,
    sync: raw.sync !== false,
  }
}

const RESULT_PATH = /^[a-zA-Z_]\w*(?:\[\])?(?:\.[a-zA-Z_]\w*(?:\[\])?)*$/

function result(value: unknown, at: string): PlatformOperation['result'] {
  if (!isRecord(value)) throw badField(at)
  const kind = member(value.kind, PLATFORM_VALUES['yuyu.profiles.result.kind'], `${at}.kind`)
  if (kind === 'binary') {
    object(value, new Set(['kind']), at)
    return { kind }
  }
  object(value, new Set(['kind', 'each', 'skipIf', 'firstOf']), at)
  const { each, skipIf } = value
  if (typeof each !== 'string' || each.length > MAX_TEXT || !RESULT_PATH.test(each))
    throw badField(`${at}.each`)
  if (skipIf !== undefined && (typeof skipIf !== 'string' || !/^[a-zA-Z_]\w{0,63}$/.test(skipIf)))
    throw badField(`${at}.skipIf`)
  const firstOf = list(
    value.firstOf,
    PLATFORM_LIMITS.resultRules,
    `${at}.firstOf`,
    (entry, field) => {
      const raw = object(entry, new Set(['field', 'as']), field)
      if (
        typeof raw.field !== 'string' ||
        !RESULT_PATH.test(raw.field) ||
        raw.field.length > MAX_TEXT
      )
        throw badField(`${field}.field`)
      return {
        field: raw.field,
        as: member(raw.as, PLATFORM_VALUES['yuyu.profiles.result.as'], `${field}.as`),
      }
    },
  )
  if (!firstOf.length) throw badField(`${at}.firstOf`)
  return { kind, each, ...(skipIf !== undefined ? { skipIf } : {}), firstOf }
}

// These descriptors are compared on updates. They are never evaluated by the manifest reader.
function checkParameters(value: unknown, at: string, depth = 0): void {
  if (depth > PLATFORM_LIMITS.parameterDepth) throw badField(at)
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (
        !key ||
        key.length > 100 ||
        UNPRINTABLE_LINE.test(key) ||
        ['__proto__', 'prototype', 'constructor'].includes(key)
      )
        throw badField(at)
      checkParameters(item, at, depth + 1)
    }
  } else if (Array.isArray(value)) {
    for (const item of value) checkParameters(item, at, depth + 1)
  } else if (typeof value === 'number' && !Number.isFinite(value)) {
    throw badField(at)
  }
}

function pollDescriptor(value: unknown, at: string): NonNullable<PlatformOperation['poll']> {
  const raw = object(
    value,
    new Set(['method', 'path', 'idField', 'statusField', 'doneValues', 'failedValues']),
    at,
  )
  if (raw.method !== 'GET') throw badField(`${at}.method`)
  if (
    typeof raw.path !== 'string' ||
    raw.path.length > MAX_TEXT ||
    raw.path.split('/')[0]!.includes(':') ||
    !raw.path
      .split('/')
      .every((part) =>
        /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*|\{jobId\})(?::[a-zA-Z0-9_-]+)?$/.test(part),
      ) ||
    !raw.path.includes('{jobId}')
  )
    throw badField(`${at}.path`)
  if (
    typeof raw.idField !== 'string' ||
    raw.idField.length > MAX_TEXT ||
    !RESULT_PATH.test(raw.idField)
  )
    throw badField(`${at}.idField`)
  if (
    raw.statusField !== undefined &&
    (typeof raw.statusField !== 'string' ||
      raw.statusField.length > MAX_TEXT ||
      !RESULT_PATH.test(raw.statusField))
  )
    throw badField(`${at}.statusField`)
  const shortList = (val: unknown, field: string) =>
    list(val, 8, field, (entry, itemAt) => {
      if (typeof entry !== 'string' || !entry || entry.length > 64 || UNPRINTABLE_LINE.test(entry))
        throw badField(itemAt)
      return entry
    })
  const doneValues =
    raw.doneValues === undefined ? undefined : shortList(raw.doneValues, `${at}.doneValues`)
  const failedValues =
    raw.failedValues === undefined ? undefined : shortList(raw.failedValues, `${at}.failedValues`)
  return {
    method: 'GET',
    path: raw.path,
    idField: raw.idField,
    ...(raw.statusField !== undefined ? { statusField: raw.statusField } : {}),
    ...(doneValues !== undefined ? { doneValues } : {}),
    ...(failedValues !== undefined ? { failedValues } : {}),
  }
}

function operation(value: unknown, at: string): PlatformOperation {
  const raw = object(value, PLATFORM_FIELDS['yuyu.profiles.operations'], at)
  const { path, parameters } = raw
  const method = member(
    raw.method,
    PLATFORM_VALUES['yuyu.profiles.operations.method'],
    `${at}.method`,
  )
  const body = member(raw.body, PLATFORM_VALUES['yuyu.profiles.operations.body'], `${at}.body`)
  if (
    typeof path !== 'string' ||
    path.length > MAX_TEXT ||
    path.split('/')[0]!.includes(':') ||
    !path
      .split('/')
      .every((part) =>
        /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*|\{model\})(?::[a-zA-Z0-9_-]+)?$/.test(part),
      )
  )
    throw badField(`${at}.path`)
  if (
    body === 'json'
      ? !isRecord(parameters)
      : !Array.isArray(parameters) || !parameters.every(isRecord)
  )
    throw badField(`${at}.parameters`)
  checkParameters(parameters, `${at}.parameters`)
  const poll = raw.poll === undefined ? undefined : pollDescriptor(raw.poll, `${at}.poll`)
  const descriptor = {
    id: id(raw.id, at),
    method,
    path,
    body,
    parameters: parameters as PlatformOperation['parameters'],
    result: result(raw.result, `${at}.result`),
    ...(poll !== undefined ? { poll } : {}),
  }
  if (Buffer.byteLength(JSON.stringify(descriptor)) > PLATFORM_LIMITS.descriptorBytes)
    throw badField(at)
  return descriptor
}

function profile(value: unknown, at: string): PlatformProfile {
  const raw = object(value, PLATFORM_FIELDS['yuyu.profiles'], at)
  const kind = member(raw.kind, PLATFORM_VALUES['yuyu.profiles.kind'], `${at}.kind`)
  const auth = member(raw.auth, PLATFORM_VALUES['yuyu.profiles.auth'], `${at}.auth`)
  const downloadDomains = names(
    raw.downloadDomains,
    `${at}.downloadDomains`,
    (name) =>
      name === name.toLowerCase() && classifyHost(name).kind === 'hostname' && !name.endsWith('.'),
  )
  const operations = list(raw.operations, PLATFORM_LIMITS.operations, `${at}.operations`, operation)
  if (!operations.length) throw badField(`${at}.operations`)
  unique(
    operations.map((op) => op.id),
    `${at}.operations`,
  )
  const base = { id: id(raw.id, at), kind, auth, downloadDomains, operations }
  if (raw.secret !== undefined) {
    const inline = secret(raw.secret, `${at}.secret`)
    if (raw.secretKey !== undefined || inline.access !== 'inject') throw badField(`${at}.secret`)
    return { ...base, secret: inline }
  }
  if (typeof raw.secretKey !== 'string' || !PLUGIN_SETTING_KEY.test(raw.secretKey))
    throw badField(`${at}.secretKey`)
  return { ...base, secretKey: raw.secretKey }
}

function tool(value: unknown, at: string): PlatformTool {
  const raw = object(value, PLATFORM_FIELDS['yuyu.tools'], at)
  const { name, description, page, intent } = raw
  if (typeof name !== 'string' || !PLUGIN_TOOL_NAME.test(name)) throw badField(`${at}.name`)
  if (
    typeof description !== 'string' ||
    !description.trim() ||
    description.length > PLUGIN_TOOL_LIMITS.description ||
    UNPRINTABLE_TEXT.test(description)
  )
    throw badField(`${at}.description`)
  if (
    intent !== undefined &&
    (typeof intent !== 'string' || !/^[a-z][a-z0-9.-]{0,63}$/.test(intent))
  )
    throw badField(`${at}.intent`)
  if (page !== undefined && typeof page !== 'string') throw badField(`${at}.page`)
  if (!isRecord(raw.input) || Object.keys(raw.input).length > PLATFORM_TOOL_LIMITS.arguments)
    throw badField(`${at}.input`)
  const input: PlatformTool['input'] = {}
  for (const [key, argument] of Object.entries(raw.input)) {
    const field = `${at}.input.${key.slice(0, 64)}`
    if (!PLUGIN_SETTING_KEY.test(key) || !isRecord(argument)) throw badField(field)
    if (argument.type === 'media[]') {
      object(argument, new Set(['type', 'maxItems']), field)
      const n = argument.maxItems
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > PLATFORM_LIMITS.mediaItems)
        throw badField(field)
      input[key] = { type: argument.type, maxItems: n }
    } else if (argument.type === 'jobRef') {
      object(argument, new Set(['type']), field)
      input[key] = { type: argument.type }
    } else {
      input[key] = toolArgument(argument, field)
    }
  }
  return {
    name,
    description,
    input,
    ...(intent !== undefined && { intent }),
    ...(page !== undefined && { page }),
  }
}

export const PERMISSION_CAPABILITY: Readonly<Record<string, string>> = {
  'yuyu.pages': 'yuyu.pages@1',
  'yuyu.files.pick': 'yuyu.files@1',
  'yuyu.library': 'yuyu.media@1',
  'yuyu.profiles.use': 'yuyu.profiles@1',
  'yuyu.jobs.submit': 'yuyu.jobs@1',
  'yuyu.media.export': 'yuyu.media@1',
  'yuyu.sessions.attach': 'yuyu.attachments@1',
}

export function parsePlatform(raw: Record<string, unknown>): PluginPlatform {
  const { platform, app } = raw
  if (typeof platform !== 'number' || !Number.isSafeInteger(platform) || platform < 2)
    throw badField(`${WHERE}.platform`)
  if (typeof app !== 'string' || !app.trim() || app.length > MAX_TEXT || validRange(app) === null)
    throw badField(`${WHERE}.app`)
  if (raw.requires === undefined) throw badField(`${WHERE}.requires`)
  const requires = names(raw.requires, `${WHERE}.requires`, (name) => CAPABILITY.test(name))
  const optional = names(raw.optional, `${WHERE}.optional`, (name) => CAPABILITY.test(name))
  unique([...requires, ...optional], `${WHERE}.optional`)
  const permissions = names(raw.permissions, `${WHERE}.permissions`, (name) => {
    if (!PLATFORM_PERMISSIONS.includes(name))
      throw refusal(t('plugins.permission', { permission: name }), 'permission_unsupported')
    return requires.includes(PERMISSION_CAPABILITY[name]!)
  })
  const optionalPermissions = names(
    raw.optionalPermissions,
    `${WHERE}.optionalPermissions`,
    (name) => isPluginPermission(name) || PERMISSION_SHAPE.test(name),
  )
  unique([...permissions, ...optionalPermissions], `${WHERE}.optionalPermissions`)
  const pages = list(raw.pages, PLATFORM_LIMITS.pages, `${WHERE}.pages`, (entry, at) => {
    const row = object(entry, PLATFORM_FIELDS['yuyu.pages'], at)
    return { id: id(row.id, at), title: entryTitle(row.title, at), ...icon(row.icon, at) }
  })
  const ids = pages.map((row) => row.id)
  unique(ids, `${WHERE}.pages`)
  const sidebar = list(raw.sidebar, PLATFORM_LIMITS.sidebar, `${WHERE}.sidebar`, (entry, at) => {
    const row = object(entry, PLATFORM_FIELDS['yuyu.sidebar'], at)
    if (typeof row.page !== 'string' || !ids.includes(row.page)) throw badField(`${at}.page`)
    return {
      id: id(row.id, at),
      page: row.page,
      ...(row.title !== undefined && { title: entryTitle(row.title, at) }),
      ...icon(row.icon, at),
    }
  })
  const settings = list(raw.settings, MAX_LIST, `${WHERE}.settings`, secret)
  unique(
    settings.map((item) => item.key),
    `${WHERE}.settings`,
  )
  const profiles = list(raw.profiles, PLATFORM_LIMITS.profiles, `${WHERE}.profiles`, profile)
  unique(
    profiles.map((item) => item.id),
    `${WHERE}.profiles`,
  )
  const available = new Set(
    settings.filter((item) => item.access === 'inject').map((item) => item.key),
  )
  for (const item of profiles) {
    if (item.secretKey && !available.delete(item.secretKey))
      throw badField(`${WHERE}.profiles.secretKey`)
  }
  const tools = list(raw.tools, PLATFORM_TOOL_LIMITS.tools, `${WHERE}.tools`, tool)
  unique(
    tools.map((item) => item.name),
    `${WHERE}.tools`,
  )
  if (tools.some((item) => item.page !== undefined && !ids.includes(item.page)))
    throw badField(`${WHERE}.tools.page`)
  for (const [kind, items] of Object.entries({ pages, profiles, tools })) {
    if (items.length && ![...requires, ...optional].includes(`yuyu.${kind}@1`))
      throw badField(`${WHERE}.${kind}`)
  }
  return {
    app,
    platform,
    requires,
    optional,
    permissions,
    optionalPermissions,
    pages,
    sidebar,
    profiles,
    settings,
    tools,
  }
}

/** Legacy registration must never turn an optional permission or an injected key into a v1 grant. */
export function checkPlatformEntry(entry: PluginPlatform, kettu: YuyuEntry | null) {
  if (kettu?.native) throw badField('sh.kettu.native')
  if ((entry.pages.length || entry.profiles.length || entry.tools.length) && !kettu?.script)
    throw badField('sh.kettu.script')
  const permissions = kettu?.permissions ?? []
  unique([...permissions, ...entry.optionalPermissions], `${WHERE}.optionalPermissions`)
  const oldKeys = new Set(kettu?.settings.map((item) => item.key))
  if (
    entry.settings.some((item) => oldKeys.has(item.key)) ||
    entry.profiles.some((item) => item.secret && oldKeys.has(item.secret.key))
  )
    throw badField(`${WHERE}.settings`)
  if (entry.tools.length && !permissions.includes('tools')) throw badField('sh.kettu.permissions')
  const tools = [...(kettu?.tools ?? []), ...entry.tools]
  if (tools.length > PLATFORM_TOOL_LIMITS.tools) throw badField(`${WHERE}.tools`)
  unique(
    tools.map((item) => item.name),
    `${WHERE}.tools`,
  )
}

/** Stored records have already been normalized. Missing fields must not regain defaults. */
export function parseStoredPlatform(value: unknown): PluginPlatform {
  if (!isRecord(value)) throw badField(WHERE)
  const platform = parsePlatform(value)
  if (!isDeepStrictEqual(value, platform)) throw badField(WHERE)
  return platform
}

/** Whether this host is past every app version the package accepts, so updating cannot help. */
export function hostTooNew(platform: PluginPlatform, appVersion: string): boolean {
  const version = appRelease(appVersion)
  return (
    version !== null &&
    validVersion(version) !== null &&
    gtr(version, platform.app, { includePrerelease: true })
  )
}

export function getPlatformIssues(
  platform: PluginPlatform,
  appVersion: string,
  profiles = false,
): string[] {
  const issues: string[] = []
  const version = appRelease(appVersion)
  if (
    version !== null &&
    validVersion(version) !== null &&
    !satisfies(version, platform.app, { includePrerelease: true })
  ) {
    issues.push(t('plugins.appVersion', { range: platform.app, version }))
  }
  if (!PLUGIN_PLATFORMS.some((n) => n === platform.platform))
    issues.push(`Requires Yuyu platform ${platform.platform}.`)
  const supported = pluginCapabilities(profiles)
  for (const name of platform.requires) {
    if (!supported.includes(name)) issues.push(`Requires ${name}.`)
  }
  for (const name of platform.permissions) {
    if (PLANNED_PERMISSIONS.includes(name)) issues.push(`Requires ${name}.`)
  }
  return issues
}
