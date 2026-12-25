import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BRIDGED_HARNESSES,
  DIRECT_ONLY_HARNESSES,
  HARNESS_SUPPORTED_PROTOCOLS,
  PROTOCOL_CONVERSION_PREFERENCE,
} from './agent-providers'
import { PROVIDER_PROTOCOLS, type ProviderProtocol } from './providers'

interface PhoneProviderTables {
  supportedProtocols: Record<string, ProviderProtocol[]>
  conversionPreference: Record<string, ProviderProtocol[]>
  directOnlyHarnesses: string[]
  bridgedHarnesses: string[]
}

const VALID_PROTOCOLS: ReadonlySet<string> = new Set(PROVIDER_PROTOCOLS)

function readRepoFile(relPath: string): string {
  return readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8')
}

function stripComments(source: string): string {
  let out = ''
  let i = 0
  let quote: '"' | "'" | null = null
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote !== null) {
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += next
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function extractDelimited(
  source: string,
  anchor: RegExp,
  open: '[' | '(' | '{',
  close: ']' | ')' | '}',
  label: string,
): string {
  const match = anchor.exec(source)
  if (!match) {
    throw new Error(`Could not parse ${label}: anchor not found`)
  }
  const openIndex = match.index + match[0].length - 1
  if (source[openIndex] !== open) {
    throw new Error(`Could not parse ${label}: expected "${open}" at anchor end`)
  }
  let depth = 0
  let quote: '"' | "'" | null = null
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === open) {
      depth += 1
    } else if (ch === close) {
      depth -= 1
      if (depth === 0) {
        return source.slice(openIndex + 1, i)
      }
    }
  }
  throw new Error(`Could not parse ${label}: unclosed "${open}...${close}"`)
}

function parseProtocol(raw: string, label: string): ProviderProtocol {
  const found = PROVIDER_PROTOCOLS.find((proto) => proto === raw)
  if (!found) {
    throw new Error(`Unknown protocol "${raw}" in ${label}`)
  }
  return found
}

function splitTopLevelItems(body: string): string[] {
  const trimmed = body.trim()
  if (!trimmed) return []
  const items: string[] = []
  let start = 0
  let quote: '"' | "'" | null = null
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ',') {
      items.push(trimmed.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = trimmed.slice(start).trim()
  if (tail.length > 0) items.push(tail)
  return items
}

function parseStringList(body: string, quote: '"' | "'", label: string): string[] {
  const items = splitTopLevelItems(body)
  const re = quote === '"' ? /^"([^"\\]+)"$/ : /^'([^'\\]+)'$/
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const match = re.exec(item)
    if (!match) {
      throw new Error(`Could not parse ${label}: unexpected item "${item}"`)
    }
    const value = match[1]
    if (seen.has(value)) {
      throw new Error(`Duplicate entry "${value}" in ${label}`)
    }
    seen.add(value)
    out.push(value)
  }
  return out
}

function parseProtocolList(
  body: string,
  itemPattern: RegExp,
  normalize: (token: string) => string,
  label: string,
  allowEmpty = false,
): ProviderProtocol[] {
  const items = splitTopLevelItems(body)
  if (items.length === 0 && !allowEmpty) {
    throw new Error(`Could not parse ${label}: empty protocol list`)
  }
  const out: ProviderProtocol[] = []
  for (const item of items) {
    const match = itemPattern.exec(item)
    if (!match) {
      throw new Error(`Could not parse ${label}: unexpected protocol token "${item}"`)
    }
    out.push(parseProtocol(normalize(match[1]), label))
  }
  return out
}

