// Yuyu Code's name where upstream's text says Kettu: in the catalogs every process loads, and in
// what agents read. Only Kettu as a word of its own is replaced. Links (kettu://), environment
// variables (KETTU_*), names joined to it (KettuAI), paths and header names (X-Kettu-Key,
// Kettu-Host-Key) keep theirs, since the code still uses them. Kettu's site, contact address and
// repository in that text become ours; its services' other hosts stay, as the code names them
// too. Our own catalog namespace is left as written, since it names Kettu as the upstream. Text
// Yuyu Code says otherwise, beyond the name, is in strings.ts.

import type { Resource, ResourceLanguage } from 'i18next'
import { BUILTIN_SKILL_GROUP, builtinSkillName } from '../yuyu-builtin'
import {
  ACCOUNT_URL,
  BRANCH_PREFIX,
  CLI_NAME,
  CONNECTORS_URL,
  CONTACT_EMAIL,
  DAEMON_SYSTEMD_UNIT,
  DAEMON_XDG_FOLDER,
  GITHUB_REPOSITORY,
  HOME_FOLDER,
  RELAY_COMMAND,
  PRODUCT_NAME,
  PRODUCT_NAME_ZH,
} from './brand'
import { withMacPermissions } from './mac-permissions'
import { RELAY_NOT_ALLOWED, YUYU_STRINGS } from './strings'

export { PRODUCT_NAME, PRODUCT_NAME_ZH, productName } from './brand'

// The Chinese name set into Chinese text by a value, as in the Chinese for "Quit {{name}}": the
// catalogs set a space before a name, which goes before one that starts with Han, as AFTER_HAN
// does for the Kettu they say themselves.
const SPACED_NAME_ZH =
  /([\p{Script=Han}\u3000-\u303f\uff00-\uffef])[ \u00a0]+(?=\u9c7c\u9c7c Code)/gu

/** The text with no space between Han or full-width punctuation and the Chinese name. */
export function closeUpProductName(text: string): string {
  return text.includes(PRODUCT_NAME_ZH) ? text.replace(SPACED_NAME_ZH, '$1') : text
}

/** The catalog namespace of Yuyu Code's own text, which keeps the word Kettu where it says it. */
export const OWN_NAMESPACE = 'yuyu'

// Not after a letter, digit, path, handle, member or hyphenated name; not before a letter, digit,
// path, or a capitalized part of a header name.
const WORD = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z])/g
// Chinese text sets a space between a Han character or full-width punctuation and Latin text;
// 鱼鱼 starts with Han, so the space before Kettu goes.
const AFTER_HAN = /([\p{Script=Han}\u3000-\u303f\uff00-\uffef])[ \u00a0]+Kettu(?![\w/\\]|-[A-Z])/gu

// Kettu's addresses and ours: the contact address, the relay's docs (in our repository's
// services/relay), the repository, the connectors and the site, which has the same pages or
// lists those it still needs. Not after a letter, digit, dot, hyphen or @, so the hosts of
// Kettu's other services, such as its relays, stay.
const ADDRESSES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bhello@kettu\.sh\b/g, CONTACT_EMAIL],
  [
    /\bgithub\.com\/KettuAI\/relay\/blob\/main\/docs\//g,
    `github.com/${GITHUB_REPOSITORY}/blob/main/services/relay/docs/`,
  ],
  [/\bKettuAI\/Kettu\b/g, GITHUB_REPOSITORY],
  [/(?<![\w.@-])connectors\.kettu\.sh\b/g, new URL(CONNECTORS_URL).host],
  [/(?<![\w.@-])(?:www\.)?kettu\.sh\b/g, new URL(ACCOUNT_URL).host],
]

