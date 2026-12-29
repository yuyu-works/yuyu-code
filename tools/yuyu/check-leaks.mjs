// Guard Yuyu Code's service addresses and what users see, copy or export.
//   node tools/yuyu/check-leaks.mjs [--out] [--update]
// --out includes the desktop, daemon, web and relay builds in a clean out/.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mobileKeys, withoutAllowRules, withoutAllowedText } from './leak-allowlist.mjs'

let cachedRoot
function repoRoot() {
  cachedRoot ??= execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  return cachedRoot
}

const SCOPE = [
  'src',
  'tools',
  'services/relay',
  'native/mcp-bridge/src',
  'native/browser-host/src',
  'native/ios-device/src',
  'apps/browser-extension',
  'apps/android/app/src/main',
  'apps/android/yuyu-kit/src/main',
  'apps/harmonyos/AppScope/resources',
  'apps/harmonyos/entry/src/main',
  'apps/harmonyos/yuyu_kit/src/main',
  'apps/ios/YuyuCode',
  'apps/ios/YuyuWidgets',
  'apps/ios/YuyuShare',
  'apps/ios/YuyuNotifications',
  'apps/ios/Packages/YuyuKit/Sources',
  'electron-builder.yml',
  'package.json',
]
const SKIP =
  /(\.test\.|\.spec\.|__tests__\/|\/tests?\/|_test\.go$|\/testdata\/|\.md$|^tools\/yuyu\/|CHANGELOG|\/\.github\/)/
// Start a subdomain only at the beginning of a label. Retrying at every byte of an
// embedded font or image makes scanning production bundles quadratic.
const PATTERN =
  /(?:(?<![a-z0-9-])(?:[a-z0-9-]+\.)+)?kettu\.(?:sh|page)\b|KettuAI\/[\w-]+(?:\.[\w-]+)*/gi
const OUT_FILES = /\.(?:c?js|mjs|html|json|css|ya?ml|sh|plist|txt)$/

function isText(buffer) {
  return !buffer.subarray(0, 8000).includes(0)
}

// Kept intact so third-party plugins written against @kettuai/plugin-api keep working.
const ALLOWED_PLUGIN_API_PKG = /@kettuai\/plugin-api(?![\w.-])/g

