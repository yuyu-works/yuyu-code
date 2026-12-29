import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

const HOST_WORD_RE = /宿主/
const KEYCHAIN_WORD_RE = /钥匙串/
const AGENT_RE = /\bagents?\b/i
const HAN_RE = /[\u4e00-\u9fff]/

// Exceptions keyed by `<platform>:<file>:<key>` with a short reason why the word stays.
const HOST_WORD_EXCEPTIONS: Readonly<Record<string, string>> = {}

const KEYCHAIN_EXCEPTIONS: Readonly<Record<string, string>> = {
  "ios:Localizable.xcstrings:Couldn't save the access key in this device's Keychain.":
    'iPhone device Keychain error when saving a self-hosted relay access key',
  "ios:Localizable.xcstrings:Each access key is isolated in this device's Keychain and sent only to its own relay.":
    'iPhone device Keychain isolation note for self-hosted relay access keys',
  "ios:Localizable.xcstrings:Save up to 8 self-hosted relays in this device's Keychain. Each access key is stored separately and never sent to Kettu's servers.":
    'iPhone device Keychain limit note for self-hosted relays',
  "ios:Localizable.xcstrings:Saved securely in this device's Keychain so you can find computers on your relay without a Kettu account.":
    'iPhone device Keychain note for self-hosted relay discovery',
  "ios:Localizable.xcstrings:Saved securely in this device's Keychain. Works without signing in to a Kettu account and even when the official Kettu relay is off.":
    'iPhone device Keychain note for offline self-hosted relay access',
  "ios:Localizable.xcstrings:Stored in this device's Keychain and never sent to Kettu's servers.":
    'iPhone device Keychain privacy note for self-hosted relay access key',
  "ios:Localizable.xcstrings:The access key will be removed from this device's Keychain. Paired computers stay on this device.":
    'iPhone device Keychain removal warning for self-hosted relay access key',
  "ios:Localizable.xcstrings:Kept in the Mac's keychain":
    'macOS-only label shown only when the computer is a Mac',
  "ios:Yuyu.xcstrings:Couldn't save credentials to Keychain.":
    'iPhone device Keychain save error for Volcengine speech credentials',
  'ios:Yuyu.xcstrings:Couldn’t read credentials from Keychain.':
    'iPhone device Keychain read error for Volcengine speech credentials',
  'ios:Yuyu.xcstrings:Couldn’t remove credentials from Keychain.':
    'iPhone device Keychain remove error for Volcengine speech credentials',
  'ios:Yuyu.xcstrings:Saved securely in Keychain.':
    'iPhone device Keychain save confirmation for Volcengine speech credentials',
  'ios:Yuyu.xcstrings:Stored only in this %@’s Keychain. Used only to authenticate with Volcengine. Excluded from sync, logs and diagnostics.':
    'iPhone device Keychain privacy note for Volcengine speech credentials',
  'ios:Yuyu.xcstrings:Your API Key and tokens will be removed from this device’s Keychain.':
    'iPhone device Keychain clear warning for Volcengine speech credentials',
  "android:YuyuStrings.kt:Kept in the Mac's keychain":
    'macOS-only label mirrored from the iOS catalog',
}

const AGENT_EXCEPTIONS: Readonly<Record<string, string>> = {
  'ios:Localizable.xcstrings:A key, a password or an SSH agent several servers can share.':
    'SSH Agent proper name',
  'ios:Localizable.xcstrings:Add a private key, password or SSH agent reference to attach to your servers.':
    'SSH Agent proper name',
  'ios:Localizable.xcstrings:Agent socket path': 'SSH Agent socket path label',
  'ios:Localizable.xcstrings:SSH Agent': 'SSH Agent proper name',
  'ios:Localizable.xcstrings:SSH agent': 'SSH Agent proper name',
  'ios:Localizable.xcstrings:SSH agent (1Password / system)': 'SSH Agent proper name',
  'ios:Localizable.xcstrings:System SSH agent': 'system SSH Agent option',
  'ios:Localizable.xcstrings:System agent': 'system ssh-agent option',
  'ios:Localizable.xcstrings:The agent on %@ signs in; no key is stored.': 'SSH Agent proper name',
  'ios:HostMessages.json:workflowFile.agentOrYou': 'literal workflow YAML value "agent"',
  'android:YuyuStrings.kt:A key, a password or an SSH agent several servers can share.':
    'SSH Agent proper name',
  'android:YuyuStrings.kt:Add a private key, password or SSH agent reference to attach to your servers.':
    'SSH Agent proper name',
  'android:YuyuStrings.kt:Agent socket path': 'SSH Agent socket path label',
  'android:YuyuStrings.kt:SSH Agent': 'SSH Agent proper name',
  'android:YuyuStrings.kt:SSH agent': 'SSH Agent proper name',
  'android:YuyuStrings.kt:SSH agent (1Password / system)': 'SSH Agent proper name',
  'android:YuyuStrings.kt:System SSH agent': 'system SSH Agent option',
  'android:YuyuStrings.kt:System agent': 'system ssh-agent option',
  'android:YuyuStrings.kt:The agent on %@ signs in; no key is stored.': 'SSH Agent proper name',
  'harmonyos:HostMessageTable.ts:workflowFile.agentOrYou': 'literal workflow YAML value "agent"',
}

