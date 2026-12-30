// Synchronizes `packages/plugin-api/capabilities.json` and `packages/plugin-api/contract.json`
// from the host's live permission table, locale catalogs, and manifest/limit constants so entries
// are never hand-copied. Existing `since`/`stability` metadata in `contract.json` is preserved.

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const apiDir = join(root, 'packages/plugin-api')
const readText = (rel) => readFileSync(join(root, rel), 'utf8')
const readJson = (rel) => JSON.parse(readText(rel))

/** @param {string} source @param {string} marker */
function parseObjectBlock(source, marker) {
  const start = source.indexOf(marker)
  if (start === -1) throw new Error(`Missing block ${marker}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error(`Unterminated block ${marker}`)
}

/** @param {string} source @param {string} marker */
function parseStringArray(source, marker) {
  const start = source.indexOf(marker)
  if (start === -1) throw new Error(`Missing array ${marker}`)
  const open = source.indexOf('[', start)
  const close = source.indexOf(']', open)
  return [...source.slice(open + 1, close).matchAll(/'([^']+)'/g)].map((m) => m[1])
}

/** @param {string} block */
function parseNumericConstants(block) {
  /** @type {Record<string, number>} */
  const out = {}
  for (const m of block.matchAll(/^\s*(\w+)\s*:\s*([0-9_]+)\s*,/gm)) {
    out[m[1]] = Number(m[2].replaceAll('_', ''))
  }
  return out
}

const enMarket = readJson('src/shared/locales/en/marketplace.json')
const zhMarket = readJson('src/shared/locales/zh-CN/marketplace.json')
const permSrc = readText('src/shared/plugin-permissions.ts')
const permBlock = parseObjectBlock(permSrc, 'export const PERMISSION_TABLE =')

/** @type {Array<{ permission: string, risk: string, text: string }>} */
const tablePerms = []
for (const m of permBlock.matchAll(
  /(?:'([^']+)'|\b([a-zA-Z0-9_]+))\s*:\s*\{\s*risk:\s*'([^']+)',\s*text:\s*'([^']+)'([^}]*)\}/g,
)) {
  const permission = m[1] ?? m[2]
  const rest = m[5] ?? ''
  if (/\b(?:pending|withheld)\s*:\s*true\b/.test(rest)) continue
  tablePerms.push({ permission, risk: m[3], text: m[4] })
}

const PRODUCT_NAME = 'Yuyu Code'
const PRODUCT_NAME_ZH = '鱼鱼 Code'
const BRAND_WORD = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z])/g
const BRAND_AFTER_HAN =
  /([\p{Script=Han}\u3000-\u303f\uff00-\uffef])[ \u00a0]+Kettu(?![\w/\\]|-[A-Z])/gu

/** @param {string} text @param {'en' | 'zh-CN'} locale */
function brandText(text, locale) {
  if (!text.includes('Kettu')) return text
  if (locale === 'zh-CN') {
    return text
      .replace(BRAND_AFTER_HAN, `$1${PRODUCT_NAME_ZH}`)
      .replace(BRAND_WORD, PRODUCT_NAME_ZH)
  }
  return text.replace(BRAND_WORD, PRODUCT_NAME)
}

/** @param {string} key */
function permTexts(key) {
  const enEntry = enMarket.plugin.permission[key]
  const zhEntry = zhMarket.plugin.permission[key]
  if (!enEntry || !zhEntry) throw new Error(`Missing marketplace permission text for ${key}`)
  return {
    title: { en: brandText(enEntry.name, 'en'), 'zh-CN': brandText(zhEntry.name, 'zh-CN') },
    description: {
      en: brandText(enEntry.description, 'en'),
      'zh-CN': brandText(zhEntry.description, 'zh-CN'),
    },
  }
}

const caps = readJson('packages/plugin-api/capabilities.json')
const contract = readJson('packages/plugin-api/contract.json')

// 1. Sync packages/plugin-api/capabilities.json (branded texts + yuyu.* calls from contract).
const yuyuCalls = Object.entries(contract.calls).filter(([name]) => name.startsWith('yuyu.'))
const nextCapsCalls = Object.fromEntries(
  Object.entries({
    ...caps.calls,
    ...Object.fromEntries(yuyuCalls.map(([name, entry]) => [name, entry.permission])),
  }).sort(([a], [b]) => (a < b ? -1 : 1)),
)
const nextCaps = {
  apiVersion: caps.apiVersion,
  permissions: [
    ...tablePerms.map(({ permission, risk, text }) => ({
      permission,
      risk,
      ...permTexts(text),
    })),
    { permission: 'network:<domain>', risk: 'normal', ...permTexts('network') },
    { permission: 'network:*.<domain>', risk: 'normal', ...permTexts('networkSubdomains') },
  ],
  calls: nextCapsCalls,
  events: caps.events,
}
writeFileSync(join(apiDir, 'capabilities.json'), `${JSON.stringify(nextCaps, null, 2)}\n`)

// 2. Sync packages/plugin-api/contract.json from capabilities.json + live TS definitions.
/** @type {Record<string, any>} */
const nextPerms = {}
for (const [name, entry] of Object.entries(contract.permissions)) {
  nextPerms[name] = entry
}
for (const { permission, risk } of tablePerms) {
  if (!Object.hasOwn(nextPerms, permission)) {
    nextPerms[permission] = { since: 'unreleased', stability: 'trial', risk }
  }
}

/** @type {Record<string, any>} */
const nextCalls = {}
for (const [name, entry] of Object.entries(contract.calls)) {
  nextCalls[name] = Object.hasOwn(nextCaps.calls, name)
    ? { ...entry, permission: nextCaps.calls[name] }
    : entry
}
for (const [name, permission] of Object.entries(nextCaps.calls)) {
  if (!Object.hasOwn(nextCalls, name)) {
    nextCalls[name] = { since: 'unreleased', stability: 'trial', permission }
  }
}

/** @type {Record<string, any>} */
const nextEvents = {}
for (const [name, entry] of Object.entries(contract.events)) {
  nextEvents[name] = Object.hasOwn(nextCaps.events, name)
    ? { ...entry, permission: nextCaps.events[name] }
    : entry
}
for (const [name, permission] of Object.entries(nextCaps.events)) {
  if (!Object.hasOwn(nextEvents, name)) {
    nextEvents[name] = { since: 'unreleased', stability: 'trial', permission }
  }
}

// Manifest fields
const manifestSrc = readText('src/agent-host/plugins/manifest.ts')
const fieldSources = [
  ['sh.kettu', parseStringArray(manifestSrc, 'const KETTU_FIELDS = new Set(')],
  ['settings', parseStringArray(manifestSrc, 'const SETTING_FIELDS = new Set(')],
  ['botChannels', parseStringArray(manifestSrc, 'const BOT_CHANNEL_FIELDS = new Set(')],
]
for (const [group, keys] of fieldSources) {
  for (const key of keys) {
    if (!Object.hasOwn(contract.fields[group], key)) {
      contract.fields[group][key] = { since: 'unreleased', stability: 'trial' }
    }
  }
}

// Manifest & view values
const settingTypes = parseStringArray(
  readText('src/shared/plugin-settings.ts'),
  'export const PLUGIN_SETTING_TYPES =',
)
for (const value of settingTypes) {
  if (!Object.hasOwn(contract.values['setting.type'], value)) {
    contract.values['setting.type'][value] = 'unreleased'
  }
}
const viewSrc = readText('src/shared/plugin-views.ts')
const viewKinds = parseStringArray(viewSrc, 'export const PLUGIN_VIEW_KINDS =')
for (const value of viewKinds) {
  if (!Object.hasOwn(contract.values['view.kind'], value)) {
    contract.values['view.kind'][value] = 'unreleased'
  }
}

// Limits (network sockets & tool counts lifted upstream; view & tool bounds updated)
delete contract.limits.network.values.sockets
const pluginsSrc = readText('src/shared/plugins.ts')
const toolLimits = parseNumericConstants(
  parseObjectBlock(pluginsSrc, 'export const PLUGIN_TOOL_LIMITS ='),
)
delete contract.limits.tools.values.tools
delete contract.limits.tools.values.arguments
Object.assign(contract.limits.tools.values, toolLimits)

const viewLimits = parseNumericConstants(
  parseObjectBlock(viewSrc, 'export const PLUGIN_VIEW_LIMITS ='),
)
Object.assign(contract.limits.views.values, viewLimits)

const nextContract = {
  ...contract,
  permissions: nextPerms,
  calls: nextCalls,
  events: nextEvents,
}
writeFileSync(join(apiDir, 'contract.json'), `${JSON.stringify(nextContract, null, 2)}\n`)
console.log(
  `Synced capabilities.json (${nextCaps.permissions.length} permissions, ${Object.keys(nextCaps.calls).length} calls, ${Object.keys(nextCaps.events).length} events) and contract.json (${Object.keys(nextPerms).length} permissions, ${Object.keys(nextCalls).length} calls, ${Object.keys(nextEvents).length} events).`,
)