function parseDelimitedEntries(
  body: string,
  entryPattern: RegExp,
  onEntry: (match: RegExpExecArray) => [string, ProviderProtocol[]],
  label: string,
): Record<string, ProviderProtocol[]> {
  const result: Record<string, ProviderProtocol[]> = {}
  let cursor = 0
  const skipWs = (): void => {
    while (cursor < body.length && /\s/.test(body[cursor])) cursor += 1
  }
  skipWs()
  while (cursor < body.length) {
    entryPattern.lastIndex = cursor
    const match = entryPattern.exec(body)
    if (!match || match.index !== cursor) {
      const snippet = body.slice(cursor, cursor + 60).replace(/\s+/g, ' ')
      throw new Error(`Could not parse ${label}: unexpected syntax near "${snippet}"`)
    }
    const [key, protocols] = onEntry(match)
    if (Object.hasOwn(result, key)) {
      throw new Error(`Duplicate key "${key}" in ${label}`)
    }
    result[key] = protocols
    cursor = entryPattern.lastIndex
    skipWs()
    if (cursor < body.length) {
      if (body[cursor] !== ',') {
        const snippet = body.slice(cursor, cursor + 60).replace(/\s+/g, ' ')
        throw new Error(`Could not parse ${label}: expected "," near "${snippet}"`)
      }
      cursor += 1
      skipWs()
    }
  }
  if (Object.keys(result).length === 0) {
    throw new Error(`Could not parse ${label}: table is empty`)
  }
  return result
}

