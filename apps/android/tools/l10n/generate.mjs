// Generates YuyuStrings.kt from iOS Localizable.xcstrings and Android's L10n overlay JSON files.
// Supports instant in-app switching between English and Simplified Chinese without restarting.
// Usage: node tools/l10n/generate.mjs [ios-repo-path] [--check]
// Note: android-*.json hold upstream sync sources; after running this script, always run
// `node ../../tools/yuyu/android-strings.mjs` to re-apply branding and Yuyu Code overrides.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')

/** Locates the sibling or parent iOS repository across standard clones and git worktrees. */
function resolveIosRoot(explicitArg) {
  if (explicitArg) return resolve(explicitArg)
  const candidates = [join(root, '../ios'), join(root, '../../ios')]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'YuyuCode/Resources/Localizable.xcstrings'))) {
      return dir
    }
  }
  throw new Error(`iOS repository not found. Pass it explicitly: node tools/l10n/generate.mjs <ios-repo-path>`)
}

const args = process.argv.slice(2)
const check = args.includes('--check')
const iosRoot = resolveIosRoot(args.find((arg) => !arg.startsWith('--')))

const sources = [
  'YuyuCode/Resources/Localizable.xcstrings',
  'Packages/YuyuKit/Sources/YuyuKit/Resources/Localizable.xcstrings',
]
const androidOverlayPath = join(here, 'android-zh-Hans.json')
const androidOverridesPath = join(here, 'android-overrides.json')
const androidEnPath = join(here, 'android-en.json')

const iosZhMap = new Map()
const zhMap = new Map()
const enOverridesMap = new Map()

for (const file of sources) {
  const data = JSON.parse(readFileSync(join(iosRoot, file), 'utf8'))
  for (const [key, entry] of Object.entries(data.strings ?? {})) {
    const zhLoc = entry.localizations?.['zh-Hans']
    const zhVal = zhLoc?.stringUnit?.value ?? zhLoc?.variations?.plural?.other?.stringUnit?.value
    if (typeof zhVal === 'string' && zhVal.length > 0 && !iosZhMap.has(key)) {
      iosZhMap.set(key, zhVal)
      zhMap.set(key, zhVal)
    }

    const enVal = entry.localizations?.en?.stringUnit?.value
    if (
      typeof enVal === 'string' &&
      enVal.length > 0 &&
      enVal !== key &&
      !enVal.includes('%#@') &&
      !enOverridesMap.has(key)
    ) {
      enOverridesMap.set(key, enVal)
    }
  }
}

// Merge Android-only zh-Hans entries with a strict anti-collision guard against iOS keys.
if (existsSync(androidOverlayPath)) {
  const overlay = JSON.parse(readFileSync(androidOverlayPath, 'utf8'))
  const duplicateErrors = []
  const collisionErrors = []
  for (const [key, val] of Object.entries(overlay)) {
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new Error(`android-zh-Hans.json contains empty translation for key=${JSON.stringify(key)}`)
    }
    if (iosZhMap.has(key)) {
      const iosVal = iosZhMap.get(key)
      if (iosVal === val) {
        duplicateErrors.push(`  - ${JSON.stringify(key)} (exact duplicate of iOS ${JSON.stringify(iosVal)})`)
      } else {
        collisionErrors.push(
          `  - ${JSON.stringify(key)}: iOS=${JSON.stringify(iosVal)} vs android-zh-Hans.json=${JSON.stringify(val)}`
        )
      }
      continue
    }
    zhMap.set(key, val)
  }
  if (collisionErrors.length > 0 || duplicateErrors.length > 0) {
    const parts = []
    if (collisionErrors.length > 0) {
      parts.push(
        `android-zh-Hans.json collides with ${collisionErrors.length} existing iOS key(s). ` +
          `Move intentional overrides to tools/l10n/android-overrides.json or use a disambiguated key with tools/l10n/android-en.json:\n` +
          collisionErrors.join('\n')
      )
    }
    if (duplicateErrors.length > 0) {
      parts.push(
        `android-zh-Hans.json contains ${duplicateErrors.length} redundant duplicate(s) already in iOS Localizable.xcstrings. Remove them:\n` +
          duplicateErrors.join('\n')
      )
    }
    throw new Error(parts.join('\n\n'))
  }
}

