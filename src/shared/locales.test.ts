import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import i18next, { type Resource } from 'i18next'
import { describe, expect, it } from 'vitest'
import { addLocaleFormats, i18nOptions } from './locale'
import { brandResources } from './yuyu/brand-text'

const LOCALES_DIR = fileURLToPath(new URL('./locales', import.meta.url))

// Only suffixes used by en (one, other) and zh-CN (other), plus the i18next zero form, are plural
// suffixes; snake_case keys such as `page.importFailed.too_many` or a solitary `step_one` stay
// plain keys.
type PluralSuffix = 'zero' | 'one' | 'other'
type VariantKey = PluralSuffix | ''
type LeafValue = string | readonly string[]
type VariantMap = Map<VariantKey, LeafValue>

const PLURAL_SUFFIX_RE = /_(zero|one|other)$/
const PLACEHOLDER_RE = /\{\{\s*-?\s*([^},\s]+)(?:[^}]*)\}\}/g
const SELF_CLOSING_TAG_RE = /<([A-Za-z0-9_-]+)\s*\/>/g
const OPEN_TAG_RE = /<([A-Za-z0-9_-]+)>/g
const CLOSE_TAG_RE = /<\/([A-Za-z0-9_-]+)>/g
// Trans reads its text as HTML, where these never hold anything: the component named so stays empty
// and its words land after it, so a link would be plain text that opens nothing.
const VOID_TAGS: ReadonlySet<string> = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
)
const HAN_RE = /\p{Script=Han}/u

interface PlaceholderException {
  readonly en: readonly string[]
  readonly zhCN: readonly string[]
  readonly reason: string
}

interface FlattenedCatalog {
  readonly entries: Map<string, LeafValue>
  readonly issues: string[]
}

interface NamespacePair {
  readonly ns: string
  readonly enFlat: FlattenedCatalog
  readonly zhFlat: FlattenedCatalog
  readonly enGroups: Map<string, VariantMap>
  readonly zhGroups: Map<string, VariantMap>
}

// Audited cases where en and zh-CN intentionally format different subsets of the variables supplied
// by the caller (for example, "+{{rest}} more" in English vs total count in Chinese).
const PLACEHOLDER_MISMATCH_ALLOWLIST: Readonly<Record<string, PlaceholderException>> = {
  'bots:state.offlineBody': {
    en: ['name'],
    zhCN: ['host', 'name'],
    reason: 'Caller passes { host, name }; zh-CN repeats the host name in the second sentence.',
  },
  'control:dock.groupPreviewMore': {
    en: ['more', 'names'],
    zhCN: ['names'],
    reason: 'zh-CN uses an ellipsis-like suffix without the trailing numeric count.',
  },
  'island:notice.agentMany': {
    en: ['name', 'others'],
    zhCN: ['count', 'name'],
    reason: 'Caller passes { name, count, others }; en uses remaining count, zh-CN uses total.',
  },
  'settings:agents.antigravity.versionTooOld': {
    en: ['minVersion', 'version'],
    zhCN: ['minVersion'],
    reason: 'zh-CN states the minimum required version without repeating the installed version.',
  },
  'updates:releaseNotes.eyebrow.pendingFrom': {
    en: [],
    zhCN: ['from'],
    reason: 'Caller passes { from }; zh-CN shows the version being upgraded from.',
  },
  'updates:releaseNotes.eyebrow.pendingFromRange': {
    en: ['count'],
    zhCN: ['count', 'from'],
    reason: 'Caller passes { from, count }; zh-CN shows the version being upgraded from.',
  },
  'updates:fleet.cardAttentionSummaryMore': {
    en: ['hosts', 'rest'],
    zhCN: ['count', 'hosts'],
    reason: 'Caller passes { hosts, count, rest }; en uses rest, zh-CN uses total count.',
  },
  'usage:breakdown.costsMore': {
    en: ['cost', 'more'],
    zhCN: ['cost', 'count'],
    reason: 'Caller passes { cost, count, more }; en uses remaining count, zh-CN uses total.',
  },
  'settings:migration.wizard.reviewSubtitle': {
    en: [],
    zhCN: ['tool'],
    reason: 'Caller passes { tool }; zh-CN names the app whose folders stay untouched.',
  },
}

function listNamespaces(locale: string): string[] {
  return readdirSync(join(LOCALES_DIR, locale))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort()
}