function parseIosTables(rawSource: string): PhoneProviderTables {
  const source = stripComments(rawSource)
  const swiftProtoToken = /^(?:ProviderProtocol)?\.([a-z]+)$/

  const supportedBody = extractDelimited(
    source,
    /\bsupportedProtocolsByHarness\b[^=]*=\s*\[/,
    '[',
    ']',
    'iOS supportedProtocolsByHarness',
  )
  const supportedProtocols = parseDelimitedEntries(
    supportedBody,
    /"([^"\\]+)"\s*:\s*\[([^\]]*)\]/y,
    (match) => {
      const entryLabel = `iOS supportedProtocolsByHarness["${match[1]}"]`
      const protos = parseProtocolList(match[2], swiftProtoToken, (t) => t, entryLabel)
      return [match[1], protos]
    },
    'iOS supportedProtocolsByHarness',
  )

  const conversionBody = extractDelimited(
    source,
    /\bconversionOrder\b[^=]*=\s*\[/,
    '[',
    ']',
    'iOS conversionOrder',
  )
  const conversionPreference = parseDelimitedEntries(
    conversionBody,
    /(?:ProviderProtocol)?\.([a-z]+)\s*:\s*\[([^\]]*)\]/y,
    (match) => {
      const key = parseProtocol(match[1], 'iOS conversionOrder')
      const entryLabel = `iOS conversionOrder[.${key}]`
      const protos = parseProtocolList(match[2], swiftProtoToken, (t) => t, entryLabel)
      return [key, protos]
    },
    'iOS conversionOrder',
  )

  const directOnlyBody = extractDelimited(
    source,
    /\bdirectOnlyHarnesses\b[^=]*=\s*\[/,
    '[',
    ']',
    'iOS directOnlyHarnesses',
  )
  const bridgedBody = extractDelimited(
    source,
    /\bbridgedHarnesses\b[^=]*=\s*\[/,
    '[',
    ']',
    'iOS bridgedHarnesses',
  )

  return {
    supportedProtocols,
    conversionPreference,
    directOnlyHarnesses: parseStringList(directOnlyBody, '"', 'iOS directOnlyHarnesses'),
    bridgedHarnesses: parseStringList(bridgedBody, '"', 'iOS bridgedHarnesses'),
  }
}

function parseAndroidTables(rawSource: string): PhoneProviderTables {
  const source = stripComments(rawSource)
  const kotlinProtoToken = /^ProviderProtocol\.([A-Z]+)$/

  const supportedBody = extractDelimited(
    source,
    /\bsupportedProtocolsByHarness\b[^=]*=\s*mapOf\s*\(/,
    '(',
    ')',
    'Android supportedProtocolsByHarness',
  )
  const supportedProtocols = parseDelimitedEntries(
    supportedBody,
    /"([^"\\]+)"\s+to\s+listOf\s*\(([^)]*)\)/y,
    (match) => {
      const entryLabel = `Android supportedProtocolsByHarness["${match[1]}"]`
      const protos = parseProtocolList(
        match[2],
        kotlinProtoToken,
        (t) => t.toLowerCase(),
        entryLabel,
      )
      return [match[1], protos]
    },
    'Android supportedProtocolsByHarness',
  )

  const conversionBody = extractDelimited(
    source,
    /\bconversionOrder\b[^=]*=\s*mapOf\s*\(/,
    '(',
    ')',
    'Android conversionOrder',
  )
  const conversionPreference = parseDelimitedEntries(
    conversionBody,
    /ProviderProtocol\.([A-Z]+)\s+to\s+listOf\s*\(([^)]*)\)/y,
    (match) => {
      const key = parseProtocol(match[1].toLowerCase(), 'Android conversionOrder')
      const entryLabel = `Android conversionOrder[${key}]`
      const protos = parseProtocolList(
        match[2],
        kotlinProtoToken,
        (t) => t.toLowerCase(),
        entryLabel,
      )
      return [key, protos]
    },
    'Android conversionOrder',
  )

  const directOnlyBody = extractDelimited(
    source,
    /\bdirectOnlyHarnesses\b[^=]*=\s*setOf\s*\(/,
    '(',
    ')',
    'Android directOnlyHarnesses',
  )
  const bridgedBody = extractDelimited(
    source,
    /\bbridgedHarnesses\b[^=]*=\s*setOf\s*\(/,
    '(',
    ')',
    'Android bridgedHarnesses',
  )

  return {
    supportedProtocols,
    conversionPreference,
    directOnlyHarnesses: parseStringList(directOnlyBody, '"', 'Android directOnlyHarnesses'),
    bridgedHarnesses: parseStringList(bridgedBody, '"', 'Android bridgedHarnesses'),
  }
}

interface ParsedSwitchReturns {
  cases: Record<string, ProviderProtocol[]>
  defaultReturn: ProviderProtocol[] | null
}

function parseSwitchReturns(switchBody: string, label: string): ParsedSwitchReturns {
  const cases: Record<string, ProviderProtocol[]> = {}
  let defaultReturn: ProviderProtocol[] | null = null
  const labelRe = /(?:case\s+(['"])([^'"\\]+)\1\s*:|default\s*:)/y
  const returnRe = /return\s*\[([^\]]*)\]\s*;?/y
  const tsProtoToken = /^['"]([a-z]+)['"]$/

  let cursor = 0
  const skipWs = (): void => {
    while (cursor < switchBody.length && /\s/.test(switchBody[cursor])) cursor += 1
  }
  skipWs()

  while (cursor < switchBody.length) {
    const keys: string[] = []
    let hasDefault = false
    while (cursor < switchBody.length) {
      labelRe.lastIndex = cursor
      const match = labelRe.exec(switchBody)
      if (!match || match.index !== cursor) break
      if (match[2] !== undefined) {
        keys.push(match[2])
      } else {
        hasDefault = true
      }
      cursor = labelRe.lastIndex
      skipWs()
    }
    if (keys.length === 0 && !hasDefault) {
      const snippet = switchBody.slice(cursor, cursor + 60).replace(/\s+/g, ' ')
      throw new Error(`Could not parse ${label}: expected case/default near "${snippet}"`)
    }
    returnRe.lastIndex = cursor
    const ret = returnRe.exec(switchBody)
    if (!ret || ret.index !== cursor) {
      const snippet = switchBody.slice(cursor, cursor + 60).replace(/\s+/g, ' ')
      throw new Error(`Could not parse ${label}: expected return [...] near "${snippet}"`)
    }
    const allowEmpty = hasDefault && keys.length === 0
    const protocols = parseProtocolList(ret[1], tsProtoToken, (t) => t, label, allowEmpty)
    for (const key of keys) {
      if (Object.hasOwn(cases, key)) {
        throw new Error(`Duplicate case "${key}" in ${label}`)
      }
      cases[key] = [...protocols]
    }
    if (hasDefault) {
      if (defaultReturn !== null) {
        throw new Error(`Duplicate default branch in ${label}`)
      }
      defaultReturn = [...protocols]
    }
    cursor = returnRe.lastIndex
    skipWs()
  }

  if (Object.keys(cases).length === 0) {
    throw new Error(`Could not parse ${label}: switch has no cases`)
  }
  return { cases, defaultReturn }
}

function parseHarmonyTables(rawSource: string): PhoneProviderTables {
  const source = stripComments(rawSource)

  const supportedFn = extractDelimited(
    source,
    /\bfunction\s+supportedProtocolsForHarness\b[^{]*\{/,
    '{',
    '}',
    'HarmonyOS supportedProtocolsForHarness',
  )
  const supportedSwitch = extractDelimited(
    supportedFn,
    /\bswitch\s*\([^)]*\)\s*\{/,
    '{',
    '}',
    'HarmonyOS supportedProtocolsForHarness switch',
  )
  const parsedSupported = parseSwitchReturns(
    supportedSwitch,
    'HarmonyOS supportedProtocolsForHarness',
  )
  if (parsedSupported.defaultReturn !== null && parsedSupported.defaultReturn.length > 0) {
    throw new Error('HarmonyOS supportedProtocolsForHarness default branch must return []')
  }

  const conversionFn = extractDelimited(
    source,
    /\bfunction\s+conversionOrder\b[^{]*\{/,
    '{',
    '}',
    'HarmonyOS conversionOrder',
  )
  const conversionSwitch = extractDelimited(
    conversionFn,
    /\bswitch\s*\([^)]*\)\s*\{/,
    '{',
    '}',
    'HarmonyOS conversionOrder switch',
  )
  const parsedConversion = parseSwitchReturns(conversionSwitch, 'HarmonyOS conversionOrder')
  const conversionPreference: Record<string, ProviderProtocol[]> = {}
  for (const [key, list] of Object.entries(parsedConversion.cases)) {
    const proto = parseProtocol(key, 'HarmonyOS conversionOrder')
    conversionPreference[proto] = list
  }
  if (parsedConversion.defaultReturn !== null) {
    const remaining = PROVIDER_PROTOCOLS.filter((p) => !Object.hasOwn(conversionPreference, p))
    if (remaining.length === 0) {
      throw new Error('HarmonyOS conversionOrder has an unreachable default branch')
    }
    for (const proto of remaining) {
      conversionPreference[proto] = [...parsedConversion.defaultReturn]
    }
  }

  const directOnlyBody = extractDelimited(
    source,
    /\bDIRECT_ONLY_HARNESSES\b[^=]*=\s*\[/,
    '[',
    ']',
    'HarmonyOS DIRECT_ONLY_HARNESSES',
  )
  const bridgedBody = extractDelimited(
    source,
    /\bBRIDGED_HARNESSES\b[^=]*=\s*\[/,
    '[',
    ']',
    'HarmonyOS BRIDGED_HARNESSES',
  )

  return {
    supportedProtocols: parsedSupported.cases,
    conversionPreference,
    directOnlyHarnesses: parseStringList(directOnlyBody, "'", 'HarmonyOS DIRECT_ONLY_HARNESSES'),
    bridgedHarnesses: parseStringList(bridgedBody, "'", 'HarmonyOS BRIDGED_HARNESSES'),
  }
}

function describeListDiff(
  client: string,
  subject: string,
  desktop: readonly string[],
  phone: readonly string[],
): string | null {
  const same = desktop.length === phone.length && desktop.every((v, idx) => v === phone[idx])
  if (same) return null
  const missing = desktop.filter((value) => !phone.includes(value))
  const extra = phone.filter((value) => !desktop.includes(value))
  const parts: string[] = []
  if (missing.length > 0) parts.push(`missing [${missing.join(', ')}]`)
  if (extra.length > 0) parts.push(`extra [${extra.join(', ')}]`)
  if (parts.length === 0) parts.push('order differs')
  const detail = `(desktop: [${desktop.join(', ')}], ${client}: [${phone.join(', ')}])`
  return `${client}: ${subject} ${parts.join(', ')} ${detail}`
}

function describeSetDiff(
  client: string,
  tableName: string,
  desktop: Iterable<string>,
  phone: readonly string[],
): string[] {
  const desktopSet = new Set(desktop)
  const phoneSet = new Set(phone)
  const missing = [...desktopSet].filter((value) => !phoneSet.has(value)).sort()
  const extra = [...phoneSet].filter((value) => !desktopSet.has(value)).sort()
  const diffs: string[] = []
  if (missing.length > 0) {
    diffs.push(`${client}: ${tableName} missing [${missing.join(', ')}]`)
  }
  if (extra.length > 0) {
    diffs.push(`${client}: ${tableName} extra [${extra.join(', ')}]`)
  }
  return diffs
}

function diffPhoneTables(client: string, phone: PhoneProviderTables): string[] {
  const diffs: string[] = []

  const desktopSupported = Object.entries(HARNESS_SUPPORTED_PROTOCOLS).filter(
    (entry): entry is [string, readonly ProviderProtocol[]] => entry[1] !== undefined,
  )
  const desktopMap = new Map<string, readonly ProviderProtocol[]>(desktopSupported)

  for (const [harness, expected] of desktopSupported) {
    const actual = phone.supportedProtocols[harness]
    if (!actual) {
      const msg = `${client}: harness "${harness}" is missing (desktop: [${expected.join(', ')}])`
      diffs.push(msg)
      continue
    }
    const diff = describeListDiff(client, `harness "${harness}" protocols`, expected, actual)
    if (diff) diffs.push(diff)
  }
  for (const [harness, actual] of Object.entries(phone.supportedProtocols)) {
    if (!desktopMap.has(harness)) {
      diffs.push(`${client}: extra harness "${harness}" (${client}: [${actual.join(', ')}])`)
    }
  }

  for (const proto of PROVIDER_PROTOCOLS) {
    const expected = PROTOCOL_CONVERSION_PREFERENCE[proto]
    const actual = phone.conversionPreference[proto]
    if (!actual) {
      const list = expected.join(', ')
      diffs.push(`${client}: conversion preference for "${proto}" is missing (desktop: [${list}])`)
      continue
    }
    const subject = `conversion preference for "${proto}"`
    const diff = describeListDiff(client, subject, expected, actual)
    if (diff) diffs.push(diff)
  }
  for (const [proto, actual] of Object.entries(phone.conversionPreference)) {
    if (!VALID_PROTOCOLS.has(proto)) {
      const list = actual.join(', ')
      diffs.push(`${client}: extra conversion preference for "${proto}" (${client}: [${list}])`)
    }
  }

  const directDiffs = describeSetDiff(
    client,
    'DIRECT_ONLY_HARNESSES',
    DIRECT_ONLY_HARNESSES,
    phone.directOnlyHarnesses,
  )
  const bridgedDiffs = describeSetDiff(
    client,
    'BRIDGED_HARNESSES',
    BRIDGED_HARNESSES,
    phone.bridgedHarnesses,
  )
  diffs.push(...directDiffs, ...bridgedDiffs)

  return diffs
}

const PHONE_CLIENTS = [
  {
    name: 'iOS',
    path: 'apps/ios/Packages/YuyuKit/Sources/YuyuKit/AgentProviderRouting.swift',
    parse: parseIosTables,
  },
  {
    name: 'Android',
    path: 'apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/model/AgentProviderRouting.kt',
    parse: parseAndroidTables,
  },
  {
    name: 'HarmonyOS',
    path: 'apps/harmonyos/yuyu_kit/src/main/ets/model/AgentProviderModels.ts',
    parse: parseHarmonyTables,
  },
] as const

describe('phone agent-provider routing tables stay aligned with desktop', () => {
  it.each(PHONE_CLIENTS)('$name matches desktop routing tables', ({ name, path, parse }) => {
    const tables = parse(readRepoFile(path))
    const diffs = diffPhoneTables(name, tables)
    expect(diffs, diffs.join('\n')).toEqual([])
  })

  it('fails loudly when a phone source file cannot be parsed', () => {
    for (const { name, parse } of PHONE_CLIENTS) {
      expect(() => parse(''), `${name} empty source`).toThrow()
      expect(() => parse('unrelated code'), `${name} missing tables`).toThrow()
    }
    const badIos = [
      'private static let supportedProtocolsByHarness: [String: [ProviderProtocol]] = [',
      '  "codex": [.responses],',
      '  unexpectedSyntaxHere',
      ']',
    ].join('\n')
    const badAndroid = [
      'private val supportedProtocolsByHarness = mapOf(',
      '  "codex" to listOf(ProviderProtocol.RESPONSES),',
      '  unexpectedSyntaxHere',
      ')',
    ].join('\n')
    const badHarmony = [
      'export function supportedProtocolsForHarness(id: string): ProviderProtocol[] {',
      '  switch (id) {',
      "    case 'codex': return ['responses'];",
      "    if (id === 'other') return ['chat'];",
      '  }',
      '}',
    ].join('\n')
    expect(() => parseIosTables(badIos)).toThrow(/iOS supportedProtocolsByHarness/)
    expect(() => parseAndroidTables(badAndroid)).toThrow(/Android supportedProtocolsByHarness/)
    expect(() => parseHarmonyTables(badHarmony)).toThrow(/HarmonyOS supportedProtocolsForHarness/)
  })
})
