import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import i18next, { type Resource } from 'i18next'
import { describe, expect, it } from 'vitest'
import { addLocaleFormats, i18nOptions } from './locale'

const LOCALES_DIR = fileURLToPath(new URL('./locales', import.meta.url))

// Only suffixes used by en (one, other) and zh-CN (other), plus the i18next zero form, are plural
// suffixes; snake_case keys such as `page.importFailed.too_many` stay plain keys.
type PluralSuffix = 'zero' | 'one' | 'other'
type VariantKey = PluralSuffix | ''
type LeafValue = string | readonly string[]

const PLURAL_SUFFIX_RE = /_(zero|one|other)$/
const PLACEHOLDER_RE = /\{\{\s*-?\s*([^},\s]+)(?:[^}]*)\}\}/g
const HAN_RE = /\p{Script=Han}/u

interface PlaceholderException {
  readonly en: readonly string[]
  readonly zhCN: readonly string[]
  readonly reason: string
}

// Audited cases where en and zh-CN intentionally format different subsets of the variables supplied
// by the caller (for example, "+{{rest}} more" in English vs total count in Chinese).
const PLACEHOLDER_MISMATCH_ALLOWLIST: Readonly<Record<string, PlaceholderException>> = {
  'bots:channel.groupLine': {
    en: ['when'],
    zhCN: ['name', 'when'],
    reason: 'Caller passes { name, when }; zh-CN names the bot in the summary line.',
  },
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
  'settings:remote.relay.confirm.kettuBody_web': {
    en: ['count', 'host'],
    zhCN: ['count'],
    reason: 'zh-CN omits the host name in the reconnect instructions.',
  },
  'settings:remote.relay.confirm.ownOnlyBody_web': {
    en: ['count', 'host'],
    zhCN: ['count'],
    reason: 'zh-CN omits the host name in the reconnect instructions.',
  },
  'terminal:closeAll.title': {
    en: ['count'],
    zhCN: [],
    reason: 'zh-CN omits the count in the dialog title; the dialog body states the count.',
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
  value: Record<string, unknown>,
  prefix = '',
  out = new Map<string, LeafValue>(),
): Map<string, LeafValue> {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof child === 'string') {
      out.set(path, child)
    } else if (Array.isArray(child) && child.every((item) => typeof item === 'string')) {
      out.set(path, child as string[])
    } else if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
      flattenCatalog(child as Record<string, unknown>, path, out)
    } else {
      throw new Error(`Unexpected catalog leaf value at ${path}: ${typeof child}`)
    }
  }
  return out
}

function splitPluralKey(key: string): { base: string; suffix: VariantKey } {
  const match = PLURAL_SUFFIX_RE.exec(key)
  if (!match) return { base: key, suffix: '' }
  return {
    base: key.slice(0, -match[0].length),
    suffix: match[1] as PluralSuffix,
  }
}

function groupByPluralBase(
  entries: Map<string, LeafValue>,
): Map<string, Map<VariantKey, LeafValue>> {
  const groups = new Map<string, Map<VariantKey, LeafValue>>()
  for (const [key, value] of entries) {
    const { base, suffix } = splitPluralKey(key)
    let variants = groups.get(base)
    if (!variants) {
      variants = new Map<VariantKey, LeafValue>()
      groups.set(base, variants)
    }
    variants.set(suffix, value)
  }
  return groups
}

function extractPlaceholders(variants: Map<VariantKey, LeafValue>): string[] {
  const names = new Set<string>()
  for (const value of variants.values()) {
    const texts = typeof value === 'string' ? [value] : value
    for (const text of texts) {
      for (const match of text.matchAll(PLACEHOLDER_RE)) {
        names.add(match[1]!)
      }
    }
  }
  return [...names].sort()
}

function formatSuffixes(variants: Map<VariantKey, LeafValue>): string {
  return `[${[...variants.keys()]
    .map((s) => (s === '' ? 'plain' : `_${s}`))
    .sort()
    .join(', ')}]`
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

  it('ships the same namespace files for en and zh-CN', () => {
    expect(namespaces.length).toBeGreaterThan(0)
    expect(listNamespaces('zh-CN')).toEqual(namespaces)
  })

  it('matches normalized key sets across every namespace', () => {
    const issues: string[] = []

    for (const ns of namespaces) {
      const enGroups = groupByPluralBase(flattenCatalog(readCatalog('en', ns)))
      const zhGroups = groupByPluralBase(flattenCatalog(readCatalog('zh-CN', ns)))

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

    for (const ns of namespaces) {
      const enGroups = groupByPluralBase(flattenCatalog(readCatalog('en', ns)))
      const zhGroups = groupByPluralBase(flattenCatalog(readCatalog('zh-CN', ns)))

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
        if (enVariants.has('one') && !enVariants.has('other') && !enVariants.has('')) {
          issues.push(`${ns}:${base} (en missing _other fallback: ${formatSuffixes(enVariants)})`)
        }
        if (enVariants.has('other') && !zhVariants.has('other')) {
          issues.push(
            `${ns}:${base} (zh-CN missing _other: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
        if (enVariants.has('zero') && !zhVariants.has('zero')) {
          issues.push(
            `${ns}:${base} (zh-CN missing _zero: en=${formatSuffixes(enVariants)}, zh-CN=${formatSuffixes(zhVariants)})`,
          )
        }
      }
    }

    expect(issues).toEqual([])
  })

  it('uses the same interpolation placeholders in en and zh-CN', () => {
    const issues: string[] = []
    const matchedAllowlist = new Set<string>()

    for (const ns of namespaces) {
      const enGroups = groupByPluralBase(flattenCatalog(readCatalog('en', ns)))
      const zhGroups = groupByPluralBase(flattenCatalog(readCatalog('zh-CN', ns)))

      for (const [base, enVariants] of enGroups) {
        const zhVariants = zhGroups.get(base)
        if (!zhVariants) continue

        const fullKey = `${ns}:${base}`
        const enPlaceholders = extractPlaceholders(enVariants)
        const zhPlaceholders = extractPlaceholders(zhVariants)
        const same =
          enPlaceholders.length === zhPlaceholders.length &&
          enPlaceholders.every((name, index) => name === zhPlaceholders[index])

        const allowed = PLACEHOLDER_MISMATCH_ALLOWLIST[fullKey]
        if (same) {
          if (allowed) {
            issues.push(`${fullKey} (stale allowlist entry: placeholders now match)`)
          }
          continue
        }

        if (
          allowed &&
          JSON.stringify(enPlaceholders) === JSON.stringify([...allowed.en].sort()) &&
          JSON.stringify(zhPlaceholders) === JSON.stringify([...allowed.zhCN].sort())
        ) {
          matchedAllowlist.add(fullKey)
          continue
        }

        issues.push(
          `${fullKey} (en=[${enPlaceholders.join(', ')}], zh-CN=[${zhPlaceholders.join(', ')}])`,
        )
      }
    }

    for (const key of Object.keys(PLACEHOLDER_MISMATCH_ALLOWLIST)) {
      if (!matchedAllowlist.has(key)) {
        issues.push(`${key} (unused allowlist entry)`)
      }
    }

    expect(issues).toEqual([])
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
      'host:deveco.auth.login',
      'host:deveco.auth.description',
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
})
