import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BRIDGED_HARNESSES,
  DIRECT_ONLY_HARNESSES,
  HARNESS_SUPPORTED_PROTOCOLS,
  PROTOCOL_CONVERSION_PREFERENCE,
} from './agent-providers'
import { PROVIDER_PROTOCOLS, type ProviderProtocol } from './providers'

interface Tables {
  supported: string[]
  conversion: string[]
  directOnly: string[]
  bridged: string[]
}

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

const section = (source: string, pattern: RegExp): string => pattern.exec(source)?.[1] ?? ''

const tokens = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[1].toLowerCase())

const strings = (text: string): string[] =>
  [...text.matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]).sort()

const formatRows = (entries: readonly (readonly [string, readonly string[]])[]): string[] =>
  entries.map(([key, list]) => `${key}: ${list.join(', ')}`).sort()

const parsePairs = (block: string, pair: RegExp, proto: RegExp, lowerKey = false): string[] =>
  formatRows(
    [...block.matchAll(pair)].map((m): [string, string[]] => [
      lowerKey ? m[1].toLowerCase() : m[1],
      tokens(m[2], proto),
    ]),
  )

const parseIos = (source: string): Tables => {
  const supported = section(source, /supportedProtocolsByHarness\b[^=]*=\s*\[([\s\S]*?)\n\s*\]/)
  const conversion = section(source, /conversionOrder\b[^=]*=\s*\[([\s\S]*?)\n\s*\]/)
  const proto = /\.([a-z]+)/g
  return {
    supported: parsePairs(supported, /"([^"]+)":\s*\[([^\]]+)\]/g, proto),
    conversion: parsePairs(conversion, /\.([a-z]+):\s*\[([^\]]+)\]/g, proto),
    directOnly: strings(section(source, /directOnlyHarnesses\b[^=]*=\s*\[([^\]]*)\]/)),
    bridged: strings(section(source, /bridgedHarnesses\b[^=]*=\s*\[([^\]]*)\]/)),
  }
}

const parseAndroid = (source: string): Tables => {
  const supportedRe = /supportedProtocolsByHarness\b[^=]*=\s*mapOf\(([\s\S]*?)\n\s*\)/
  const conversionRe = /conversionOrder\b[^=]*=\s*mapOf\(([\s\S]*?)\n\s*\)/
  const supported = section(source, supportedRe)
  const conversion = section(source, conversionRe)
  const proto = /ProviderProtocol\.([A-Z]+)/g
  return {
    supported: parsePairs(supported, /"([^"]+)"\s+to\s+listOf\(([^)]+)\)/g, proto),
    conversion: parsePairs(
      conversion,
      /ProviderProtocol\.([A-Z]+)\s+to\s+listOf\(([^)]+)\)/g,
      proto,
      true,
    ),
    directOnly: strings(section(source, /directOnlyHarnesses\b[^=]*=\s*setOf\(([^)]*)\)/)),
    bridged: strings(section(source, /bridgedHarnesses\b[^=]*=\s*setOf\(([^)]*)\)/)),
  }
}

const parseHarmony = (source: string): Tables => {
  const supportedFn = section(source, /(function supportedProtocolsForHarness\b[\s\S]*?\n\})/)
  const conversionFn = section(source, /(function conversionOrder\b[\s\S]*?\n\})/)
  const proto = /'([a-z]+)'/g

  const supported: [string, string[]][] = []
  const branchRe = /((?:case\s+'[^']+'\s*:\s*)+)return\s*\[([^\]]*)\]/g
  for (const m of supportedFn.matchAll(branchRe)) {
    const list = tokens(m[2], proto)
    for (const key of m[1].matchAll(/case\s+'([^']+)'/g)) supported.push([key[1], list])
  }

  const conversion: [string, string[]][] = []
  const seen = new Set<string>()
  const convRe = /(?:case\s+'([^']+)'|default)\s*:\s*return\s*\[([^\]]*)\]/g
  for (const m of conversionFn.matchAll(convRe)) {
    const list = tokens(m[2], proto)
    if (m[1]) {
      seen.add(m[1])
      conversion.push([m[1], list])
    } else {
      for (const rest of PROVIDER_PROTOCOLS) {
        if (!seen.has(rest)) conversion.push([rest, list])
      }
    }
  }

  return {
    supported: formatRows(supported),
    conversion: formatRows(conversion),
    directOnly: strings(section(source, /DIRECT_ONLY_HARNESSES\b[^=]*=\s*\[([^\]]*)\]/)),
    bridged: strings(section(source, /BRIDGED_HARNESSES\b[^=]*=\s*\[([^\]]*)\]/)),
  }
}

const DESKTOP: Tables = {
  supported: formatRows(
    Object.entries(HARNESS_SUPPORTED_PROTOCOLS).filter(
      (entry): entry is [string, readonly ProviderProtocol[]] => entry[1] !== undefined,
    ),
  ),
  conversion: formatRows(Object.entries(PROTOCOL_CONVERSION_PREFERENCE)),
  directOnly: [...DIRECT_ONLY_HARNESSES].sort(),
  bridged: [...BRIDGED_HARNESSES].sort(),
}

const CLIENTS = [
  {
    name: 'iOS',
    path: 'apps/ios/Packages/YuyuKit/Sources/YuyuKit/AgentProviderRouting.swift',
    parse: parseIos,
  },
  {
    name: 'Android',
    path: 'apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/model/AgentProviderRouting.kt',
    parse: parseAndroid,
  },
  {
    name: 'HarmonyOS',
    path: 'apps/harmonyos/yuyu_kit/src/main/ets/model/AgentProviderModels.ts',
    parse: parseHarmony,
  },
] as const

describe('phone agent-provider routing tables', () => {
  it.each(CLIENTS)('$name matches desktop', ({ name, path, parse }) => {
    const phone = parse(read(path))
    expect(phone.supported, `${name} HARNESS_SUPPORTED_PROTOCOLS`).toEqual(DESKTOP.supported)
    expect(phone.conversion, `${name} PROTOCOL_CONVERSION_PREFERENCE`).toEqual(DESKTOP.conversion)
    expect(phone.directOnly, `${name} DIRECT_ONLY_HARNESSES`).toEqual(DESKTOP.directOnly)
    expect(phone.bridged, `${name} BRIDGED_HARNESSES`).toEqual(DESKTOP.bridged)
  })
})