// Apply explicit, reviewed Android overrides of existing iOS keys.
if (existsSync(androidOverridesPath)) {
  const overrides = JSON.parse(readFileSync(androidOverridesPath, 'utf8'))
  for (const [key, val] of Object.entries(overrides)) {
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new Error(`android-overrides.json contains empty translation for key=${JSON.stringify(key)}`)
    }
    if (!iosZhMap.has(key)) {
      throw new Error(
        `android-overrides.json key=${JSON.stringify(key)} does not exist in iOS Localizable.xcstrings; move it to android-zh-Hans.json`
      )
    }
    if (iosZhMap.get(key) === val) {
      throw new Error(
        `android-overrides.json key=${JSON.stringify(key)} matches iOS value=${JSON.stringify(val)}; remove the redundant override`
      )
    }
    zhMap.set(key, val)
  }
}

// Apply English display overrides for Android-only context-disambiguated keys.
if (existsSync(androidEnPath)) {
  const enOverlay = JSON.parse(readFileSync(androidEnPath, 'utf8'))
  for (const [key, val] of Object.entries(enOverlay)) {
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new Error(`android-en.json contains empty English value for key=${JSON.stringify(key)}`)
    }
    if (val === key) {
      throw new Error(`android-en.json key=${JSON.stringify(key)} equals its value; remove redundant entry`)
    }
    if (!zhMap.has(key)) {
      throw new Error(
        `android-en.json key=${JSON.stringify(key)} has no Simplified Chinese translation in iOS or android-zh-Hans.json`
      )
    }
    enOverridesMap.set(key, val)
  }
}

const esc = (s) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\$/g, '\\$')