/** The matches in one file and how often each comes. */
function matches(text, counts = {}) {
  for (const [match] of text.replace(ALLOWED_PLUGIN_API_PKG, '').matchAll(PATTERN)) {
    const key = match.toLowerCase()
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

// What ships as text is checked before comparing the remaining addresses with the
// baseline. A baseline refresh must never approve a new command, file name or label.
const COMMAND =
  /(?<![\w./:@$-])(?:kettu\s+(?:[a-z][\w-]*|--?[\w-]+)|kettu-relay\s+(?:link|key|version|help|--?[\w-]+))\b/
const EXECUTABLE =
  /(?:\b(?:exec(?:File)?|spawn)(?:Sync)?\(\s*|\b\w*[Cc]ommand\s*[:=][^;\n]*?|\b(?:copyText|writeText|AnnotatedString)\(\s*)["'`]kettu["'`]/
// The server name in a copied connection example is independent of settings.mcp.kettu.
const MCP_ALIAS = /\bmcpServers["']?\s*:\s*\{\s*["']?kettu["']?\s*:/
const FILE_NAME =
  /\bkettu[-_](?:report|ssh-audit|archive|screenshot|recording|diagnostics?)\b|\bkettu[-_][^"'`\n]*?\.(?:zip|jsonl|png|jpe?g|webp|mp4|webm|mov|csv)\b/i
// These helpers have their own release channel and macOS grants. Their plugin IDs and
// kettu-native-plugin-* signatures are still shared with upstream.
const NATIVE_PLUGIN =
  /\bkettu-(?:island|remote-desktop)\b|\bsh\.kettu\.remote-desktop\.helper\b|\b5PY8L3B2PV\b|\bKettuAI\s+(?:·\s*Team|Release Signing Key)\b/i
const OLD_PUBLISHER = /["']?\bpublisher["']?\s*:\s*["']@?kettu-labs["']/
const PRIVATE_PLUGIN_CHANNEL =
  /\bPLUGINS_(?:GITHUB_)?RELEASES_URL\s*=\s*RELEASES_URL\b|github\.com\/yuyu-works\/yuyu-code\/releases\/download\/(?:dynamic-island|remote-desktop)-/
const DIRECT =
  /copyText|writeText|setPrimaryClip|verbatim:|clipboard|pasteboard|clipData|annotatedString|manualCommand|defaultFilename/i
const LABEL = /\b(?:publisher|displayName|title|text|label|name)\s*[:=]|\bText\(\s*"/i
const UI = /^(?:apps\/(?:android|ios|harmonyos|browser-extension)\/|src\/renderer\/)|\.html$/
const VALUE =
  /(?:\.xcstrings|\/YuyuStrings\.kt|\/strings\.xml|Strings\.ets|\/element\/string\.json)$/

// Kettu as a word of its own, as WORD in src/shared/yuyu/brand-text.ts finds it: not a header name
// such as X-Kettu-Key.
const KETTU_WORD = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z])/

// What the app writes in its code, such as errors, tool results and the prompts a thread shows,
// takes PRODUCT_NAME, since no catalog brands it. Left out are logs, the files whose text is
// branded as it leaves (the daemon's command line, the guide, the tools' descriptions and the
// artifact types) and those that name Kettu otherwise: its installers' files, the comments in the
// script for Pi and the test servers.
const CODE = /^src\/(?!daemon\/|shared\/(?:locales|yuyu)\/).*\.tsx?$/
const BRANDED =
  /\/(?:guide\/\w+|artifacts\/(?:service|types\/\w+)|report-tool|tool-gateway|(?:\w+-)?tools|update-cache|storage-cleanup|pi\/extension|testing\/[\w-]+)\.ts$/
const LOGGED = /\blog(?:ger)?\b|\bwarn\(|\bignored\(|\bdiagnostics\b|\bconsole\./

/** Whether the line at `i` has a text of the app's own that says Kettu. */
function saysKettu(file, line, lines, i) {
  if (!CODE.test(file) || BRANDED.test(file)) return false
  if (!KETTU_WORD.test(line.replace(/\s\/\/.*$|\{?\/\*.*?\*\/\}?/g, ''))) return false
  return !LOGGED.test(lines.slice(Math.max(0, i - 2), i + 1).join('\n'))
}

function displaysBrand(file, line) {
  if (OLD_PUBLISHER.test(line)) return true
  if (!/\bKettu\b/.test(line)) return false
  if (VALUE.test(file) || /<title>[^<]*\bKettu\b/.test(line)) return true
  if (DIRECT.test(line) && /(?:verbatim:|[=(])\s*["'`][^"`]*\bKettu\b/.test(line)) return true
  // Channel notices, document metadata and token names bypass the UI catalogs.
  if (file.startsWith('src/agent-host/bots/') && /(?:open|approval in) Kettu\b/i.test(line))
    return true
  // Webhook entries' sign-in error and the answers their callers get, and the error Bot settings
  // show when the app's MCP server is off for the agent.
  if (
    file.startsWith('src/agent-host/bots/') &&
    (/\bSign in to a Kettu account\b|\bKettu MCP server\b/.test(line) ||
      /\brefuse\([^)]*/.exec(line)?.[0].match(KETTU_WORD))
  )
    return true
  if (
    file.startsWith('src/agent-host/artifacts/types/') &&
    /\b(?:creator|author)\s*[:=]\s*["'`]Kettu\b/.test(line)
  )
    return true
  if (/[?&]name=Kettu\b/.test(line)) return true
  // Texts people read in settings and in files Yuyu Code writes: the errors of the sealed backups
  // and the terminal MCP, the memory index's header and the note on an imported entry it cut.
  if (
    /\bKettu cannot (?:keep a sealed backup|open its sealed backups)\b|\bsame file through Kettu\b|\bKettu writes this list\b|\bfit Kettu's memory\b/.test(
      line,
    )
  )
    return true
  // The native helpers' messages and folders, which no catalog brands. Their code names Kettu
  // otherwise only in header names, which KETTU_WORD leaves out.
  if (/^native\/.*\.rs$/.test(file) && KETTU_WORD.test(line.replace(/\s\/\/.*$/, ''))) return true
  if (!UI.test(file)) return false
  if (
    /["'`]Kettu["'`]|©[^"'`]*\bKettu\b|>[^<>{}]*\bKettu\b[^<>{}]*<|>\s*Kettu\s*$|^\s*Kettu\s*$|\/Kettu"|Kettu (?:recording|screenshot)\b/.test(
      line,
    )
  )
    return true
  const label = LABEL.exec(line)
  return label !== null && /["'`][^"`\n]*\bKettu\b/.test(line.slice(label.index))
}

// Animated wordmarks can split Kettu across styled Text/Span nodes, JSX spans or letter lists.
const SPLIT_WORDMARK = /\bkettu(?:ai)?\b/i
const NATIVE_UI = /\.(?:ets|kt|swift)$/
const MARKUP_UI = /\.(?:tsx|jsx|html)$/
const LITERAL_LIST_UI = /\.(?:ets|kt|swift|tsx?|jsx?|html)$/
const NATIVE_TEXT_ARG = /^\s*(?:(?:text\s*=|verbatim\s*:)\s*)?(["'`])([a-zA-Z]{1,4})\1\s*(?:,|$)/
const LITERAL_LIST = /(["'`])[a-zA-Z]{1,4}\1(?:\s*,\s*(["'`])[a-zA-Z]{1,4}\2)+/g
const LITERAL_ITEM = /(["'`])([a-zA-Z]{1,4})\1/g

function isStringStart(text, i) {
  const ch = text[i]
  if (ch === '"' || ch === '`') return true
  return ch === "'" && !(i > 0 && /[a-zA-Z]/.test(text[i - 1]))
}

function skipString(text, start) {
  const quote = text[start]
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    if (quote !== '`' && ch === '\n') return i
    i++
  }
  return i
}

/** Replace comments with spaces while preserving newlines and string literals. */
function stripComments(text, isMarkup) {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (isStringStart(text, i)) {
      const end = skipString(text, i)
      out += text.slice(i, end)
      i = end
      continue
    }
    if (isMarkup && text[i] === '{') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j++
      if (text[j] === '/' && text[j + 1] === '*') {
        let k = j + 2
        while (k < text.length && !(text[k] === '*' && text[k + 1] === '/')) k++
        if (k < text.length) {
          k += 2
          while (k < text.length && /\s/.test(text[k])) k++
          if (text[k] === '}') {
            for (let p = i; p <= k; p++) out += text[p] === '\n' ? '\n' : ' '
            i = k + 1
            continue
          }
        }
      }
    }
    if (isMarkup && text.startsWith('<!--', i)) {
      let k = i + 4
      while (k < text.length && !text.startsWith('-->', k)) k++
      const end = k < text.length ? k + 3 : text.length
      for (let p = i; p < end; p++) out += text[p] === '\n' ? '\n' : ' '
      i = end
      continue
    }
    if (text[i] === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      out += '  '
      i += 2
      while (i < text.length) {
        if (text[i] === '*' && text[i + 1] === '/') {
          out += '  '
          i += 2
          break
        }
        out += text[i] === '\n' ? '\n' : ' '
        i++
      }
      continue
    }
    out += text[i]
    i++
  }
  return out
}

function skipBalanced(text, start, open, close) {
  if (text[start] !== open) return -1
  let depth = 0
  let i = start
  while (i < text.length) {
    if (isStringStart(text, i)) {
      i = skipString(text, i)
      continue
    }
    if (text[i] === open) depth++
    else if (text[i] === close) {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return -1
}

function lineNumber(text, index) {
  let line = 1
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

function readNativeGlyph(text, pos) {
  const re = /(?:Text|Span)\s*\(/y
  re.lastIndex = pos
  const match = re.exec(text)
  if (!match) return null
  if (pos > 0 && /[\w$]/.test(text[pos - 1])) return null
  const openParen = pos + match[0].length - 1
  const endParen = skipBalanced(text, openParen, '(', ')')
  if (endParen < 0) return null
  const arg = NATIVE_TEXT_ARG.exec(text.slice(openParen + 1, endParen - 1))
  if (!arg) return null
  return { text: arg[2], index: pos, end: endParen }
}

function skipNativeModifiers(text, pos) {
  let i = pos
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (text[i] === ';' || text[i] === '+') {
      i++
      continue
    }
    if (text[i] === '.') {
      i++
      while (i < text.length && /\s/.test(text[i])) i++
      const identStart = i
      while (i < text.length && /[\w$]/.test(text[i])) i++
      if (i === identStart) break
      while (i < text.length && /\s/.test(text[i])) i++
      if (text[i] === '(') {
        const after = skipBalanced(text, i, '(', ')')
        if (after < 0) break
        i = after
        while (i < text.length && /\s/.test(text[i])) i++
      }
      if (text[i] === '{') {
        const after = skipBalanced(text, i, '{', '}')
        if (after < 0) break
        i = after
      }
      continue
    }
    break
  }
  return i
}

function findNativeSplitWordmarks(file, cleaned, errors) {
  const callRe = /(?<![\w$])(?:Text|Span)\s*\(/g
  let match
  while ((match = callRe.exec(cleaned)) !== null) {
    const first = readNativeGlyph(cleaned, match.index)
    if (!first) continue
    const run = [first]
    let end = first.end
    for (;;) {
      const nextPos = skipNativeModifiers(cleaned, end)
      const next = readNativeGlyph(cleaned, nextPos)
      if (!next) break
      run.push(next)
      end = next.end
    }
    callRe.lastIndex = end
    if (run.length >= 2 && SPLIT_WORDMARK.test(run.map((part) => part.text).join(''))) {
      errors.push(`${file}:${lineNumber(cleaned, run[0].index)}: Kettu split across text nodes`)
    }
  }
}

function readSpanGlyph(text, pos) {
  const openRe = /<((?:motion\.)?span)(?=[\s>])/iy
  openRe.lastIndex = pos
  const open = openRe.exec(text)
  if (!open) return null
  const tag = open[1]
  let i = pos + open[0].length
  while (i < text.length) {
    if (isStringStart(text, i)) {
      i = skipString(text, i)
      continue
    }
    if (text[i] === '{') {
      const after = skipBalanced(text, i, '{', '}')
      if (after < 0) return null
      i = after
      continue
    }
    if (text[i] === '/' && text[i + 1] === '>') return null
    if (text[i] === '>') {
      i++
      break
    }
    i++
  }
  if (i >= text.length) return null
  const bodyRe =
    /\s*(?:([a-zA-Z]{1,4})|\{\s*(["'`])([a-zA-Z]{1,4})\2\s*\})\s*<\/((?:motion\.)?span)\s*>/iy
  bodyRe.lastIndex = i
  const body = bodyRe.exec(text)
  if (!body || body[4].toLowerCase() !== tag.toLowerCase()) return null
  return { text: body[1] ?? body[3], index: pos, end: bodyRe.lastIndex }
}

function findMarkupSplitWordmarks(file, cleaned, errors) {
  const spanRe = /<(?:motion\.)?span(?=[\s>])/gi
  let match
  while ((match = spanRe.exec(cleaned)) !== null) {
    const first = readSpanGlyph(cleaned, match.index)
    if (!first) continue
    const run = [first]
    let end = first.end
    for (;;) {
      let nextPos = end
      while (nextPos < cleaned.length && /\s/.test(cleaned[nextPos])) nextPos++
      const next = readSpanGlyph(cleaned, nextPos)
      if (!next) break
      run.push(next)
      end = next.end
    }
    spanRe.lastIndex = end
    if (run.length >= 2 && SPLIT_WORDMARK.test(run.map((part) => part.text).join(''))) {
      errors.push(`${file}:${lineNumber(cleaned, run[0].index)}: Kettu split across text nodes`)
    }
  }
}

function findSplitLiteralLists(file, cleaned, errors) {
  for (const match of cleaned.matchAll(LITERAL_LIST)) {
    const joined = [...match[0].matchAll(LITERAL_ITEM)].map((item) => item[2]).join('')
    if (SPLIT_WORDMARK.test(joined)) {
      errors.push(`${file}:${lineNumber(cleaned, match.index)}: Kettu split across text nodes`)
    }
  }
}

function checkSplitWordmarks(file, text, errors) {
  if (!UI.test(file)) return
  const isNative = NATIVE_UI.test(file)
  const isMarkup = MARKUP_UI.test(file)
  const isLiteralList = LITERAL_LIST_UI.test(file)
  if (!isNative && !isMarkup && !isLiteralList) return
  const cleaned = stripComments(text, isMarkup)
  if (isNative) findNativeSplitWordmarks(file, cleaned, errors)
  if (isMarkup) findMarkupSplitWordmarks(file, cleaned, errors)
  if (isLiteralList) findSplitLiteralLists(file, cleaned, errors)
}

// Own catalogs (`yuyu.json`, `HostMessages.json`, `HostMessageTable.ts`) are never branded at load
// time, so standalone `Kettu`/`kettu` in any value would show verbatim to users.
const OWN_CATALOG_JSON = /^(?:src\/shared\/locales\/[^/]+\/yuyu\.json|.*\/HostMessages\.json)$/
const OWN_CATALOG_TS = /(?:^|\/)HostMessageTable\.ts$/
const OWN_CATALOG_KETTU = /(?<![\w/\\@#.-])kettu(?![\w/\\]|-[A-Za-z]|\.[A-Za-z])/i

function walkCatalogValues(value, path, file, errors) {
  if (typeof value === 'string') {
    const cleaned = withoutAllowRules(file, value)
    if (OWN_CATALOG_KETTU.test(cleaned)) {
      errors.push(`${file}: ${path || '(root)'} names Kettu: ${value.slice(0, 120)}`)
    }
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      walkCatalogValues(value[i], `${path}[${i}]`, file, errors)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      walkCatalogValues(v, path ? `${path}.${k}` : k, file, errors)
    }
  }
}

export function checkOwnCatalog(file, text, errors) {
  if (
    !file.endsWith('/yuyu.json') &&
    !file.endsWith('/HostMessages.json') &&
    !file.endsWith('/HostMessageTable.ts')
  ) {
    return false
  }
  if (OWN_CATALOG_JSON.test(file)) {
    const parsed = JSON.parse(text)
    walkCatalogValues(parsed, '', file, errors)
    return true
  }
  if (OWN_CATALOG_TS.test(file)) {
    if (!/kettu|\\[ux]/i.test(text)) return true
    const cleaned = stripCodeComments(text, false, true)
    if (!/kettu|\\[ux]/i.test(cleaned)) return true
    const entryRe =
      /(\b(?:en|zh)\s*:\s*)(?:"((?:\\[\s\S]|[^"\\\n])*)"|'((?:\\[\s\S]|[^'\\\n])*)'|`((?:\\[\s\S]|[^`\\])*)`)/g
    for (const match of cleaned.matchAll(entryRe)) {
      const raw = match[2] ?? match[3] ?? match[4] ?? ''
      if (!/kettu|\\[ux]/i.test(raw)) continue
      const value = decodeJsString(raw)
      const cleanedVal = withoutAllowRules(file, value)
      if (!OWN_CATALOG_KETTU.test(cleanedVal)) continue
      const valueStart = match.index + match[1].length
      let hitOffset = valueStart
      if (match[4] !== undefined && raw.includes('\n')) {
        const rawHit = raw.search(OWN_CATALOG_KETTU)
        if (rawHit >= 0) hitOffset = valueStart + 1 + rawHit
      }
      errors.push(
        `${file}:${lineNumber(cleaned, hitOffset)}: HostMessageTable value names Kettu: ${value.slice(0, 120)}`,
      )
    }
    return true
  }
  return false
}

// Mobile full-sentence string literals across Swift, Kotlin, ArkTS and TypeScript.
// Excludes comments, imports, logs, type names, generated string tables, demo/gallery fixtures,
// and iOS/Android localization keys that already have English overrides in their catalogs.
const MOBILE_SOURCE = /^apps\/(?:ios|android|harmonyos)\/.*\.(?:swift|kt|ets|ts)$/
const MOBILE_CATALOG_FILE = /(?:\/YuyuStrings\.kt$|Strings\.ets$|\/HostMessageTable\.ts$)/
const DEMO_OR_GALLERY =
  /(?:Gallery\.(?:swift|kt|ets)$|Fixtures\.swift$|FixtureChannel\w*\.kt$|DemoHostResponder\.ts$|Examples\.(?:swift|kt|ets|ts)$)/
const MOBILE_KETTU_WORD = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z]|\.[A-Za-z])/
const IMMEDIATE_DIRECT =
  /(?:copyText|writeText|setPrimaryClip|clipboard|pasteboard|clipData|annotatedString|manualCommand|defaultFilename)\s*(?:\([^)]*|[=:])\s*$|verbatim\s*:\s*$/i
// Case-sensitive logger call sites only (never property accesses such as `error.message` or
// `info.title`). A literal is exempted as a log only when it lies inside the call's parentheses.
const MOBILE_LOG_CALL =
  /(?:\b(?:hilog|console|Timber)\.\w+|\bLog\.(?:[dvieaw]|wtf)|\b(?:[A-Za-z_]\w*[Ll]og(?:ger)?|logger|log)\.(?:debug|info|warn|warning|error|notice|fault|trace|log|verbose|critical|fatal|wtf|[diwev])|\b(?:os_log|NSLog|println|print|debugPrint))\s*\(/g

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'typeof',
  'in',
  'of',
  'delete',
  'void',
  'throw',
  'new',
  'do',
  'else',
  'await',
  'yield',
  'instanceof',
])

function isIdentCharCode(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  )
}

/** Whether `/` at `slashIndex` can open a JS/TS regex literal (not division or `a.in / 2`). */
function isRegexStart(text, slashIndex) {
  let prev = slashIndex - 1
  while (prev >= 0 && (text[prev] === ' ' || text[prev] === '\t' || text[prev] === '\r')) prev--
  if (prev < 0) return true
  const p = text[prev]
  if ('(=[,:!&|?;{}\n'.includes(p)) return true
  if (!isIdentCharCode(text.charCodeAt(prev))) return false
  let start = prev
  while (start > 0 && isIdentCharCode(text.charCodeAt(start - 1))) start--
  if (!REGEX_PREFIX_KEYWORDS.has(text.slice(start, prev + 1))) return false
  let beforeWord = start - 1
  while (
    beforeWord >= 0 &&
    (text[beforeWord] === ' ' ||
      text[beforeWord] === '\t' ||
      text[beforeWord] === '\r' ||
      text[beforeWord] === '\n')
  ) {
    beforeWord--
  }
  return !(beforeWord >= 0 && text[beforeWord] === '.')
}

/** If a regex literal starts at `slashIndex`, return the index after its closing `/`; else -1. */
function skipRegexLiteral(text, slashIndex) {
  if (text[slashIndex] !== '/' || text[slashIndex + 1] === '/' || text[slashIndex + 1] === '*') {
    return -1
  }
  if (!isRegexStart(text, slashIndex)) return -1
  let j = slashIndex + 1
  let inClass = false
  while (j < text.length && text[j] !== '\n') {
    if (text[j] === '\\') {
      if (j + 1 < text.length && text[j + 1] === '\n') return -1
      j += 2
      continue
    }
    if (text[j] === '[') inClass = true
    else if (text[j] === ']') inClass = false
    else if (text[j] === '/' && !inClass) return j + 1
    j++
  }
  return -1
}

function decodeJsString(raw) {
  return raw.replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g,
    (_, uBrace, u4, x2, ch) => {
      if (uBrace) return String.fromCodePoint(parseInt(uBrace, 16))
      if (u4) return String.fromCharCode(parseInt(u4, 16))
      if (x2) return String.fromCharCode(parseInt(x2, 16))
      if (ch === 'n') return '\n'
      if (ch === 'r') return '\r'
      if (ch === 't') return '\t'
      if (ch === '\n') return ''
      return ch
    },
  )
}

/** Skip a TS/ArkTS template literal starting at `start` (including nested `${...}` expressions). */
function skipTsTemplate(text, start) {
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '$' && text[i + 1] === '{') {
      i += 2
      let depth = 1
      while (i < text.length && depth > 0) {
        const c = text[i]
        if (c === '/') {
          const afterRe = skipRegexLiteral(text, i)
          if (afterRe > i) {
            i = afterRe
            continue
          }
        }
        if (c === '"' || c === "'") {
          i = skipString(text, i)
          continue
        }
        if (c === '`') {
          i = skipTsTemplate(text, i)
          continue
        }
        if (c === '{') depth++
        else if (c === '}') depth--
        i++
      }
      continue
    }
    if (ch === '`') return i + 1
    i++
  }
  return i
}

/** Balanced `(start, end)` ranges of actual log calls in comment-stripped source. */
function findLogCallRanges(cleaned, isSwift, isTs = false) {
  const ranges = []
  MOBILE_LOG_CALL.lastIndex = 0
  let match
  while ((match = MOBILE_LOG_CALL.exec(cleaned)) !== null) {
    const openParen = match.index + match[0].length - 1
    const end = skipBalancedCall(cleaned, openParen, isSwift, isTs)
    if (end > openParen) ranges.push([openParen, end])
  }
  return ranges
}

function skipBalancedCall(text, openParen, isSwift, isTs = false) {
  let depth = 0
  let i = openParen
  while (i < text.length) {
    const ch = text[i]
    if (isTs && ch === '/') {
      const afterRe = skipRegexLiteral(text, i)
      if (afterRe > i) {
        i = afterRe
        continue
      }
    }
    if (isTs && ch === '`') {
      i = skipTsTemplate(text, i)
      continue
    }
    if (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
      i += 3
      while (i < text.length && !(text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"')) {
        if (isSwift && text[i] === '\\' && text[i + 1] === '(') {
          i = skipBalancedCall(text, i + 1, true)
          continue
        }
        if (text[i] === '\\' && isSwift) {
          i += 2
          continue
        }
        i++
      }
      i += 3
      continue
    }
    if (
      ch === '"' ||
      (!isSwift &&
        (ch === '`' || (ch === "'" && (isTs || !(i > 0 && /[a-zA-Z]/.test(text[i - 1]))))))
    ) {
      if (isSwift) {
        i++
        while (i < text.length) {
          if (text[i] === '\\' && text[i + 1] === '(') {
            i = skipBalancedCall(text, i + 1, true)
            continue
          }
          if (text[i] === '\\') {
            i += 2
            continue
          }
          const c = text[i++]
          if (c === '"' || c === '\n') break
        }
        continue
      }
      i = skipString(text, i)
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return text.length
}

function insideRanges(pos, ranges) {
  for (const [start, end] of ranges) {
    if (pos >= start && pos < end) return true
  }
  return false
}

/** Extract single-line `"..."` and multiline `"""..."""` Kotlin string literals with offsets. */
function extractKotlinLiterals(cleaned) {
  const lastKettu = cleaned.lastIndexOf('Kettu')
  if (lastKettu === -1) return []
  const results = []
  let i = 0
  let line = 1
  while (i < cleaned.length) {
    const nextQuote = cleaned.indexOf('"', i)
    if (nextQuote === -1 || nextQuote > lastKettu) break
    for (let p = i; p < nextQuote; p++) if (cleaned.charCodeAt(p) === 10) line++
    i = nextQuote
    const start = i
    const startLine = line
    if (cleaned[i + 1] === '"' && cleaned[i + 2] === '"') {
      i += 3
      const bodyStart = i
      while (
        i < cleaned.length &&
        !(cleaned[i] === '"' && cleaned[i + 1] === '"' && cleaned[i + 2] === '"')
      ) {
        if (cleaned.charCodeAt(i) === 10) line++
        i++
      }
      const value = cleaned.slice(bodyStart, i)
      if (i < cleaned.length) i += 3
      results.push({ value, line: startLine, start, multiline: true })
      continue
    }
    i++
    const bodyStart = i
    while (i < cleaned.length) {
      if (cleaned[i] === '\\') {
        i += 2
        continue
      }
      if (cleaned[i] === '"') {
        const value = cleaned.slice(bodyStart, i)
        i++
        results.push({ value, line: startLine, start, multiline: false })
        break
      }
      if (cleaned.charCodeAt(i) === 10) {
        line++
        i++
        break
      }
      i++
    }
  }
  return results
}

function normalizeSwiftKey(key) {
  return key
    .replace(/%(@|lld|ld|d)/g, '%@')
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
}

const COMMENT_OR_STRING_OTHER =
  /("""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\/[^\n]*|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\//g

/** Strip JS/TS/ArkTS comments to spaces while preserving newlines, strings, templates, and regexes. */
function stripTsComments(text) {
  const chunks = []
  let segStart = 0
  let i = 0

  const skipTemplate = () => {
    i++
    while (i < text.length) {
      const ch = text[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '$' && text[i + 1] === '{') {
        i += 2
        skipTemplateExpr()
        continue
      }
      if (ch === '`') {
        i++
        return
      }
      i++
    }
  }

  const skipTemplateExpr = () => {
    let depth = 1
    while (i < text.length && depth > 0) {
      const ch = text[i]
      if (ch === '/' && text[i + 1] === '/') {
        chunks.push(text.slice(segStart, i))
        const nl = text.indexOf('\n', i + 2)
        const end = nl === -1 ? text.length : nl
        chunks.push(' '.repeat(end - i))
        i = end
        segStart = i
        continue
      }
      if (ch === '/' && text[i + 1] === '*') {
        chunks.push(text.slice(segStart, i))
        const close = text.indexOf('*/', i + 2)
        const end = close === -1 ? text.length : close + 2
        chunks.push(text.slice(i, end).replace(/[^\n]/g, ' '))
        i = end
        segStart = i
        continue
      }
      if (ch === '/') {
        const afterRe = skipRegexLiteral(text, i)
        if (afterRe > i) {
          i = afterRe
          continue
        }
      }
      if (ch === '"' || ch === "'") {
        i = skipString(text, i)
        continue
      }
      if (ch === '`') {
        skipTemplate()
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') depth--
      i++
    }
  }

  const tokenRe = /\/\/|\/\*|["'`/]/g
  while (i < text.length) {
    tokenRe.lastIndex = i
    const tok = tokenRe.exec(text)
    if (!tok) break
    i = tok.index
    const ch = text[i]
    if (ch === '/' && text[i + 1] === '/') {
      chunks.push(text.slice(segStart, i))
      const nl = text.indexOf('\n', i + 2)
      const end = nl === -1 ? text.length : nl
      chunks.push(' '.repeat(end - i))
      i = end
      segStart = i
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      chunks.push(text.slice(segStart, i))
      const close = text.indexOf('*/', i + 2)
      const end = close === -1 ? text.length : close + 2
      chunks.push(text.slice(i, end).replace(/[^\n]/g, ' '))
      i = end
      segStart = i
      continue
    }
    if (ch === '/') {
      const afterRe = skipRegexLiteral(text, i)
      if (afterRe > i) {
        i = afterRe
        continue
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      i = skipString(text, i)
      continue
    }
    if (ch === '`') {
      skipTemplate()
      continue
    }
    i++
  }
  chunks.push(text.slice(segStart))
  return chunks.join('')
}

/** Replace comments with spaces while keeping line numbers and handling Swift `\(...)` or TS/ArkTS regexes. */
function stripCodeComments(text, isSwift, isTs = false) {
  if (!text.includes('//') && !text.includes('/*')) return text
  if (isTs) return stripTsComments(text)
  if (!isSwift) {
    return text.replace(COMMENT_OR_STRING_OTHER, (match, str) =>
      str !== undefined ? str : match.replace(/[^\n]/g, ' '),
    )
  }
  const chunks = []
  let segStart = 0
  let i = 0

  const skipSwiftString = () => {
    if (text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
      i += 3
      while (i < text.length) {
        if (text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
          i += 3
          return
        }
        if (text[i] === '\\' && text[i + 1] === '(') {
          skipSwiftInterpolation()
          continue
        }
        if (text[i] === '\\') {
          i += 2
          continue
        }
        i++
      }
      return
    }
    i++
    while (i < text.length) {
      if (text[i] === '\\' && text[i + 1] === '(') {
        skipSwiftInterpolation()
        continue
      }
      if (text[i] === '\\') {
        i += 2
        continue
      }
      const ch = text[i++]
      if (ch === '"' || ch === '\n') return
    }
  }

  const skipSwiftInterpolation = () => {
    i += 2
    let depth = 1
    while (i < text.length && depth > 0) {
      if (text[i] === '"') {
        skipSwiftString()
        continue
      }
      const ch = text[i++]
      if (ch === '(') depth++
      else if (ch === ')') depth--
    }
  }

  const swiftTok = /\/\/|\/\*|"/g
  while (i < text.length) {
    swiftTok.lastIndex = i
    const tok = swiftTok.exec(text)
    if (!tok) break
    i = tok.index
    if (text[i] === '"') {
      skipSwiftString()
      continue
    }
    if (text[i] === '/' && text[i + 1] === '/') {
      chunks.push(text.slice(segStart, i))
      const nl = text.indexOf('\n', i + 2)
      const end = nl === -1 ? text.length : nl
      chunks.push(' '.repeat(end - i))
      i = end
      segStart = i
      continue
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      chunks.push(text.slice(segStart, i))
      const close = text.indexOf('*/', i + 2)
      const end = close === -1 ? text.length : close + 2
      chunks.push(text.slice(i, end).replace(/[^\n]/g, ' '))
      i = end
      segStart = i
      continue
    }
    i++
  }
  chunks.push(text.slice(segStart))
  return chunks.join('')
}

/** Locate the source line of the first unallowed `Kettu` match across literal segments. */
function findHitLine(segments, file, fallbackLine) {
  for (const seg of segments) {
    const allowed = withoutAllowRules(file, seg.text)
    const idx = allowed.search(MOBILE_KETTU_WORD)
    if (idx < 0) continue
    if (allowed.length === seg.text.length) {
      return seg.line + seg.text.slice(0, idx).split('\n').length - 1
    }
    const segLines = seg.text.split('\n')
    for (let k = 0; k < segLines.length; k++) {
      if (MOBILE_KETTU_WORD.test(withoutAllowRules(file, segLines[k]))) {
        return seg.line + k
      }
    }
    return seg.line + allowed.slice(0, idx).split('\n').length - 1
  }
  return fallbackLine
}

function extractSwiftLiterals(cleaned) {
  const results = []
  let i = 0
  let line = 1

  const readString = () => {
    const startLine = line
    const start = i
    const triple = cleaned[i + 1] === '"' && cleaned[i + 2] === '"'
    i += triple ? 3 : 1
    let segStart = i
    let segLine = line
    const rawParts = []
    const normParts = []
    const segments = []
    const nested = []
    const pushSeg = (end) => {
      if (end > segStart) {
        const seg = cleaned.slice(segStart, end)
        rawParts.push(seg)
        normParts.push(seg)
        segments.push({ text: seg, line: segLine })
      }
    }
    while (i < cleaned.length) {
      if (triple && cleaned[i] === '"' && cleaned[i + 1] === '"' && cleaned[i + 2] === '"') {
        pushSeg(i)
        i += 3
        break
      }
      const ch = cleaned[i]
      if (!triple && ch === '\n') {
        pushSeg(i)
        line++
        i++
        break
      }
      if (ch === '\\') {
        pushSeg(i)
        if (cleaned[i + 1] === '(') {
          i += 2
          let depth = 1
          while (i < cleaned.length && depth > 0) {
            const c = cleaned[i]
            if (c === '\n') {
              line++
              i++
              continue
            }
            if (c === '"') {
              nested.push(readString())
              continue
            }
            if (c === '(') depth++
            else if (c === ')') depth--
            i++
          }
          rawParts.push('\\(...)')
          normParts.push('%@')
          segStart = i
          segLine = line
          continue
        }
        const next = cleaned[i + 1] ?? ''
        if (next === '\n') line++
        rawParts.push('\\' + next)
        if (next === '"') normParts.push('"')
        else if (next === 'n') normParts.push('\n')
        else if (next === 't') normParts.push('\t')
        else if (next === '\\') normParts.push('\\')
        else normParts.push('\\' + next)
        i += 2
        segStart = i
        segLine = line
        continue
      }
      if (!triple && ch === '"') {
        pushSeg(i)
        i++
        break
      }
      if (ch === '\n') line++
      i++
    }
    return {
      raw: rawParts.join(''),
      normalized: normParts.join(''),
      line: startLine,
      start,
      multiline: triple && line > startLine,
      segments,
      nested,
    }
  }

  const lastKettu = cleaned.lastIndexOf('Kettu')
  if (lastKettu === -1) return []
  while (i < cleaned.length) {
    const nextQuote = cleaned.indexOf('"', i)
    if (nextQuote === -1 || nextQuote > lastKettu) break
    for (let p = i; p < nextQuote; p++) if (cleaned.charCodeAt(p) === 10) line++
    i = nextQuote
    results.push(readString())
  }
  return results
}

/** Extract single-line quotes and multiline backtick templates from comment-stripped TS/ArkTS. */
function extractTsLiterals(cleaned) {
  const lastKettu = cleaned.lastIndexOf('Kettu')
  if (lastKettu === -1) return []
  const results = []
  let i = 0
  let line = 1

  const advanceLine = (from, to) => {
    for (let p = from; p < to; p++) if (cleaned.charCodeAt(p) === 10) line++
  }

  const readQuoted = (quote) => {
    const start = i
    const startLine = line
    i++
    const bodyStart = i
    while (i < cleaned.length) {
      const ch = cleaned[i]
      if (ch === '\\') {
        if (i + 1 < cleaned.length && cleaned.charCodeAt(i + 1) === 10) line++
        i += 2
        continue
      }
      if (ch === quote) {
        const value = cleaned.slice(bodyStart, i)
        i++
        results.push({
          raw: value,
          line: startLine,
          start,
          multiline: false,
          segments: [{ text: value, line: startLine }],
        })
        return
      }
      if (cleaned.charCodeAt(i) === 10) {
        line++
        i++
        return
      }
      i++
    }
  }

  const readTemplate = () => {
    const start = i
    const startLine = line
    i++
    let segStart = i
    let segLine = line
    const rawParts = []
    const segments = []
    const pushSeg = (end) => {
      if (end > segStart) {
        const seg = cleaned.slice(segStart, end)
        rawParts.push(seg)
        segments.push({ text: seg, line: segLine })
      }
    }
    while (i < cleaned.length) {
      const ch = cleaned[i]
      if (ch === '\\') {
        if (i + 1 < cleaned.length && cleaned.charCodeAt(i + 1) === 10) line++
        i += 2
        continue
      }
      if (ch === '$' && cleaned[i + 1] === '{') {
        pushSeg(i)
        i += 2
        scanTemplateExpr()
        rawParts.push('${...}')
        segStart = i
        segLine = line
        continue
      }
      if (ch === '`') {
        pushSeg(i)
        i++
        results.push({
          raw: rawParts.join(''),
          line: startLine,
          start,
          multiline: line > startLine,
          segments,
        })
        return
      }
      if (cleaned.charCodeAt(i) === 10) line++
      i++
    }
  }

  const scanTemplateExpr = () => {
    let depth = 1
    while (i < cleaned.length && depth > 0) {
      const ch = cleaned[i]
      if (ch === '/') {
        const afterRe = skipRegexLiteral(cleaned, i)
        if (afterRe > i) {
          i = afterRe
          continue
        }
      }
      if (ch === '"' || ch === "'") {
        readQuoted(ch)
        continue
      }
      if (ch === '`') {
        readTemplate()
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (cleaned.charCodeAt(i) === 10) line++
      i++
    }
  }

  const tokenRe = /["'`/]/g
  while (i < cleaned.length) {
    tokenRe.lastIndex = i
    const tok = tokenRe.exec(cleaned)
    if (!tok || tok.index > lastKettu) break
    advanceLine(i, tok.index)
    i = tok.index
    const ch = cleaned[i]
    if (ch === '/') {
      const afterRe = skipRegexLiteral(cleaned, i)
      if (afterRe > i) {
        i = afterRe
        continue
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      readQuoted(ch)
      continue
    }
    if (ch === '`') {
      readTemplate()
      continue
    }
    i++
  }
  return results
}

export function checkMobileLiterals(file, text, keys, errors) {
  if (
    !file.startsWith('apps/') ||
    !MOBILE_SOURCE.test(file) ||
    MOBILE_CATALOG_FILE.test(file) ||
    DEMO_OR_GALLERY.test(file)
  ) {
    return
  }
  const firstKettu = text.indexOf('Kettu')
  if (firstKettu === -1 || !MOBILE_KETTU_WORD.test(text)) return
  if (!text.includes('"""') && !text.includes('`')) {
    let maybeQuoted = false
    for (let idx = firstKettu; idx !== -1; idx = text.indexOf('Kettu', idx + 5)) {
      const lineStart = text.lastIndexOf('\n', idx) + 1
      const before = text.slice(lineStart, idx)
      if (before.includes('"') || before.includes("'")) {
        maybeQuoted = true
        break
      }
    }
    if (!maybeQuoted) return
  }
  const isSwift = file.endsWith('.swift')
  const isKt = file.endsWith('.kt')
  const isTs = !isSwift && !isKt
  const cleaned = stripCodeComments(text, isSwift, isTs)
  if (!MOBILE_KETTU_WORD.test(cleaned)) return
  let logRanges
  let lines
  let cleanLines
  const getLogRanges = () => (logRanges ??= findLogCallRanges(cleaned, isSwift, isTs))
  const getLines = () => (lines ??= text.split('\n'))
  const getCleanLines = () => (cleanLines ??= cleaned.split('\n'))

  if (isSwift) {
    const reportedLines = new Set()
    const visit = (node) => {
      for (const child of node.nested) visit(child)
      if (!MOBILE_KETTU_WORD.test(node.raw)) return
      const srcLines = getLines()
      const srcLine = srcLines[node.line - 1] ?? ''
      if (/^\s*import\b/.test(srcLine)) return
      if (insideRanges(node.start, getLogRanges())) return
      const allowedVal = withoutAllowRules(file, node.multiline ? node.raw : srcLine)
      if (!MOBILE_KETTU_WORD.test(allowedVal)) return
      const lineStart = cleaned.lastIndexOf('\n', node.start - 1) + 1
      const beforeOnLine = cleaned.slice(lineStart, node.start)
      const callPrefix = beforeOnLine.trim() ? beforeOnLine : (getCleanLines()[node.line - 2] ?? '')
      if (
        !IMMEDIATE_DIRECT.test(callPrefix) &&
        keys.swift.has(normalizeSwiftKey(node.normalized))
      ) {
        return
      }
      const hitLine = node.multiline ? findHitLine(node.segments, file, node.line) : node.line
      if (!reportedLines.has(hitLine)) {
        reportedLines.add(hitLine)
        const shown = (srcLines[hitLine - 1] ?? srcLine).trim().slice(0, 150)
        errors.push(`${file}:${hitLine}: ${shown}`)
      }
    }
    for (const node of extractSwiftLiterals(cleaned)) visit(node)
    return
  }

  if (isKt) {
    const reportedLines = new Set()
    for (const node of extractKotlinLiterals(cleaned)) {
      if (!MOBILE_KETTU_WORD.test(node.value)) continue
      const srcLines = getLines()
      const srcLine = srcLines[node.line - 1] ?? ''
      if (/^\s*(?:import|package)\b/.test(srcLine)) continue
      if (insideRanges(node.start, getLogRanges())) continue
      const allowedVal = withoutAllowRules(file, node.multiline ? node.value : srcLine)
      if (!MOBILE_KETTU_WORD.test(allowedVal)) continue
      const lineStart = cleaned.lastIndexOf('\n', node.start - 1) + 1
      const beforeOnLine = cleaned.slice(lineStart, node.start)
      const callPrefix = beforeOnLine.trim() ? beforeOnLine : (getCleanLines()[node.line - 2] ?? '')
      if (!IMMEDIATE_DIRECT.test(callPrefix) && keys.kotlin.has(node.value)) continue
      const hitLine = node.multiline
        ? node.line +
          node.value.slice(0, Math.max(0, node.value.search(MOBILE_KETTU_WORD))).split('\n')
            .length -
          1
        : node.line
      if (!reportedLines.has(hitLine)) {
        reportedLines.add(hitLine)
        const shown = (srcLines[hitLine - 1] ?? srcLine).trim().slice(0, 150)
        errors.push(`${file}:${hitLine}: ${shown}`)
      }
    }
    return
  }

  // HarmonyOS `.ets` / `.ts`: scan strings (including multiline backtick templates) on full
  // comment-stripped source while skipping regex literals.
  const reportedLines = new Set()
  for (const node of extractTsLiterals(cleaned)) {
    if (!MOBILE_KETTU_WORD.test(node.raw)) continue
    const srcLines = getLines()
    const srcLine = srcLines[node.line - 1] ?? ''
    if (/^\s*(?:import|package)\b/.test(srcLine)) continue
    if (insideRanges(node.start, getLogRanges())) continue
    const allowedVal = withoutAllowRules(file, node.multiline ? node.raw : srcLine)
    if (!MOBILE_KETTU_WORD.test(allowedVal)) continue
    const hitLine = node.multiline ? findHitLine(node.segments, file, node.line) : node.line
    if (!reportedLines.has(hitLine)) {
      reportedLines.add(hitLine)
      const shown = (srcLines[hitLine - 1] ?? srcLine).trim().slice(0, 150)
      errors.push(`${file}:${hitLine}: ${shown}`)
    }
  }
}

// Raw tool/server/skill field reads in UI code across all four platforms.
// Counted against tools/yuyu/raw-name-reads.json so new upstream views that read raw names cannot
// slip past string scanning without either branding them or recording an explicit non-display reason.
const RAW_NAME_READ_SCOPE =
  /^(?:src\/renderer\/src\/|apps\/ios\/(?:YuyuCode|YuyuWidgets|YuyuShare|YuyuNotifications|Packages\/YuyuKit\/Sources)\/|apps\/android\/(?:app|yuyu-kit)\/src\/main\/|apps\/harmonyos\/(?:entry|yuyu_kit)\/src\/main\/).*\.(?:tsx?|jsx?|swift|kt|ets)$/
const RAW_NAME_READ_SKIP = /\/smoke\/|\.min\.js$/
const BUILTIN_SKILL_FILE =
  /(?:skills\s*\??\.\s*builtIn|builtInSkills|builtinSkills|BuiltInSkill|BuiltInRowModel|ParsedBuiltinSkillInfo)/

const RAW_NAME_COMBINED =
  /\.(?:toolTitle|waitingTitle|toolName|serverName|requestText|missingTools)\b|(?<=\b(tool|entry|call|activity|snapshot|ask|permission|request|step)\s*\??)\.\s*title\b|(?<=\b(grant)\s*\??)\.\s*(?:server|tool)\b|(?<=\b(elicitation)\s*\??)\.\s*server\b|(?<=\b(entry)\s*\??)\.\s*(?:request|target)\b|(?<=\b(tools)\s*\??)\.\s*(?:mcp|skills)\b/g
const BUILTIN_SKILL_NAME_RE =
  /(?:(?<=\b(?:skill|sk|info|item)\s*\??)\.\s*name\b|(?<=\$0\s*)\.\s*name\b|(?<=\bbuiltIn(?:\[[^\]]+\])?\s*\??)\.\s*name\b|\\\.name\b)/g
const RAW_NAME_QUICK =
  /\.(?:toolTitle|waitingTitle|toolName|serverName|requestText|missingTools)\b|(?<=\b(?:tool|entry|call|activity|snapshot|ask|permission|request|step)\s*\??)\.\s*title\b|(?<=\bgrant\s*\??)\.\s*(?:server|tool)\b|(?<=\belicitation\s*\??)\.\s*server\b|(?<=\bentry\s*\??)\.\s*(?:request|target)\b|(?<=\btools\s*\??)\.\s*(?:mcp|skills)\b|(?<=\bskills\s*\??)\.\s*builtIn\b|builtInSkills|builtinSkills|BuiltInSkill|BuiltInRowModel|ParsedBuiltinSkillInfo/
/**
 * Strip comments and dead string-literal text while preserving code inside interpolations:
 * `${...}` in TypeScript/ArkTS template literals and Kotlin strings, and `\(...\)` in Swift
 * strings. Skips regex literals like `/[`]/` in TS/JS so a regex backtick never desyncs.
 */
function stripCommentsAndStrings(text, file) {
  const isSwift = file.endsWith('.swift')
  const isKt = file.endsWith('.kt')
  const out = []
  let i = 0
  let seg = 0

  const flush = (end) => {
    if (end > seg) out.push(text.slice(seg, end))
  }

  const scanBraceExpr = () => {
    let depth = 1
    seg = i
    while (i < text.length && depth > 0) {
      const ch = text[i]
      if (ch === '/' && text[i + 1] === '/') {
        flush(i)
        const nl = text.indexOf('\n', i + 2)
        i = nl === -1 ? text.length : nl
        out.push(' ')
        seg = i
        continue
      }
      if (ch === '/' && text[i + 1] === '*') {
        flush(i)
        const close = text.indexOf('*/', i + 2)
        i = close === -1 ? text.length : close + 2
        out.push(' ')
        seg = i
        continue
      }
      if (!isSwift && !isKt && ch === '/') {
        const afterRe = skipRegexLiteral(text, i)
        if (afterRe > i) {
          i = afterRe
          continue
        }
      }
      if (ch === '"' || (!isKt && (ch === "'" || ch === '`'))) {
        flush(i)
        scanString(ch)
        seg = i
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          flush(i)
          out.push(' ')
          i++
          seg = i
          return
        }
      }
      i++
    }
    flush(i)
    seg = i
  }

  const scanSwiftInterp = () => {
    let depth = 1
    seg = i
    while (i < text.length && depth > 0) {
      const ch = text[i]
      if (ch === '"') {
        flush(i)
        scanString('"')
        seg = i
        continue
      }
      if (ch === '(') depth++
      else if (ch === ')') {
        depth--
        if (depth === 0) {
          flush(i)
          out.push(' ')
          i++
          seg = i
          return
        }
      }
      i++
    }
    flush(i)
    seg = i
  }

  const scanString = (quote) => {
    const triple = (isSwift || isKt) && quote === '"' && text[i + 1] === '"' && text[i + 2] === '"'
    i += triple ? 3 : 1
    out.push(' ')
    while (i < text.length) {
      if (triple && text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
        i += 3
        return
      }
      const ch = text[i]
      if (!triple && quote !== '`' && ch === '\n') {
        i++
        return
      }
      if (ch === '\\') {
        if (isSwift && text[i + 1] === '(') {
          i += 2
          scanSwiftInterp()
          continue
        }
        if (triple && isKt) {
          i++
          continue
        }
        i += 2
        continue
      }
      if ((quote === '`' || (isKt && quote === '"')) && ch === '$' && text[i + 1] === '{') {
        i += 2
        scanBraceExpr()
        continue
      }
      if (!triple && ch === quote) {
        i++
        return
      }
      i++
    }
  }

  const outerToken = isSwift || isKt ? /\/\/|\/\*|"/g : /\/\/|\/\*|["'`/]/g
  while (i < text.length) {
    outerToken.lastIndex = i
    const tok = outerToken.exec(text)
    if (!tok) break
    i = tok.index
    const ch = text[i]
    if (ch === '/' && text[i + 1] === '/') {
      flush(i)
      const nl = text.indexOf('\n', i + 2)
      i = nl === -1 ? text.length : nl
      out.push(' ')
      seg = i
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      flush(i)
      const close = text.indexOf('*/', i + 2)
      i = close === -1 ? text.length : close + 2
      out.push(' ')
      seg = i
      continue
    }
    if (!isSwift && !isKt && ch === '/') {
      const afterRe = skipRegexLiteral(text, i)
      if (afterRe > i) {
        i = afterRe
        continue
      }
    }
    if (ch === '"') {
      flush(i)
      scanString('"')
      seg = i
      continue
    }
    if (!isSwift && !isKt && ch === '`') {
      flush(i)
      scanString('`')
      seg = i
      continue
    }
    if (!isSwift && !isKt && ch === "'" && !(i > 0 && /\w/.test(text[i - 1]))) {
      flush(i)
      scanString("'")
      seg = i
      continue
    }
    i++
  }
  flush(text.length)
  return out.join('')
}

function rawFieldKey(matched) {
  const compact = matched.replace(/\s+/g, '')
  if (compact.startsWith('?.'))
    return compact.slice(1) === '.missingTools' ? 'missingTools' : compact.slice(1)
  if (compact.startsWith('.')) return compact === '.missingTools' ? 'missingTools' : compact
  return compact.replace('?.', '.')
}

function stripPreviewBlocks(code, file) {
  if (file.endsWith('.swift')) {
    return stripAnnotatedBlocks(code, /(?:#Preview\b|struct\s+\w+_Previews\b)/g)
  }
  if (file.endsWith('.kt')) {
    return stripAnnotatedBlocks(code, /@Preview\b/g)
  }
  return code
}

function stripAnnotatedBlocks(code, markerRe) {
  let out = ''
  let cursor = 0
  let match
  while ((match = markerRe.exec(code)) !== null) {
    if (match.index < cursor) continue
    out += code.slice(cursor, match.index)
    const brace = code.indexOf('{', match.index)
    if (brace < 0) {
      cursor = match.index
      break
    }
    const end = skipBalanced(code, brace, '{', '}')
    if (end < 0) {
      cursor = match.index
      break
    }
    out += ' '
    cursor = end
    markerRe.lastIndex = end
  }
  out += code.slice(cursor)
  return out
}

export function isRawNameReadTarget(file) {
  if (
    !file.startsWith('src/renderer/src/') &&
    !file.startsWith('apps/ios/') &&
    !file.startsWith('apps/android/') &&
    !file.startsWith('apps/harmonyos/')
  ) {
    return false
  }
  return (
    RAW_NAME_READ_SCOPE.test(file) &&
    !SKIP.test(file) &&
    !RAW_NAME_READ_SKIP.test(file) &&
    !DEMO_OR_GALLERY.test(file)
  )
}

const RAW_NAME_FAST_GATE =
  /\.(?:title|toolTitle|waitingTitle|toolName|serverName|requestText|missingTools|server|tool|request|target|mcp|skills)\b|builtIn|builtinSkills|BuiltIn/
const RAW_NAME_FAST_GATE_SPACE = /\.\s+(?:title|server|tool|request|target|mcp|skills|builtIn)\b/

export function scanRawNameReads(file, text) {
  if (
    !isRawNameReadTarget(file) ||
    (!RAW_NAME_FAST_GATE.test(text) && !RAW_NAME_FAST_GATE_SPACE.test(text)) ||
    !RAW_NAME_QUICK.test(text)
  ) {
    return {}
  }
  const stripped = stripPreviewBlocks(stripCommentsAndStrings(text, file), file)
  const counts = {}
  for (const match of stripped.matchAll(RAW_NAME_COMBINED)) {
    const obj = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? ''
    const key = rawFieldKey(`${obj}${match[0]}`)
    counts[key] = (counts[key] ?? 0) + 1
  }
  if (BUILTIN_SKILL_FILE.test(stripped)) {
    const found = stripped.match(BUILTIN_SKILL_NAME_RE)
    if (found) counts['builtIn.name'] = found.length
  }
  return counts
}

export function rawNameHelperHint(file, field) {
  const isServer =
    field === '.serverName' ||
    field === 'grant.server' ||
    field === 'grant.tool' ||
    field === 'elicitation.server'
  const isWorkflow =
    field === 'tools.mcp' ||
    field === 'tools.skills' ||
    field === 'missingTools' ||
    field === 'builtIn.name'
  const isPlugin = field === 'entry.target' || field === 'entry.request'
  if (file.startsWith('src/renderer/src/')) {
    if (isServer) return 'displayServerName / displayBotMcpGrant (@shared/yuyu/tool-labels)'
    if (isWorkflow)
      return 'displayWorkflowToolName (@shared/yuyu/tool-labels) or builtinSkillName (@shared/yuyu-builtin)'
    if (isPlugin)
      return 'displayPluginActivityTarget / displayExplicitToolTitle (@shared/yuyu/tool-labels)'
    return 'toolTitle (@renderer/lib/host-words) or displayToolTitle / displayExplicitToolTitle / displayActivityText (@shared/yuyu/tool-labels)'
  }
  if (file.startsWith('apps/ios/')) {
    if (isServer) return 'YuyuBrand.serverName / YuyuBrand.builtinToolTitle'
    if (isWorkflow)
      return 'YuyuBrand.workflowServerName / YuyuBrand.workflowSkillName / YuyuBrand.builtinSkillName'
    return 'YuyuBrand.toolTitle / YuyuBrand.explicitToolTitle'
  }
  if (file.startsWith('apps/android/')) {
    if (isServer) return 'YuyuBrand.displayServerName / YuyuBrand.builtinToolTitle'
    if (isWorkflow)
      return 'YuyuBrand.workflowServerName / YuyuBrand.workflowSkillName / YuyuBrand.builtinSkillName'
    return 'YuyuBrand.displayToolTitle / YuyuBrand.displayExplicitToolTitle'
  }
  if (isServer) return 'displayYuyuServerName / builtinYuyuToolTitle (YuyuBrand.ts)'
  if (isWorkflow)
    return 'displayWorkflowServerName / displayWorkflowSkillName / displayBuiltinSkillName (YuyuBrand.ts)'
  return 'displayYuyuToolTitle / yuyuActivityTitle (YuyuBrand.ts)'
}

export function compareRawNameReads(found, baseline) {
  const baselineFiles = baseline?.files ?? {}
  const added = []
  const gone = []
  for (const file of new Set([...Object.keys(found), ...Object.keys(baselineFiles)])) {
    const entry = baselineFiles[file]
    if (entry && !entry.reason?.trim()) {
      added.push(`${file}: missing reason in tools/yuyu/raw-name-reads.json`)
    }
    const allowed = entry?.reads ?? {}
    const current = found[file] ?? {}
    for (const [field, count] of Object.entries(current)) {
      const before = allowed[field] ?? 0
      if (count > before) {
        const hint = rawNameHelperHint(file, field)
        added.push(
          `${file}: ${field} ×${count}${before ? ` (allowed ${before})` : ''} — if displayed, format with ${hint} and record the count and helper used in tools/yuyu/raw-name-reads.json; if never displayed, record the count as lookup/comparison only`,
        )
      }
    }
    for (const [field, count] of Object.entries(allowed)) {
      if ((current[field] ?? 0) < count) gone.push(`${file}: ${field}`)
    }
  }
  return { added, gone }
}

/** Shrinks raw-name-reads.json to current counts without ever loosening or adding unreviewed entries. */
export function shrinkRawNameReadsBaseline(found, baseline) {
  const { added } = compareRawNameReads(found, baseline)
  if (added.length > 0) {
    throw new Error(`Refusing to loosen raw-name-reads baseline:\n  ${added.join('\n  ')}`)
  }
  const nextFiles = {}
  for (const [file, reads] of Object.entries(found)) {
    if (!Object.keys(reads).length) continue
    nextFiles[file] = {
      reason: baseline.files[file].reason,
      reads,
    }
  }
  return sorted({ files: nextFiles })
}

export function sourceMatches(file, text, keys, errors) {
  const counts = {}
  const catalog = /^src\/shared\/locales\//.test(file)
  const daemon = file.startsWith('src/daemon/')
  checkOwnCatalog(file, text, errors)
  checkMobileLiterals(file, text, keys, errors)
  checkSplitWordmarks(file, text, errors)
  const lines = text.split('\n')
  for (const [i, source] of lines.entries()) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(source)) continue
    if (PRIVATE_PLUGIN_CHANNEL.test(source) || NATIVE_PLUGIN.test(source)) {
      errors.push(`${file}:${i + 1}: ${source.trim().slice(0, 150)}`)
      continue
    }
    if (!/kettu/i.test(source)) continue
    const line = withoutAllowedText(file, source, lines[i - 1], keys)
    matches(line, counts)
    // Desktop catalogs are branded at load time, and daemon help and output by
    // brandWrites. Neither exception applies to a clipboard or a file name.
    const checkCommand =
      !(catalog || daemon) ||
      DIRECT.test(line) ||
      /\b(?:(?:exec|spawn)\w*\(|command\s*[:=])/.test(line)
    if (
      FILE_NAME.test(line) ||
      (file.startsWith('src/renderer/') && MCP_ALIAS.test(`${lines[i - 1] ?? ''}\n${line}`)) ||
      EXECUTABLE.test(line) ||
      (checkCommand && COMMAND.test(line)) ||
      saysKettu(file, line, lines, i) ||
      displaysBrand(file, line)
    ) {
      errors.push(`${file}:${i + 1}: ${source.trim().slice(0, 150)}`)
    }
  }
  return counts
}

function scanSource(errors) {
  const root = repoRoot()
  const keys = mobileKeys()
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...SCOPE],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter((file) => file && !SKIP.test(file))
  const found = {}
  const rawReads = {}
  for (const file of files) {
    const path = join(root, file)
    if (!existsSync(path)) continue
    const buffer = readFileSync(path)
    if (!isText(buffer)) continue
    const text = buffer.toString('utf8')
    const counts = sourceMatches(file, text, keys, errors)
    if (Object.keys(counts).length) found[file] = counts
    const reads = scanRawNameReads(file, text)
    if (Object.keys(reads).length) rawReads[file] = reads
  }
  return { source: found, rawReads }
}

// Separate entry points inline the same settings catalogs and service-domain checks.
// Count a complete, byte-identical copy once across chunks. A changed copy, a second
// use in the same file and all addresses outside these declarations still count.
const SETTINGS_CATALOG = /^var settings_default(?:\$\d+)? = \{\n\tsections: \{[\s\S]*?^\};$/gm
const SERVICE_DOMAINS =
  /^var YUYU_DOMAINS = \[\s*\.\.\.SERVICE_DOMAINS,\s*"kettu\.sh",\s*"kettu\.page"\s*\];$|\[\.\.\.[\w$]+,`kettu\.sh`,`kettu\.page`\](?=;function [\w$]+\([\w$]+,[\w$]+=\[\]\)\{let [\w$]+=URL\.parse\()/gm

function distinctOutput(text, seen) {
  const here = new Set()
  const keepFirst = (block) => {
    if (here.has(block)) return block
    here.add(block)
    if (seen.has(block)) return ''
    seen.add(block)
    return block
  }
  return text.replace(SETTINGS_CATALOG, keepFirst).replace(SERVICE_DOMAINS, keepFirst)
}

/** The build's matches, added up over out/, since its file names change with every build. */
function scanOut(errors) {
  const root = repoRoot()
  const totals = {}
  const seen = new Set()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (OUT_FILES.test(entry.name)) {
        const buffer = readFileSync(path)
        if (!isText(buffer)) continue
        const text = String(buffer)
        if (
          NATIVE_PLUGIN.test(text) ||
          OLD_PUBLISHER.test(text) ||
          PRIVATE_PLUGIN_CHANNEL.test(text)
        )
          errors.push(`${path}: unexpected native plugin name, publisher or release URL`)
        matches(/\.[cm]?js$/.test(entry.name) ? distinctOutput(text, seen) : text, totals)
      }
    }
  }
  walk(join(root, 'out'))
  return totals
}

function sorted(value) {
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  )
}

/** What is new or more often than the baseline allows, and what went away. */
function compare(found, entry, label) {
  const added = []
  const allowed = entry?.matches
  if (entry && !entry.reason?.trim()) added.push(`${label}: missing reason`)
  const gone = []
  for (const [match, count] of Object.entries(found)) {
    const before = allowed?.[match] ?? 0
    if (count > before)
      added.push(`${label}: ${match} ×${count}${before ? ` (allowed ${before})` : ''}`)
  }
  for (const [match, count] of Object.entries(allowed ?? {})) {
    if ((found[match] ?? 0) < count) gone.push(`${label}: ${match}`)
  }
  return { added, gone }
}

function main() {
  const root = repoRoot()
  const baselinePath = join(root, 'tools/yuyu/leaks-baseline.json')
  const rawReadsPath = join(root, 'tools/yuyu/raw-name-reads.json')
  const args = new Set(process.argv.slice(2))
  const withOut = args.has('--out')
  if (withOut && !existsSync(join(root, 'out'))) {
    console.error('There is no out/ to check; build first.')
    process.exit(2)
  }
  // The baseline counts the app's build and the relay's web client, which ships on its own.
  if (withOut && !existsSync(join(root, 'out/web-relay'))) {
    console.error("out/ has no web-relay; build the relay's web client too: pnpm build:web:relay")
    process.exit(2)
  }
  const errors = []
  const { source, rawReads } = scanSource(errors)
  const out = withOut ? scanOut(errors) : null
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {}
  const rawBaseline = existsSync(rawReadsPath)
    ? JSON.parse(readFileSync(rawReadsPath, 'utf8'))
    : { files: {} }

  const added = []
  const gone = []
  for (const file of new Set([...Object.keys(source), ...Object.keys(baseline.source ?? {})])) {
    const result = compare(source[file] ?? {}, baseline.source?.[file], file)
    added.push(...result.added)
    gone.push(...result.gone)
  }
  if (out) {
    const result = compare(out, baseline.out, 'out/')
    added.push(...result.added)
    gone.push(...result.gone)
  }
  const rawResult = compareRawNameReads(rawReads, rawBaseline)
  added.push(...rawResult.added)
  if (errors.length || added.length) {
    console.error(`Unexpected upstream text or addresses:\n  ${[...errors, ...added].join('\n  ')}`)
    process.exit(1)
  }

  // --update can only shrink reviewed allowances. New uses need an explicit reason.
  if (args.has('--update')) {
    const next = { source: {}, out: baseline.out }
    for (const [file, matches] of Object.entries(source)) {
      next.source[file] = { reason: baseline.source[file].reason, matches }
    }
    if (out) next.out = { reason: baseline.out.reason, matches: out }
    writeFileSync(baselinePath, `${JSON.stringify(sorted(next), null, 2)}\n`)
    const nextRaw = shrinkRawNameReadsBaseline(rawReads, rawBaseline)
    writeFileSync(rawReadsPath, `${JSON.stringify(nextRaw, null, 2)}\n`)
    console.log(
      `Updated the baseline for ${Object.keys(source).length} files and ${Object.keys(nextRaw.files).length} raw-name-read files.`,
    )
  } else {
    if (gone.length) {
      console.log(
        `Gone since the baseline (run with --update to drop them):\n  ${gone.join('\n  ')}`,
      )
    }
    if (rawResult.gone.length) {
      console.log(
        `Raw-name reads reduced since tools/yuyu/raw-name-reads.json (run with --update to tighten):\n  ${rawResult.gone.join('\n  ')}`,
      )
    }
  }
  console.log('No new Kettu addresses, commands, exports, labels or unreviewed raw-name reads.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