function readCatalog(locale: string, namespace: string): Record<string, unknown> {
  const file = join(LOCALES_DIR, locale, `${namespace}.json`)
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
}

function flattenCatalog(
  locale: string,
  ns: string,
  value: Record<string, unknown>,
  prefix = '',
  out: FlattenedCatalog = { entries: new Map<string, LeafValue>(), issues: [] },
): FlattenedCatalog {
  const pairs = Object.entries(value)
  if (pairs.length === 0) {
    out.issues.push(`${locale}:${ns}:${prefix || '<root>'} (empty object)`)
    return out
  }

  for (const [key, child] of pairs) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof child === 'string') {
      out.entries.set(path, child)
    } else if (Array.isArray(child)) {
      if (child.length === 0) {
        out.issues.push(`${locale}:${ns}:${path} (empty array)`)
      } else if (child.every((item) => typeof item === 'string')) {
        out.entries.set(path, child as string[])
      } else {
        out.issues.push(`${locale}:${ns}:${path} (non-string array element)`)
      }
    } else if (child !== null && typeof child === 'object') {
      flattenCatalog(locale, ns, child as Record<string, unknown>, path, out)
    } else {
      out.issues.push(`${locale}:${ns}:${path} (unexpected ${typeof child})`)
    }
  }
  return out
}

function collectPluralBases(
  enEntries: Map<string, LeafValue>,
  zhEntries: Map<string, LeafValue>,
): Set<string> {
  const allKeys = new Set<string>([...enEntries.keys(), ...zhEntries.keys()])
  const suffixesByBase = new Map<string, Set<VariantKey>>()

  for (const key of allKeys) {
    const match = PLURAL_SUFFIX_RE.exec(key)
    if (!match) continue
    const base = key.slice(0, -match[0].length)
    const suffix = match[1] as PluralSuffix
    let suffixes = suffixesByBase.get(base)
    if (!suffixes) {
      suffixes = new Set<VariantKey>()
      suffixesByBase.set(base, suffixes)
    }
    suffixes.add(suffix)
    if (allKeys.has(base)) suffixes.add('')
  }

  const pluralBases = new Set<string>()
  for (const [base, suffixes] of suffixesByBase) {
    // Only treat a base as plural when `_other` exists anywhere in the group, or when multiple
    // forms coexist under the same base (such as `[plain, _one]` in artifacts). A solitary
    // snake_case key ending in `_one` or `_zero` stays a plain key.
    if (suffixes.has('other') || suffixes.size > 1) {
      pluralBases.add(base)
    }
  }
  return pluralBases
}

function groupEntries(
  entries: Map<string, LeafValue>,
  pluralBases: Set<string>,
): Map<string, VariantMap> {
  const groups = new Map<string, VariantMap>()
  for (const [key, value] of entries) {
    const match = PLURAL_SUFFIX_RE.exec(key)
    const candidateBase = match ? key.slice(0, -match[0].length) : key
    const isPluralVariant = match !== null && pluralBases.has(candidateBase)
    const base = isPluralVariant ? candidateBase : key
    const suffix: VariantKey = isPluralVariant ? (match[1] as PluralSuffix) : ''

    let variants = groups.get(base)
    if (!variants) {
      variants = new Map<VariantKey, LeafValue>()
      groups.set(base, variants)
    }
    variants.set(suffix, value)
  }
  return groups
}

function loadNamespacePairs(namespaces: readonly string[]): NamespacePair[] {
  return namespaces.map((ns) => {
    const enFlat = flattenCatalog('en', ns, readCatalog('en', ns))
    const zhFlat = flattenCatalog('zh-CN', ns, readCatalog('zh-CN', ns))
    const pluralBases = collectPluralBases(enFlat.entries, zhFlat.entries)
    return {
      ns,
      enFlat,
      zhFlat,
      enGroups: groupEntries(enFlat.entries, pluralBases),
      zhGroups: groupEntries(zhFlat.entries, pluralBases),
    }
  })
}