const pairs = [...zhMap.entries()].sort(([a], [b]) => a.localeCompare(b))
const enOverridePairs = [...enOverridesMap.entries()].sort(([a], [b]) => a.localeCompare(b))
// Split into multiple helper functions to stay below the 64KB JVM method bytecode limit.
const CHUNK = 250
let out = `// Auto-generated by tools/l10n/generate.mjs from iOS Localizable.xcstrings and tools/l10n/android-*.json. Do not edit manually.
package com.anzhiyu.yuyucode.android.app

import java.util.Locale

/**
 * Runtime English / Simplified Chinese localization dictionary aligned with iOS.
 * Recomposition picks up language changes immediately without restarting the Activity.
 */
object YuyuStrings {
    @Volatile
    var currentLocale: String = "system"

    /** Returns true when Simplified Chinese is active. */
    fun isChinese(): Boolean = when (currentLocale) {
        "zh-CN", "zh-Hans", "zh" -> true
        "en" -> false
        else -> Locale.getDefault().language.startsWith("zh")
    }

    /** Translates a static string, resolving context-disambiguated keys and device-neutral wording. */
    fun t(en: String): String {
        val raw = if (isChinese()) zh[en] ?: enOverrides[en] ?: en else enOverrides[en] ?: en
        if (!raw.contains("iPhone")) return raw
        val normalized = raw
            .replace("This iPhone", "This device")
            .replace("this iPhone", "this device")
            .replace("这台 iPhone", "这台设备")
            .replace("此 iPhone", "这台设备")
            .replace("当前 iPhone", "当前设备")
            .replace("这部 iPhone", "这台设备")
        return if (isChinese()) HAN_GAP_REGEX.replace(normalized, "") else normalized
    }

    /**
     * Translates and formats a template compatible with Apple/iOS placeholders (%@, %lld, inflection).
     * English for a count of one comes from [CountForms].
     */
    fun tf(en: String, vararg args: Any?): String {
        return formatAppleTemplate(
            template = (if (isChinese()) null else CountForms.template(en, args)) ?: t(en),
            locale = if (isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US,
            args = args,
        )
    }

    private val FORMAT_TOKEN_REGEX = Regex(
        """%%|\\^\\[([^\\]]+)\\]\\(inflect:\\s*true\\)|%(?:(\\d+)\\$)?[-#+ 0,(]*(?:\\d+)?(?:\\.\\d+)?(?:@|lld|ld|llu|lu|[sdfoxXeEgGaAcbBhH])""",
    )
    private val PHRASE_SPEC_REGEX = Regex(
        """%%|%(?:(\\d+)\\$)?[-#+ 0,(]*(?:\\d+)?(?:\\.\\d+)?(?:(@)|(lld|ld|llu|lu|d)|[sfoxXeEgGaAcbBhH])""",
    )
    private val APPLE_STR_REGEX = Regex("""%(\\d+\\$)?@""")
    private val APPLE_INT_REGEX = Regex("""%(\\d+\\$)?(lld|ld|llu|lu)""")
    private val POSITIONAL_SPEC_REGEX = Regex("""%(\\d+)\\$[sd]""")
    private val SEQUENTIAL_SPEC_REGEX = Regex("""%[sd]""")
    private val INVARIANT_INFLECT_WORDS = setOf("archived", "more", "running")

    /** Converts Apple format templates to Java/Kotlin String.format patterns safely. */
    internal fun formatAppleTemplate(template: String, locale: Locale, vararg args: Any?): String {
        var seqArgIndex = 0
        val inflected = FORMAT_TOKEN_REGEX.replace(template) { m ->
            val whole = m.value
            val phrase = m.groups[1]?.value
            when {
                whole == "%%" -> whole
                phrase != null -> {
                    var argIdx: Int? = null
                    var phraseSeqCount = 0
                    for (spec in PHRASE_SPEC_REGEX.findAll(phrase)) {
                        if (spec.value == "%%") continue
                        val pos = spec.groups[1]?.value?.toIntOrNull()
                        val isInt = spec.groups[3] != null
                        if (pos != null) {
                            if (isInt && argIdx == null) argIdx = pos - 1
                        } else {
                            if (isInt && argIdx == null) argIdx = seqArgIndex + phraseSeqCount
                            phraseSeqCount++
                        }
                    }
                    seqArgIndex += phraseSeqCount
                    inflectEnglishPhrase(phrase, args, argIdx)
                }
                else -> {
                    if (m.groups[2] == null) seqArgIndex++
                    whole
                }
            }
        }
        val pattern = APPLE_INT_REGEX.replace(
            APPLE_STR_REGEX.replace(inflected) { "%\${it.groupValues[1]}s" },
        ) { "%\${it.groupValues[1]}d" }
        val formatted = try {
            String.format(locale, pattern, *args)
        } catch (_: Throwable) {
            // Fall back to sequential substitution so raw format specifiers never leak to users.
            var seqIndex = 0
            val withPos = POSITIONAL_SPEC_REGEX.replace(pattern) { m ->
                val idx = (m.groupValues[1].toIntOrNull() ?: 1) - 1
                args.getOrNull(idx)?.toString() ?: ""
            }
            val withSeq = SEQUENTIAL_SPEC_REGEX.replace(withPos) {
                val value = args.getOrNull(seqIndex)?.toString() ?: ""
                seqIndex++
                value
            }
            withSeq.replace("%%", "%")
        }
        return if (locale.language == "zh") HAN_GAP_REGEX.replace(formatted, "") else formatted
    }

    /** A space the template keeps around a placeholder, left between two Han characters once a Chinese word fills it. */
    private val HAN_GAP_REGEX = Regex("""(?<=\\p{sc=Han}) +(?=\\p{sc=Han})""")

    /** Applies lightweight English pluralization for Swift ^[...](inflect: true) phrases. */
    private fun inflectEnglishPhrase(phrase: String, args: Array<out Any?>, argIdx: Int?): String {
        val idx = argIdx ?: return phrase
        val count = (args.getOrNull(idx) as? Number)?.toLong() ?: return phrase
        if (count == 1L) return phrase
        val lastSpace = phrase.lastIndexOf(' ')
        if (lastSpace < 0 || lastSpace == phrase.lastIndex) return phrase
        val prefix = phrase.substring(0, lastSpace + 1)
        val word = phrase.substring(lastSpace + 1)
        if (word.isEmpty()) return phrase
        val lastHyphen = word.lastIndexOf('-')
        val head: String
        val tail: String
        if (lastHyphen > 0 && lastHyphen < word.lastIndex) {
            head = word.substring(0, lastHyphen + 1)
            tail = word.substring(lastHyphen + 1)
            val segments = word.split('-')
            if (segments.any { seg -> seg.isEmpty() || !seg.all { it.isLetter() } }) return phrase
        } else {
            if (!word.all { it.isLetter() }) return phrase
            head = ""
            tail = word
        }
        if (tail.lowercase(Locale.ROOT) in INVARIANT_INFLECT_WORDS) return phrase
        val pluralTail = when {
            tail.endsWith("s") || tail.endsWith("x") || tail.endsWith("z") ||
                tail.endsWith("ch") || tail.endsWith("sh") -> "\${tail}es"
            tail.length > 1 && tail.endsWith("y") && tail[tail.length - 2].lowercaseChar() !in "aeiou" ->
                tail.dropLast(1) + "ies"
            else -> "\${tail}s"
        }
        return prefix + head + pluralTail
    }

    private val enOverrides: Map<String, String> by lazy {
        HashMap<String, String>(${enOverridePairs.length * 2}).apply {
`
for (const [k, v] of enOverridePairs) {
  out += `            this["${esc(k)}"] = "${esc(v)}"\n`
}
out += `        }
    }

    private val zh: Map<String, String> by lazy {
        HashMap<String, String>(${pairs.length * 2}).apply {
`