// The relay the account service runs, which we call the official relay. "A Kettu relay" is one of
// its kind instead, as in "That address does not answer as a Kettu relay".
const OFFICIAL_RELAY = /(?<![\w/\\@#.-])(?<!\ba )Kettu ([Rr])elay\b/g
const OFFICIAL_RELAY_ZH =
  /(?<=[\p{Script=Han}\u3000-\u303f\uff00-\uffef])[ \u00a0]+Kettu \u4e2d\u7ee7|Kettu \u4e2d\u7ee7/gu

/** The text with the official relay where it says Kettu's. */
function officialRelay(text: string, locale: string): string {
  if (locale.startsWith('zh')) return text.replace(OFFICIAL_RELAY_ZH, '官方中继')
  return text.replace(OFFICIAL_RELAY, (_, r: string, at: number) => {
    const starts = at === 0 || /[.:?!›·] *$/.test(text.slice(0, at))
    return `${starts || r === 'R' ? 'Official' : 'official'} ${r}elay`
  })
}

/** The text with Yuyu Code's name for Kettu's, in the locale's own writing of it. */
export function brandText(text: string, locale = 'en'): string {
  // Only standalone skill references in prose, never protocol names or data attributes.
  if (text.includes('kettu-')) {
    text = text.replace(/(?<![\w./\\@#-])kettu-(?:\*|[a-z0-9-]+)(?![\w/\\-]|:\/\/)/g, (id) =>
      id === 'kettu-*' || Object.hasOwn(BUILTIN_SKILL_GROUP, id) ? builtinSkillName(id) : id,
    )
  }
  const named = text.includes('Kettu ') ? officialRelay(text, locale) : text
  const addressed = /kettu\.sh|KettuAI\//.test(named)
    ? ADDRESSES.reduce((result, [pattern, ours]) => result.replace(pattern, ours), named)
    : named
  if (!addressed.includes('Kettu')) return addressed
  if (locale.startsWith('zh')) {
    return addressed.replace(AFTER_HAN, `$1${PRODUCT_NAME_ZH}`).replace(WORD, PRODUCT_NAME_ZH)
  }
  return addressed.replace(WORD, PRODUCT_NAME)
}

// The daemon's command, also the name of the app's own MCP server, as a word of its own: not after
// a letter, digit, path, handle, member, variable or hyphenated name, and not before a letter,
// digit, path, handle, hyphen, or a dot or colon joined to more, as in a file name or a link.
// Where the install script puts it, and the service on Linux, are said in full.
const COMMAND = /(?<![\w./\\@#:$-])kettu(?![\w/\\@-]|[.:]\S)/g
const INSTALLED = /\.local\/(bin|share)\/kettu\b|\bkettu\.service\b/g
// The app's folder in the home folder, said as `~/.kettu/agents` or "under .kettu/agents", and the
// default branch, as in `kettu/{slug}`; not other folders or branches that end in the name.
const HOME = /(?<=~\/|^|[\s"'`(])\.kettu(?=\/)/g
const BRANCH = /(?<![\w./\\@#:$-])kettu\/(?=\{)/g
// The relay's program, as in `kettu-relay link`; not a path or a longer name, nor the protocol's
// labels that start with it, as in `kettu-relay/1`.
const RELAY = /(?<![\w./\\@#:$-])kettu-relay(?![\w/\\@-])/g

/**
 * The text with Yuyu Code's command for Kettu's (`yuyu pair` for `kettu pair`), the folders the
 * install script uses, the service's name, the app's folder in the home folder, the default
 * branch and the relay's program. Only for text people read: in what agents read, `kettu` may be
 * a value a tool takes.
 */
export function brandCommand(text: string): string {
  if (!text.includes('kettu')) return text
  return text
    .replace(INSTALLED, (_, folder?: string) =>
      folder === undefined
        ? DAEMON_SYSTEMD_UNIT
        : `.local/${folder}/${folder === 'bin' ? CLI_NAME : DAEMON_XDG_FOLDER}`,
    )
    .replace(HOME, HOME_FOLDER)
    .replace(BRANCH, `${BRANCH_PREFIX}/`)
    .replace(RELAY, RELAY_COMMAND)
    .replace(COMMAND, CLI_NAME)
}

function brandValue(value: unknown, locale: string): unknown {
  if (typeof value === 'string') return brandCommand(brandText(value, locale))
  if (Array.isArray(value)) return value.map((item) => brandValue(item, locale))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, brandValue(item, locale)]),
    )
  }
  return value
}

function brandFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(brandFields)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        (key === 'title' || key === 'description') && typeof item === 'string'
          ? brandText(item)
          : brandFields(item),
      ]),
    )
  }
  return value
}

/**
 * Tool definitions with Yuyu Code's name in every title and description, at any depth, so the
 * schemas' own descriptions read right too; names, enums and defaults stay as they are.
 */
export function brandDescriptions<T>(definitions: T): T {
  return brandFields(definitions) as T
}

// Each definition's branded copy, made once: most tools are constants, so the lists the host
// builds on every call reuse the copies, and a tool built for one call is branded with it.
const brandedTools = new WeakMap<object, object>()

/**
 * Tool definitions as `brandDescriptions` gives them, for the host's own tools wherever an agent
 * reads them: through the gateway, find_tools and the guide's topics as well as `tools/list`. The
 * copies are shared, so whoever gets one must not change it.
 */
export function brandTools<T extends object>(tools: readonly T[]): T[] {
  return tools.map((tool) => {
    let branded = brandedTools.get(tool) as T | undefined
    if (branded === undefined) {
      branded = brandDescriptions(tool)
      brandedTools.set(tool, branded)
      // A copy given back, as when a list already branded is branded again, stays as it is
      brandedTools.set(branded, branded)
    }
    return branded
  })
}

/**
 * The text without Yuyu Code's name, for a search: dozens of the host's tools say it where they
 * said Kettu, and a search for "code" would find them all.
 */
export function withoutProductName(text: string): string {
  return text.replaceAll(PRODUCT_NAME, '')
}

/** The text agents read about an artifact type, with Yuyu Code's name, as in "Kettu shows it". */
export function brandTypeText<
  T extends {
    title: string
    summary: string
    guidance: string
    references: Readonly<Record<string, { title: string; text: string }>>
  },
>(type: T): T {
  return {
    ...type,
    title: brandText(type.title),
    summary: brandText(type.summary),
    guidance: brandText(type.guidance),
    references: Object.fromEntries(
      Object.entries(type.references).map(([key, page]) => [
        key,
        { ...page, title: brandText(page.title), text: brandText(page.text) },
      ]),
    ),
  }
}

/** One catalog with Yuyu Code's name in every string, for one loaded after i18next starts. */
export function brandCatalog<T extends object>(catalog: T, locale: string): T {
  return brandValue(catalog, locale) as T
}

/** `value` with `text` at the key path `keys`, copying only the objects on the way. */
function withText(value: unknown, keys: readonly string[], text: string): unknown {
  const [key, ...rest] = keys
  const object = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return { ...object, [key]: rest.length ? withText(object[key], rest, text) : text }
}

/** A catalog with Yuyu Code's own text for `namespace` in `locale` set over upstream's. */
function withOwnText(
  catalog: unknown,
  locale: string,
  namespace: string,
  macVersion?: string,
): unknown {
  const strings = Object.entries(YUYU_STRINGS[locale]?.[namespace] ?? {})
  if (locale === 'en' || locale === 'zh-CN') {
    if (namespace === 'hosts') strings.push(['remote.relayNotAllowed', RELAY_NOT_ALLOWED[locale]])
    if (namespace === 'web') {
      strings.push(['hosted.problem.relay_not_allowed', RELAY_NOT_ALLOWED[locale]])
    }
  }
  return strings.reduce(
    (result, [path, text]) =>
      withText(result, path.split('.'), withMacPermissions(text, locale, macVersion)),
    catalog,
  )
}

/**
 * The catalogs with Yuyu Code's name in every string but those of our own namespace, and with the
 * text Yuyu Code says otherwise in place of upstream's. `macVersion` is this Mac's, whose own names
 * for its permissions the text then gives.
 */
export function brandResources(resources: Resource, macVersion?: string): Resource {
  return Object.fromEntries(
    Object.entries(resources).map(([locale, namespaces]) => [
      locale,
      Object.fromEntries(
        Object.entries(namespaces).map(([namespace, catalog]) => [
          namespace,
          namespace === OWN_NAMESPACE
            ? catalog
            : withOwnText(brandValue(catalog, locale), locale, namespace, macVersion),
        ]),
      ) as ResourceLanguage,
    ]),
  )
}