function variantPairs(
  enVariants: VariantMap,
  zhVariants: VariantMap,
): readonly [VariantKey, VariantKey][] {
  const seen = new Set<string>()
  const pairs: [VariantKey, VariantKey][] = []

  const add = (enKey: VariantKey, zhKey: VariantKey) => {
    const id = `${enKey}|${zhKey}`
    if (seen.has(id)) return
    seen.add(id)
    pairs.push([enKey, zhKey])
  }

  for (const enKey of enVariants.keys()) {
    const zhKey: VariantKey | null = zhVariants.has(enKey)
      ? enKey
      : zhVariants.has('other')
        ? 'other'
        : zhVariants.has('')
          ? ''
          : null
    if (zhKey !== null) add(enKey, zhKey)
  }

  for (const zhKey of zhVariants.keys()) {
    const enKey: VariantKey | null = enVariants.has(zhKey)
      ? zhKey
      : enVariants.has('other')
        ? 'other'
        : enVariants.has('')
          ? ''
          : null
    if (enKey !== null) add(enKey, zhKey)
  }

  return pairs
}

function extractPlaceholders(value: LeafValue): string[] {
  const names = new Set<string>()
  const texts = typeof value === 'string' ? [value] : value
  for (const text of texts) {
    for (const match of text.matchAll(PLACEHOLDER_RE)) {
      names.add(match[1]!)
    }
  }
  return [...names].sort()
}

function extractTransTags(
  value: LeafValue,
  strictUnpairedOpen: boolean,
): { readonly signature: string; readonly unbalanced: string[] } {
  const counts = new Map<string, number>()
  const unbalanced: string[] = []
  const texts = typeof value === 'string' ? [value] : value

  for (const text of texts) {
    for (const match of text.matchAll(SELF_CLOSING_TAG_RE)) {
      const token = `<${match[1]!}/>`
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }

    const openCounts = new Map<string, number>()
    const closeCounts = new Map<string, number>()
    for (const match of text.matchAll(OPEN_TAG_RE)) {
      const name = match[1]!
      openCounts.set(name, (openCounts.get(name) ?? 0) + 1)
    }
    for (const match of text.matchAll(CLOSE_TAG_RE)) {
      const name = match[1]!
      closeCounts.set(name, (closeCounts.get(name) ?? 0) + 1)
    }

    const tagNames = strictUnpairedOpen
      ? new Set([...openCounts.keys(), ...closeCounts.keys()])
      : new Set(closeCounts.keys())

    for (const name of tagNames) {
      const opens = openCounts.get(name) ?? 0
      const closes = closeCounts.get(name) ?? 0
      if (opens > 0) counts.set(`<${name}>`, (counts.get(`<${name}>`) ?? 0) + opens)
      if (closes > 0) counts.set(`</${name}>`, (counts.get(`</${name}>`) ?? 0) + closes)
      if (opens !== closes) unbalanced.push(`${name} (open=${opens}, close=${closes})`)
    }
  }

  const signature = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([token, count]) => (count === 1 ? token : `${token}x${count}`))
    .join(', ')
  return { signature, unbalanced }
}

function formatVariant(suffix: VariantKey): string {
  return suffix === '' ? 'plain' : `_${suffix}`
}

