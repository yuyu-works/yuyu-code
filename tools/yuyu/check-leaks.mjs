// Guard Yuyu Code's service addresses and what users see, copy or export.
//   node tools/yuyu/check-leaks.mjs [--out] [--update]
// --out includes the desktop, daemon, web and relay builds in a clean out/.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mobileKeys, withoutAllowedText } from './leak-allowlist.mjs'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const baselinePath = join(root, 'tools/yuyu/leaks-baseline.json')
const args = new Set(process.argv.slice(2))
const withOut = args.has('--out')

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

/** The matches in one file and how often each comes. */
function matches(text, counts = {}) {
  for (const [match] of text.matchAll(PATTERN)) {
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
    /["'`]Kettu["'`]|>[^<>{}]*\bKettu\b[^<>{}]*<|>\s*Kettu\s*$|^\s*Kettu\s*$|\/Kettu"|Kettu (?:recording|screenshot)\b/.test(
      line,
    )
  )
    return true
  const label = LABEL.exec(line)
  return label !== null && /["'`][^"`\n]*\bKettu\b/.test(line.slice(label.index))
}

// Animated wordmarks can give each letter its own Text node. Only skip styling,
// comments and blank lines between letters so separate labels cannot join across rows.
const GLYPH = /^\s*(?:Text|Span)\(\s*(["'`])([a-zA-Z])\1\s*\)/

function splitWordmark(lines, i) {
  if (GLYPH.exec(lines[i])?.[2] !== 'K') return false
  for (const letter of 'ettu') {
    i++
    while (i < lines.length && /^\s*(?:$|\.|\/\/|\/\*|\*)/.test(lines[i])) i++
    if (GLYPH.exec(lines[i] ?? '')?.[2] !== letter) return false
  }
  return true
}

function sourceMatches(file, text, keys, errors) {
  const counts = {}
  const catalog = /^src\/shared\/locales\//.test(file)
  const daemon = file.startsWith('src/daemon/')
  const nativeUI = UI.test(file) && /\.(?:ets|kt|swift)$/.test(file)
  const lines = text.split('\n')
  for (const [i, source] of lines.entries()) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(source)) continue
    if (nativeUI && splitWordmark(lines, i)) {
      errors.push(`${file}:${i + 1}: Kettu split across text nodes`)
    }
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
  for (const file of files) {
    const path = join(root, file)
    if (!existsSync(path)) continue
    const buffer = readFileSync(path)
    if (!isText(buffer)) continue
    const counts = sourceMatches(file, buffer.toString('utf8'), keys, errors)
    if (Object.keys(counts).length) found[file] = counts
  }
  return found
}

/** The build's matches, added up over out/, since its file names change with every build. */
function scanOut(errors) {
  const totals = {}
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
        for (const [match, count] of Object.entries(matches(text)))
          totals[match] = (totals[match] ?? 0) + count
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
const source = scanSource(errors)
const out = withOut ? scanOut(errors) : null
const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {}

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
  console.log(`Updated the baseline for ${Object.keys(source).length} files.`)
} else if (gone.length) {
  console.log(`Gone since the baseline (run with --update to drop them):\n  ${gone.join('\n  ')}`)
}
console.log('No new Kettu addresses, commands, exports or labels.')