function stripMarkup(text: string): string {
  return text.replace(/\{\{[^}]*\}\}|\{[^}]*\}|\$\{[^}]*\}|<[^>]+>/g, '')
}

function collectXcstringsValues(node: unknown, out: string[]): string[] {
  if (!node || typeof node !== 'object') return out
  const record = node as Record<string, unknown>
  const unit = record.stringUnit as { value?: unknown } | undefined
  if (typeof unit?.value === 'string') out.push(unit.value)
  for (const [key, child] of Object.entries(record)) {
    if (key !== 'stringUnit') collectXcstringsValues(child, out)
  }
  return out
}

function loadIosEntries(out: Map<string, string[]>): void {
  const catalogs: ReadonlyArray<readonly [string, string]> = [
    ['Localizable.xcstrings', 'apps/ios/YuyuCode/Resources/Localizable.xcstrings'],
    ['Yuyu.xcstrings', 'apps/ios/YuyuCode/Resources/Yuyu.xcstrings'],
    ['YuyuWidgets/Localizable.xcstrings', 'apps/ios/YuyuWidgets/Localizable.xcstrings'],
    ['YuyuShare/Localizable.xcstrings', 'apps/ios/YuyuShare/Localizable.xcstrings'],
    [
      'YuyuKit/Localizable.xcstrings',
      'apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/Localizable.xcstrings',
    ],
    ['AppShortcuts.xcstrings', 'apps/ios/YuyuCode/Resources/AppShortcuts.xcstrings'],
    ['InfoPlist.xcstrings', 'apps/ios/YuyuCode/Resources/InfoPlist.xcstrings'],
  ]
  for (const [label, relPath] of catalogs) {
    const file = join(REPO_ROOT, relPath)
    if (!existsSync(file)) continue
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      strings?: Record<string, { localizations?: Record<string, unknown> }>
    }
    for (const [key, entry] of Object.entries(data.strings ?? {})) {
      const zh = entry.localizations?.['zh-Hans']
      if (!zh) continue
      const values = collectXcstringsValues(zh, [])
      if (values.length) out.set(`ios:${label}:${key}`, values)
    }
  }

  const hostMessagesPath = join(
    REPO_ROOT,
    'apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/HostMessages.json',
  )
  const hostMessages = JSON.parse(readFileSync(hostMessagesPath, 'utf8')) as Record<
    string,
    { zh?: string }
  >
  for (const [key, entry] of Object.entries(hostMessages)) {
    if (typeof entry.zh === 'string') out.set(`ios:HostMessages.json:${key}`, [entry.zh])
  }
}

function unescapeKotlin(text: string): string {
  return text.replace(/\\(.)/g, (_, ch: string) => ({ n: '\n', r: '\r', t: '\t' })[ch] ?? ch)
}

function loadAndroidEntries(out: Map<string, string[]>): void {
  const tablePath = join(
    REPO_ROOT,
    'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/YuyuStrings.kt',
  )
  const table = readFileSync(tablePath, 'utf8')
  const entryRe = /^\s+m\["((?:[^"\\]|\\.)*)"\] = "((?:[^"\\]|\\.)*)"$/gm
  for (const match of table.matchAll(entryRe)) {
    const key = unescapeKotlin(match[1])
    const value = unescapeKotlin(match[2])
    out.set(`android:YuyuStrings.kt:${key}`, [value])
  }

  const xmlPath = join(REPO_ROOT, 'apps/android/app/src/main/res/values-zh-rCN/strings.xml')
  const xml = readFileSync(xmlPath, 'utf8')
  for (const match of xml.matchAll(/<(string|item)\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    out.set(`android:strings.xml:${match[2]}`, [match[3]])
  }

  const jsonPath = join(REPO_ROOT, 'apps/android/tools/l10n/android-zh-Hans.json')
  const json = JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, string>
  for (const [key, value] of Object.entries(json)) {
    if (typeof value === 'string') out.set(`android:android-zh-Hans.json:${key}`, [value])
  }
}

function walkFiles(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkFiles(full, exts))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      files.push(full)
    }
  }
  return files.sort()
}