const chunks = Math.ceil(pairs.length / CHUNK)
for (let c = 0; c < chunks; c++) {
  out += `            fillChunk${c}(this)\n`
}
out += `        }
    }
`

for (let c = 0; c < chunks; c++) {
  const slice = pairs.slice(c * CHUNK, (c + 1) * CHUNK)
  out += `\n    private fun fillChunk${c}(m: MutableMap<String, String>) {\n`
  for (const [k, v] of slice) {
    out += `        m["${esc(k)}"] = "${esc(v)}"\n`
  }
  out += `    }\n`
}
out += `}\n`

const target = join(root, 'app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/YuyuStrings.kt')
if (check) {
  // Compared without the order, which depends on the language data of the Node version. The chunk an
  // entry falls into follows from the order, so only the entries and what is around them count.
  const lines = (text) => text.split('\n').sort()
  const wanted = lines(out)
  const found = lines(readFileSync(target, 'utf8'))
  const wantedLines = new Set(wanted)
  const foundLines = new Set(found)
  const missing = wanted.filter((line) => !foundLines.has(line))
  const extra = found.filter((line) => !wantedLines.has(line))
  if (wanted.join('\n') !== found.join('\n')) {
    const shown = [...missing.map((line) => `  + ${line.trim()}`), ...extra.map((line) => `  - ${line.trim()}`)]
    throw new Error(
      `YuyuStrings.kt is not what tools/l10n/generate.mjs gives. Put texts into tools/l10n/android-*.json and run it:\n` +
        shown.slice(0, 40).join('\n')
    )
  }
  console.log(`YuyuStrings.kt matches: ${pairs.length} zh-Hans entries and ${enOverridePairs.length} enOverrides`)
} else {
  writeFileSync(target, out)
  console.log(
    `Generated ${pairs.length} zh-Hans entries and ${enOverridePairs.length} enOverrides in ${target}`
  )
  console.log('Next step: run `node ../../tools/yuyu/android-strings.mjs` to apply Yuyu Code branding and overrides.')
}
