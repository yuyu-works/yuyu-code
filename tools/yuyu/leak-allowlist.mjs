import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANDROID, STRINGS } from './android-strings.mjs'
import { CATALOGS, IOS } from './ios-strings.mjs'

// Allow only specific uses that are not product copy. A line containing a
// clipboard write or a verbatim label must not get the key exemption.
const ALLOW = [
  // The notice of the project the app is based on must name it.
  [/\/rawfile\/licenses\/LICENSE-EXCEPTION$/, /^Kettu$/g],
  // These are the original hosts blocked as self-hosted relays, not destinations.
  [
    /\/(?:OwnRelay\.(?:swift|kt)|yuyu-hosts\.ts|YuyuBrand\.ts)$/,
    /"kettu\.sh", "kettu\.page"|'kettu\.sh', 'kettu\.page'/g,
  ],
  // Upstream's message on its migration helper, which src/shared/yuyu/strings.ts replaces.
  [/^src\/shared\/locales\/(?:en|zh-CN)\/host\.json$/, /kettu-migrate\.mjs/g],
  // Offline sample projects and mock server metadata reproduce the upstream records.
  [/\/FixtureChannel\.kt$/, /"repo": "Kettu"/g],
  [
    /\/(?:FixtureChannelMarketDemo\.kt|MarketplaceGallery\.swift)$/,
    /"title": "Kettu"|"description":"Kettu's (?:artifacts|sessions|workflows|browser|devices|terminals|settings|marketplace|computer use)"/g,
  ],
  // Blocked upstream data folder names kept so plugins cannot read legacy Kettu data directories.
  [/^src\/agent-host\/plugin-runtime\/closed-places\.ts$/, /'Kettu(?: Dev| Daemon)?'/g],
  // X-Kettu-Key is a retained wire protocol header name.
  [/^src\/renderer\/src\/features\/bots\/webhook-setup\.tsx$/, /X-Kettu-Key/g],
  // Shared cross-platform test fixture verifying that plain shell commands stay unbranded.
  [/^src\/shared\/yuyu\/tool-name-samples\.json$/, /"kettu browser_tabs --help"/g],
  // Legacy upstream APK filename prefix used to recognize or clean up earlier downloads.
  [/\/AppUpdateController\.kt$/, /LEGACY_APK_FILE_PREFIX\s*=\s*"Kettu-"/g],
  // Unreachable behind YuyuBrand.picksAppIcon == false; upstream copy lacks an .xcstrings override.
  [
    /\/AppIconView\.swift$/,
    /"Kettu follows the Home Screen's dark and tinted icon styles\. The plain and origami ones stay as they are\."/g,
  ],
]

function swiftKey(key) {
  return key
    .replace(/%(@|lld|ld|d)/g, '%@')
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
}

// Upstream English doubles as the key on both phones. Look up actual English
// overrides, including Swift's interpolations, before exempting the key.
export function mobileKeys() {
  const swift = new Set()
  for (const file of CATALOGS) {
    const { strings } = JSON.parse(readFileSync(join(IOS, file), 'utf8'))
    for (const [key, entry] of Object.entries(strings)) {
      if (entry.localizations?.en) swift.add(swiftKey(key))
    }
  }
  const android = readFileSync(join(ANDROID, STRINGS[0]), 'utf8')
  const kotlin = new Set(
    [...android.matchAll(/this\["((?:\\.|[^"\\])*)"\] = "/g)].map(([, key]) => key),
  )
  return { swift, kotlin }
}

const SWIFT_LOCALIZED =
  /(?:\b(?:Text|TextField|Label|accessibilityLabel|Link|Button|LocalizedStringKey|LocalizedStringResource)\(\s*|\bString\(\s*localized:|^\s*localized:|:\s*LocalizedString(?:Key|Resource)\s*=)\s*$/

function withoutSwiftKeys(file, line, previous, keys) {
  function stripKeys(source, continued = '') {
    return source.replace(/"((?:\\.|[^"\\])*)"/g, (literal, value, offset) => {
      // Concatenation or a method call turns a literal into a plain String.
      if (!/^\s*(?:[),]|$)/.test(source.slice(offset + literal.length))) return literal
      const before = source.slice(0, offset).trimEnd() || continued
      // skippedReasonKey returns a LocalizedStringKey directly from its switch.
      const skipReason =
        file.endsWith('/Hosts/FleetUpdateSheet.swift') && /^\s*case \.manualDaemon:$/.test(before)
      return (skipReason || SWIFT_LOCALIZED.test(before)) && keys.has(swiftKey(value))
        ? ''
        : literal
    })
  }

  // Reduce nested interpolations inside out for catalog lookup. Scan each
  // expression separately so an embedded URL, command or verbatim label survives.
  const expressions = []
  for (;;) {
    const normalized = line.replace(/\\\((?:[^()]|\([^()]*\))*\)/g, (expression) => {
      expressions.push(stripKeys(expression.slice(2, -1)))
      return '%@'
    })
    if (normalized === line) break
    line = normalized
  }
  return [stripKeys(line, previous), ...expressions].join(' ')
}

export function withoutAllowRules(file, text) {
  for (const [path, rule] of ALLOW) if (path.test(file)) text = text.replace(rule, '')
  return text
}

export function withoutAllowedText(file, line, previous, keys) {
  line = withoutAllowRules(file, line)
  // Check generated values, including the text Xcode shows if a translation is missing.
  if (file.endsWith('.xcstrings'))
    return line.replace(/^\s*"((?:\\.|[^"\\])*)"\s*:\s*\{/, (entry, key) =>
      keys.swift.has(swiftKey(JSON.parse('"' + key + '"'))) ? '' : entry,
    )
  if (file.endsWith('/YuyuStrings.kt'))
    return line.replace(/^\s*(?:this|m)\["((?:\\.|[^"\\])*)"\] = /, (entry, key) =>
      keys.kotlin.has(key) ? '' : entry,
    )
  if (file.endsWith('.kt')) {
    const continued = /YuyuStrings\.tf?\(\s*$/.test(previous)
    return line.replace(/(YuyuStrings\.tf?\(\s*|^\s*)"((?:\\.|[^"\\])*)"/g, (call, prefix, key) =>
      (prefix.trim() || continued) && keys.kotlin.has(key) ? '' : call,
    )
  }
  if (file.endsWith('.swift')) return withoutSwiftKeys(file, line, previous, keys.swift)
  return line
}