function formatSuffixes(variants: VariantMap): string {
  return `[${[...variants.keys()].map(formatVariant).sort().join(', ')}]`
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

type Translate = (key: string, options?: Record<string, unknown>) => string

function createTestI18n(locale: 'en' | 'zh-CN', namespaces: readonly string[]): Translate {
  const resources: Resource = {
    en: Object.fromEntries(namespaces.map((ns) => [ns, readCatalog('en', ns)])),
    'zh-CN': Object.fromEntries(namespaces.map((ns) => [ns, readCatalog('zh-CN', ns)])),
  }
  const instance = i18next.createInstance()
  void instance.init(i18nOptions(locale, resources, 'common'))
  addLocaleFormats(instance)
  return instance.t.bind(instance) as unknown as Translate
}

describe('locale catalogs (en vs zh-CN)', () => {
  const namespaces = listNamespaces('en')
  const pairs = loadNamespacePairs(namespaces)

  it.each(['en', 'zh-CN'] as const)(
    'lists both ACP usage log sources in settings (%s)',
    (locale) => {
      const t = createTestI18n(locale, ['usage'])
      for (const key of ['description', 'description_web']) {
        const description = t(`usage:settings.fromComputer.${key}`, { host: 'Remote' })
        expect(description).toContain('Kilo Code')
        expect(description).toContain('DevEco Code')
      }
    },
  )

  it('ships the same namespace files for en and zh-CN', () => {
    expect(namespaces.length).toBeGreaterThan(0)
    expect(listNamespaces('zh-CN')).toEqual(namespaces)
  })

  it('contains no empty objects or invalid leaf values', () => {
    const issues = pairs.flatMap((pair) => [...pair.enFlat.issues, ...pair.zhFlat.issues])
    expect(issues).toEqual([])
  })

  it('matches normalized key sets across every namespace', () => {
    const issues: string[] = []

    for (const { ns, enGroups, zhGroups } of pairs) {
      for (const base of enGroups.keys()) {
        if (!zhGroups.has(base)) issues.push(`${ns}:${base} (missing in zh-CN)`)
      }
      for (const base of zhGroups.keys()) {
        if (!enGroups.has(base)) issues.push(`${ns}:${base} (extra in zh-CN)`)
      }
    }

    expect(issues).toEqual([])
  })

  it('uses matching i18next plural forms in en and zh-CN', () => {
    const issues: string[] = []

    for (const { ns, enGroups, zhGroups } of pairs) {
      for (const [base, enVariants] of enGroups) {
        const zhVariants = zhGroups.get(base)
        if (!zhVariants) continue

        const enIsPlural = [...enVariants.keys()].some((s) => s !== '')
        const zhIsPlural = [...zhVariants.keys()].some((s) => s !== '')

        if (enIsPlural !== zhIsPlural) {
          issues.push(
            `${ns}:${base} (en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
          continue
        }

        if (!enIsPlural) continue

        // Under i18next v4, Intl.PluralRules('en') resolves to one/other and
        // Intl.PluralRules('zh-CN') resolves to other.
        if (enVariants.has('other') && !enVariants.has('one')) {
          issues.push(`${ns}:${base} (en missing _one: ${formatSuffixes(enVariants)})`)
        }
        if (enVariants.has('one') && !enVariants.has('other') && !enVariants.has('')) {
          issues.push(`${ns}:${base} (en missing _other fallback: ${formatSuffixes(enVariants)})`)
        }
        if (enVariants.has('other') && !zhVariants.has('other')) {
          issues.push(
            `${ns}:${base} (zh-CN missing _other: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
        if (zhIsPlural && !zhVariants.has('other') && !zhVariants.has('')) {
          issues.push(
            `${ns}:${base} (zh-CN missing _other or plain fallback: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
        if (enVariants.has('zero') && !zhVariants.has('zero')) {
          issues.push(
            `${ns}:${base} (zh-CN missing _zero: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
        if (zhVariants.has('zero') && !enVariants.has('zero')) {
          issues.push(
            `${ns}:${base} (en missing _zero: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
      }
    }

    expect(issues).toEqual([])
  })

  it('matches leaf value types and string array lengths across en and zh-CN', () => {
    const issues: string[] = []

    for (const { ns, enGroups, zhGroups } of pairs) {
      for (const [base, enVariants] of enGroups) {
        const zhVariants = zhGroups.get(base)
        if (!zhVariants) continue

        for (const [enKey, zhKey] of variantPairs(enVariants, zhVariants)) {
          const enVal = enVariants.get(enKey)!
          const zhVal = zhVariants.get(zhKey)!
          const enIsArr = Array.isArray(enVal)
          const zhIsArr = Array.isArray(zhVal)
          const label = `${ns}:${base} (${formatVariant(enKey)} vs ${formatVariant(zhKey)})`

          if (enIsArr !== zhIsArr) {
            issues.push(
              `${label} (type mismatch: en=${enIsArr ? 'string[]' : 'string'}, zh-CN=${zhIsArr ? 'string[]' : 'string'})`,
            )
          } else if (enIsArr && zhIsArr && enVal.length !== zhVal.length) {
            issues.push(
              `${label} (array length mismatch: en=${enVal.length}, zh-CN=${zhVal.length})`,
            )
          }
        }
      }
    }

    expect(issues).toEqual([])
  })

  it('uses the same interpolation placeholders per variant in en and zh-CN', () => {
    const issues: string[] = []
    const matchedAllowlist = new Set<string>()

    for (const { ns, enGroups, zhGroups } of pairs) {
      for (const [base, enVariants] of enGroups) {
        const zhVariants = zhGroups.get(base)
        if (!zhVariants) continue

        const fullKey = `${ns}:${base}`
        const allowed = PLACEHOLDER_MISMATCH_ALLOWLIST[fullKey]

        for (const [enKey, zhKey] of variantPairs(enVariants, zhVariants)) {
          const rawEn = extractPlaceholders(enVariants.get(enKey)!)
          const zhPh = extractPlaceholders(zhVariants.get(zhKey)!)
          // English singular `_one` often writes "1 ..." or "a ..." instead of `{{count}}`.
          const enWithImplicitCount =
            enKey === 'one' && !rawEn.includes('count') && zhPh.includes('count')
              ? [...rawEn, 'count'].sort()
              : null

          if (sameList(rawEn, zhPh) || (enWithImplicitCount && sameList(enWithImplicitCount, zhPh)))
            continue

          if (allowed) {
            const allowedEn = [...allowed.en].sort()
            const allowedZh = [...allowed.zhCN].sort()
            if (
              sameList(zhPh, allowedZh) &&
              (sameList(rawEn, allowedEn) ||
                (enWithImplicitCount !== null && sameList(enWithImplicitCount, allowedEn)))
            ) {
              matchedAllowlist.add(fullKey)
              continue
            }
          }

          issues.push(
            `${fullKey} (${formatVariant(enKey)} vs ${formatVariant(zhKey)}: en=[${rawEn.join(', ')}], zh-CN=[${zhPh.join(', ')}])`,
          )
        }
      }
    }

    for (const key of Object.keys(PLACEHOLDER_MISMATCH_ALLOWLIST)) {
      if (!matchedAllowlist.has(key)) {
        issues.push(`${key} (stale or unused allowlist entry)`)
      }
    }

    expect(issues).toEqual([])
  })

  it('uses the same Trans inline tags in en and zh-CN', () => {
    const issues: string[] = []

    for (const { ns, enGroups, zhGroups } of pairs) {
      for (const [base, enVariants] of enGroups) {
        const zhVariants = zhGroups.get(base)
        if (!zhVariants) continue

        for (const [enKey, zhKey] of variantPairs(enVariants, zhVariants)) {
          const label = `${ns}:${base} (${formatVariant(enKey)} vs ${formatVariant(zhKey)})`
          const enTags = extractTransTags(enVariants.get(enKey)!, false)
          const zhTags = extractTransTags(zhVariants.get(zhKey)!, true)

          if (enTags.unbalanced.length > 0) {
            issues.push(`${label} (unbalanced en tags: ${enTags.unbalanced.join(', ')})`)
          }
          if (zhTags.unbalanced.length > 0) {
            issues.push(`${label} (unbalanced zh-CN tags: ${zhTags.unbalanced.join(', ')})`)
          }
          if (enTags.signature !== zhTags.signature) {
            issues.push(
              `${label} (tag mismatch: en=[${enTags.signature}], zh-CN=[${zhTags.signature}])`,
            )
          }
        }
      }
    }

    expect(issues).toEqual([])
  })

  it('wraps no words in a tag HTML keeps empty, such as <link>', () => {
    const issues = pairs.flatMap(({ ns, enFlat, zhFlat }) =>
      Object.entries({ en: enFlat, 'zh-CN': zhFlat }).flatMap(([locale, { entries }]) =>
        [...entries].flatMap(([key, value]) =>
          [...String(value).matchAll(CLOSE_TAG_RE)]
            .filter(([, tag]) => VOID_TAGS.has(tag!))
            .map(([tag]) => `${locale}:${ns}:${key} (${tag})`),
        ),
      ),
    )
    expect(issues).toEqual([])
  })

  it('spaces the Bot prompt according to the name in Chinese', () => {
    const t = createTestI18n('zh-CN', ['bots'])
    expect(t('bots:page.placeholder', { name: '发布助手' })).toBe(
      '给发布助手交代一件事，或问它手上的活…',
    )
    expect(t('bots:delivery.hint', { name: '发布助手' })).toBe(
      '想以后都一样？跟发布助手说一句，或者写进 ROLE.md。',
    )
    expect(t('bots:page.placeholder', { name: 'Release Bot' })).toBe(
      '给 Release Bot 交代一件事，或问它手上的活…',
    )
  })

  it('names the same marketplace in Dynamic Island installation text and action labels', () => {
    const t = createTestI18n('zh-CN', ['settings'])
    expect(t('settings:notifications.island.status.notInstalled')).toBe(
      '未安装，可前往市场 › 发现 › 插件安装',
    )
    expect(t('settings:notifications.island.installAria')).toBe('前往市场安装灵动岛')
    expect(t('settings:notifications.island.openAria')).toBe('在市场中管理灵动岛')
  })

  it('uses the Chinese prompt cache term in the notification title', () => {
    const t = createTestI18n('zh-CN', ['settings'])
    expect(t('settings:general.promptCacheDropNotice.name')).toBe('提示词缓存命中下降提醒')
  })

  it('tells a wait for a free Bot slot from one for the daily limit', () => {
    const zh = createTestI18n('zh-CN', ['routines'])
    const en = createTestI18n('en', ['routines'])
    expect(zh('routines:owed.bot_slots.title')).toBe('等待 Bot 名额')
    expect(zh('routines:owed.bot_daily.title')).toBe('等待 Bot 每日额度重置')
    expect(en('routines:owed.bot_slots.title')).toBe('Waiting for its Bot')
    expect(en('routines:owed.bot_daily.title')).toBe('Waiting for the Bot’s daily limit to reset')
  })

  it('joins Chinese names to their surrounding words in accessible labels', () => {
    const t = createTestI18n('zh-CN', ['sidebar', 'overview', 'bots'])
    expect(t('sidebar:row.moreFor', { title: '本机' })).toBe('本机的更多操作')
    expect(t('overview:inbox.reply.ariaLabel', { name: '运行登录页回归测试' })).toBe(
      '回复运行登录页回归测试',
    )
    expect(t('bots:sidebar.newChatIn', { name: '发布助手' })).toBe('在发布助手中新建对话')
    expect(t('bots:sidebar.newChatIn', { name: 'Release Bot' })).toBe('在 Release Bot 中新建对话')
  })

  it('keeps short step hints independent of the selected step name', () => {
    const zh = createTestI18n('zh-CN', ['yuyu'])
    const en = createTestI18n('en', ['yuyu'])
    expect(zh('yuyu:overview.detail.stepNoteShort')).toBe('补充说明…')
    expect(en('yuyu:overview.detail.stepNoteShort')).toBe('Add a note…')
    expect(zh('yuyu:overview.detail.stepRetriggerShort')).toBe('补充重跑要求…')
    expect(en('yuyu:overview.detail.stepRetriggerShort')).toBe('Add instructions…')
  })

  it('distinguishes the workflow computer from the step computer', () => {
    const zh = createTestI18n('zh-CN', ['yuyu'])
    const en = createTestI18n('en', ['yuyu'])
    expect(zh('yuyu:overview.detail.propWorkflowHost')).toBe('工作流所在电脑')
    expect(en('yuyu:overview.detail.propWorkflowHost')).toBe('Workflow computer')
    expect(zh('yuyu:overview.detail.propStepHost')).toBe('步骤所在电脑')
    expect(en('yuyu:overview.detail.propStepHost')).toBe('Step computer')
  })

  it('uses the localized notice count in the overview archive toast', () => {
    const enT = createTestI18n('en', ['overview'])
    const zhT = createTestI18n('zh-CN', ['overview'])
    const archived = (count: number) => enT('overview:overview.toast.archiveDone', { count })
    expect(archived(0)).toBe('Archived 0 notices.')
    expect(archived(1)).toBe('Archived 1 notice.')
    expect(archived(2)).toBe('Archived 2 notices.')
    for (const count of [0, 1, 2]) {
      expect(zhT('overview:overview.toast.archiveDone', { count })).toBe(`已归档 ${count} 条通知。`)
    }
  })

  it('localizes DevEco, workflow pace, Claude auto, and fixed plural keys in zh-CN', () => {
    const testNamespaces = ['common', 'host', 'marketplace', 'session', 'settings', 'sidebar']
    const enT = createTestI18n('en', testNamespaces)
    const zhT = createTestI18n('zh-CN', testNamespaces)
    const issues: string[] = []

    const localizedKeys = [
      'host:detect.devecoInstallNotice',
      'host:detect.hint.deveco',
      'host:deveco.noModel',
      'host:deveco.auth.huawei',
      'host:deveco.auth.huaweiDescription',
      'host:deveco.auth.required',
      'session:workflow.pace',
      'settings:agents.claudeSettings.auto',
    ]

    for (const key of localizedKeys) {
      const enVal = enT(key)
      const zhVal = zhT(key)
      if (zhVal === enVal) issues.push(`${key} (identical to en: ${JSON.stringify(zhVal)})`)
      else if (!HAN_RE.test(zhVal))
        issues.push(`${key} (no Chinese text: ${JSON.stringify(zhVal)})`)
    }

    const autoDescriptionKeys = [
      'settings:agents.claudeSettings.compact.description',
      'settings:agents.claudeSettings.cache.description',
      'settings:agents.autoCompact.description.window',
      'settings:agents.autoCompact.description.trigger',
      'settings:agents.autoCompact.description.percent',
      'settings:agents.autoCompact.description.reserve',
    ]
    for (const key of autoDescriptionKeys) {
      const zhVal = zhT(key, { harness: 'Claude Code' })
      if (/\bAuto\b/.test(zhVal)) issues.push(`${key} (still references English "Auto")`)
    }

    const pluralCases: readonly [string, Record<string, unknown>][] = [
      ['common:time.minAgo', {}],
      ['common:time.hAgo', {}],
      ['marketplace:mcp.discoveryNotice', { names: 'Cursor' }],
      ['marketplace:mcp.addedChecking', {}],
      ['marketplace:mcp.toolCount', {}],
      ['marketplace:mcp.page.heldBanner', { date: 'Dec 21' }],
      ['marketplace:mcp.page.noteBanner', { date: 'Dec 21' }],
      ['marketplace:mcp.page.byAgentBanner', { date: 'Dec 21' }],
      ['marketplace:mcp.heldTag', {}],
      ['marketplace:mcp.changedTag', {}],
      ['marketplace:mcp.changes.accept', {}],
      ['marketplace:redesign.publish.themeCheck.fontsCount', {}],
      ['marketplace:redesign.publish.themeCheck.imagesCount', {}],
      ['marketplace:redesign.publish.themeCheck.contrastWarn', {}],
      ['marketplace:redesign.publish.themeCheck.optionsCount', {}],
      ['marketplace:redesign.smartAdd.foundCount', {}],
      ['marketplace:redesign.smartAdd.summaryTools', {}],
      ['marketplace:redesign.smartAdd.summaryViews', {}],
      ['marketplace:redesign.smartAdd.summaryPerms', {}],
      ['marketplace:redesign.smartAdd.summaryOptions', {}],
      ['marketplace:redesign.smartAdd.summarySteps', {}],
      ['marketplace:redesign.smartAdd.summaryWaits', {}],
      ['marketplace:themes.tweaks.saveDialog.doneFiles', {}],
      ['marketplace:themes.optionsCount', {}],
      ['marketplace:themes.home.legacyNotice', {}],
      ['settings:memory.showMore', {}],
      ['settings:sync.optional.remoteBotBackups.name', {}],
      ['sidebar:project.archivedFinished', {}],
    ]

    for (const [key, extra] of pluralCases) {
      for (const count of [1, 2]) {
        const enOut = enT(key, { ...extra, count })
        const zhOut = zhT(key, { ...extra, count })
        if (enOut.includes('{{')) issues.push(`${key} (en count=${count} unresolved: ${enOut})`)
        if (zhOut.includes('{{')) issues.push(`${key} (zh-CN count=${count} unresolved: ${zhOut})`)
        if (zhOut === enOut) issues.push(`${key} (zh-CN count=${count} fell back to en)`)
        else if (!HAN_RE.test(zhOut)) issues.push(`${key} (zh-CN count=${count} has no Chinese)`)
      }
    }

    expect(issues).toEqual([])
  })

  it('keeps Settings page names in copy aligned with current section titles', () => {
    const REMOTE_CONTROL_ACTION_ALLOWLIST = new Set([
      'marketplace:nativePlugins.remoteDesktop.autoLockDesc',
      'control:label.remoteDesktop.controlling',
      'control:label.remoteDesktop.tuckedControlling',
      'remoteDesktop:hub.local.allow',
      'settings:remote.remoteDesktop.name',
      'mac-permissions:macPanel.remote',
      'settings:remote.remoteDesktop.privacy.description',
    ])
    const NON_APP_SETTINGS_PREFIXES = new Set([
      // macOS System Settings paths, not Yuyu Code settings.
      'settings:remote.readiness.macPower',
      'host:plugins.program.macRefused',
      'marketplace:plugin.program.mac.both',
      'marketplace:plugin.program.mac.refuses',
      // Device iOS/Android OS Settings paths, not Yuyu Code settings.
      'devices:problem.developer-mode-off',
      'devices:problem.runner-untrusted',
      'devices:problem.ui-automation-off',
      'devices:setup.check.developer-mode-off.todo',
      'devices:setup.check.runner-untrusted.todo',
      'devices:setup.check.ui-automation-off.todo',
      // Bot-local settings pages.
      'bots:create.footNote',
      'bots:chats.modeNoteLink',
      'bots:chats.modeNoteGroupLink',
      'bots:chats.levelNoteLink',
      'routines:rows.filter.noBot',
      // Placeholder path templates.
      'shell:history.places.settings',
      'shell:history.places.settingsItem',
      'shell:history.places.botSettings',
      // Existing shorthand/non-section labels outside Settings page renames.
      'marketplace:themes.tweaks.density.motionNote',
      'sidebar:project.archive.sessions_one',
      'sidebar:project.archive.sessions_other',
      'sidebar:project.archive.noSessions',
    ])
    const rawByLocale = {
      en: Object.fromEntries(pairs.map(({ ns }) => [ns, readCatalog('en', ns)])),
      'zh-CN': Object.fromEntries(pairs.map(({ ns }) => [ns, readCatalog('zh-CN', ns)])),
    }
    const brandedByLocale = brandResources(rawByLocale as Parameters<typeof brandResources>[0])
    const issues: string[] = []

    const checkCatalogSet = (
      variant: 'raw' | 'branded',
      catalogsByLocale: Record<'en' | 'zh-CN', Record<string, Record<string, unknown>>>,
    ): void => {
      for (const locale of ['en', 'zh-CN'] as const) {
        const settingsCatalog = catalogsByLocale[locale].settings as {
          sections?: Record<string, string>
        }
        const sections = settingsCatalog.sections ?? {}
        const validSections = Object.values(sections)
        const remoteTitle = sections.remote
        const accountTitle = sections.account
        const oldRemoteRe = locale === 'en' ? /\bRemote control\b/i : /远程控制/
        const cloudInGeneralRe =
          locale === 'en'
            ? /(?:Kettu|Yuyu Code)\s+(?:services|cloud)[\s\S]*(?:in General|Settings\s*[›>]\s*General)|(?:in General|Settings\s*[›>]\s*General)[\s\S]*(?:Kettu|Yuyu Code)\s+(?:services|cloud)/i
            : /(?:云服务|Kettu\s*云)[\s\S]*(?:「通用」|设置\s*[›>]\s*通用)|(?:「通用」|设置\s*[›>]\s*通用)[\s\S]*(?:云服务|Kettu\s*云)/
        const settingsPathRe =
          locale === 'en'
            ? /Settings\s*[›>]\s*([^›>.,;:\n”"')<]+)/g
            : /设置\s*[›>]\s*([^›>。，、；：\n」”"')<]+)/g

        for (const [ns, catalog] of Object.entries(catalogsByLocale[locale])) {
          const { entries } = flattenCatalog(locale, ns, catalog)
          for (const [key, rawValue] of entries) {
            const values = Array.isArray(rawValue) ? rawValue : [rawValue]
            const ref = `${ns}:${key}`
            for (const text of values) {
              if (!REMOTE_CONTROL_ACTION_ALLOWLIST.has(ref) && oldRemoteRe.test(text)) {
                issues.push(
                  `${variant}:${locale}:${ref} references old Remote control name (expected "${remoteTitle}")`,
                )
              }
              if (cloudInGeneralRe.test(text)) {
                issues.push(
                  `${variant}:${locale}:${ref} points cloud services switch to General (expected "${accountTitle}")`,
                )
              }
              if (NON_APP_SETTINGS_PREFIXES.has(ref)) continue
              for (const match of text.matchAll(settingsPathRe)) {
                const seg = match[1]!.trim()
                if (!seg || seg.startsWith('{{')) continue
                const matchesSection = validSections.some((title) =>
                  locale === 'en'
                    ? seg === title || seg.startsWith(`${title} `)
                    : seg === title || seg.startsWith(title),
                )
                if (!matchesSection) {
                  issues.push(
                    `${variant}:${locale}:${ref} points to unknown Settings page "${seg}"`,
                  )
                }
              }
            }
          }
        }
      }
    }

    checkCatalogSet('raw', rawByLocale)
    checkCatalogSet(
      'branded',
      brandedByLocale as unknown as Record<'en' | 'zh-CN', Record<string, Record<string, unknown>>>,
    )
    expect(issues).toEqual([])
  })
})