function stripTsComments(source: string): string {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      i = nl < 0 ? source.length : nl
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let end = i + 1
      while (end < source.length) {
        if (source[end] === '\\') {
          end += 2
          continue
        }
        if (source[end] === quote) {
          end++
          break
        }
        end++
      }
      out += source.slice(i, end)
      i = end
      continue
    }
    out += ch
    i++
  }
  return out
}

function loadHarmonyEntries(out: Map<string, string[]>): void {
  const hostMessageTablePath = join(
    REPO_ROOT,
    'apps/harmonyos/yuyu_kit/src/main/ets/yuyu/HostMessageTable.ts',
  )
  const hostTable = readFileSync(hostMessageTablePath, 'utf8')
  const hmRe = /^\s*\["((?:[^"\\]|\\.)*)",\s*\{[\s\S]*?zh:\s*"((?:[^"\\]|\\.)*)"\s*\}\],$/gm
  for (const match of hostTable.matchAll(hmRe)) {
    const key = JSON.parse(`"${match[1]}"`) as string
    const value = JSON.parse(`"${match[2]}"`) as string
    out.set(`harmonyos:HostMessageTable.ts:${key}`, [value])
  }

  for (const relPath of [
    'apps/harmonyos/entry/src/main/resources/zh_CN/element/string.json',
    'apps/harmonyos/AppScope/resources/zh_CN/element/string.json',
  ]) {
    const file = join(REPO_ROOT, relPath)
    if (!existsSync(file)) continue
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      string?: Array<{ name?: string; value?: string }>
    }
    for (const item of data.string ?? []) {
      if (typeof item.name === 'string' && typeof item.value === 'string') {
        out.set(`harmonyos:${relPath}:${item.name}`, [item.value])
      }
    }
  }

  const etsDirs = [
    join(REPO_ROOT, 'apps/harmonyos/entry/src/main/ets'),
    join(REPO_ROOT, 'apps/harmonyos/yuyu_kit/src/main/ets'),
  ]
  const literalRe = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g
  for (const dir of etsDirs) {
    for (const file of walkFiles(dir, ['.ets', '.ts'])) {
      if (file === hostMessageTablePath) continue
      const rel = relative(join(REPO_ROOT, 'apps/harmonyos'), file)
      const cleaned = stripTsComments(readFileSync(file, 'utf8'))
      let idx = 0
      for (const match of cleaned.matchAll(literalRe)) {
        const value = match[0].slice(1, -1)
        if (!HAN_RE.test(value)) continue
        out.set(`harmonyos:${rel}#${idx++}`, [value])
      }
    }
  }
}

function loadMobileZhEntries(): Map<string, string[]> {
  const entries = new Map<string, string[]>()
  loadIosEntries(entries)
  loadAndroidEntries(entries)
  loadHarmonyEntries(entries)
  return entries
}

function findIssues(
  entries: ReadonlyMap<string, string[]>,
  pattern: RegExp,
  exceptions: Readonly<Record<string, string>>,
): string[] {
  const issues: string[] = []
  const matched = new Set<string>()

  for (const [ref, texts] of entries) {
    const hits = texts.some((text) => pattern.test(stripMarkup(text)))
    if (!hits) continue
    if (ref in exceptions) matched.add(ref)
    else issues.push(`${ref}: ${texts.join(' | ')}`)
  }

  for (const ref of Object.keys(exceptions)) {
    if (!entries.has(ref)) {
      issues.push(`missing exception key: ${ref}`)
    } else if (!matched.has(ref)) {
      issues.push(`stale exception key (no longer matches): ${ref}`)
    }
  }

  return issues
}

describe('mobile zh-CN plain words', () => {
  const entries = loadMobileZhEntries()

  it('uses plain Chinese instead of host jargon across iOS, Android and HarmonyOS', () => {
    expect(findIssues(entries, HOST_WORD_RE, HOST_WORD_EXCEPTIONS)).toEqual([])
  })

  it('limits keychain wording to iPhone-local and macOS-only entries in the allowlist', () => {
    expect(findIssues(entries, KEYCHAIN_WORD_RE, KEYCHAIN_EXCEPTIONS)).toEqual([])
  })

  it('uses plain Chinese instead of standalone Agent/agent outside the allowlist', () => {
    expect(findIssues(entries, AGENT_RE, AGENT_EXCEPTIONS)).toEqual([])
  })
})
