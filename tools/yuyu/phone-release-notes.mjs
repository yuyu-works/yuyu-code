#!/usr/bin/env node
// Generates Android and HarmonyOS "What's new" release notes from tools/yuyu/phone-release-notes.json.
//
//   node tools/yuyu/phone-release-notes.mjs                  # generate both outputs
//   node tools/yuyu/phone-release-notes.mjs --check          # validate source and verify outputs match
//   node tools/yuyu/phone-release-notes.mjs --release X.Y.Z  # pre-release check: first entry on both platforms is X.Y.Z
//
// --release is meant to be run manually before cutting a release; it is intentionally not wired
// into any release workflow.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export const SOURCE_REL = 'tools/yuyu/phone-release-notes.json'
export const ANDROID_OUT_REL = 'apps/android/app/src/main/assets/release-notes.json'
export const HARMONY_OUT_REL = 'apps/harmonyos/yuyu_kit/src/main/ets/yuyu/ReleaseNotesData.ts'

const PLATFORMS = ['android', 'harmonyos']
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISSUE_NUMBER_RE = /#\d+/

function compareVersions(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

function isValidIsoDate(value) {
  const match = ISO_DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

/** Validates the release notes source object and returns a list of human-readable errors. */
export function validateReleaseNotes(source) {
  const errors = []
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return ['Release notes source must be a JSON object with "android" and "harmonyos" arrays']
  }

  for (const platform of PLATFORMS) {
    const list = source[platform]
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${platform}: must be a non-empty array`)
      continue
    }
    let prevVersion = null
    let prevDate = null

    for (let i = 0; i < list.length; i++) {
      const entry = list[i]
      const loc = `${platform}[${i}]`
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`${loc}: entry must be an object`)
        continue
      }

      const version = entry.version
      const label = typeof version === 'string' && version ? `${platform} ${version}` : loc
      if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
        errors.push(`${loc}: version must match X.Y.Z, got ${JSON.stringify(version)}`)
      } else {
        if (prevVersion !== null && compareVersions(version, prevVersion) >= 0) {
          errors.push(
            `${label}: versions must strictly decrease (${prevVersion} followed by ${version})`,
          )
        }
        prevVersion = version
      }

      const date = entry.date
      if (typeof date !== 'string' || !isValidIsoDate(date)) {
        errors.push(`${label}: date must be a valid YYYY-MM-DD date, got ${JSON.stringify(date)}`)
      } else {
        if (prevDate !== null && date > prevDate) {
          errors.push(`${label}: dates must not move backward (${prevDate} followed by ${date})`)
        }
        prevDate = date
      }

      const enValid = Array.isArray(entry.en) && entry.en.length > 0
      const zhValid = Array.isArray(entry.zh) && entry.zh.length > 0
      if (!enValid) errors.push(`${label}: "en" must be a non-empty array`)
      if (!zhValid) errors.push(`${label}: "zh" must be a non-empty array`)
      if (enValid && zhValid && entry.en.length !== entry.zh.length) {
        errors.push(
          `${label}: "en" (${entry.en.length}) and "zh" (${entry.zh.length}) must have the same number of items`,
        )
      }

      for (const lang of ['en', 'zh']) {
        if (!Array.isArray(entry[lang])) continue
        for (let j = 0; j < entry[lang].length; j++) {
          const item = entry[lang][j]
          if (typeof item !== 'string' || item.trim().length === 0) {
            errors.push(`${label} ${lang}[${j}]: item must be a non-empty string`)
            continue
          }
          if (ISSUE_NUMBER_RE.test(item)) {
            errors.push(`${label} ${lang}[${j}]: must not contain issue numbers (${item})`)
          }
        }
      }
    }
  }
  return errors
}

/** Checks that the first entry on both Android and HarmonyOS matches `targetVersion`. */
export function checkReleaseVersion(source, targetVersion) {
  if (typeof targetVersion !== 'string' || !SEMVER_RE.test(targetVersion)) {
    return [`Invalid release version ${JSON.stringify(targetVersion)}: expected X.Y.Z`]
  }
  const errors = []
  for (const platform of PLATFORMS) {
    const first = Array.isArray(source?.[platform]) ? source[platform][0]?.version : undefined
    if (first !== targetVersion) {
      errors.push(
        `${platform}: release notes for ${targetVersion} have not been written yet (latest is ${first ?? 'none'})`,
      )
    }
  }
  return errors
}

/** Renders Android's bundled assets/release-notes.json from the validated source object. */
export function renderAndroidJson(source) {
  return JSON.stringify(source.android, null, 2) + '\n'
}

/** Renders HarmonyOS's yuyu_kit ReleaseNotesData.ts from the validated source object. */
export function renderHarmonyTs(source) {
  const indentList = (items) => items.map((item) => `      ${JSON.stringify(item)},`).join('\n')
  const entries = source.harmonyos
    .map(
      (entry) => `  {
    version: ${JSON.stringify(entry.version)},
    date: ${JSON.stringify(entry.date)},
    en: [
${indentList(entry.en)}
    ],
    zh: [
${indentList(entry.zh)}
    ],
  },`,
    )
    .join('\n')

  return `// Generated by node tools/yuyu/phone-release-notes.mjs. Do not edit.

export interface HarmonyReleaseNote {
  version: string;
  date: string;
  en: string[];
  zh: string[];
}

export const HARMONY_RELEASE_NOTES: HarmonyReleaseNote[] = [
${entries}
];
`
}

function parseCliArgs(argv) {
  let check = false
  let release = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') {
      check = true
    } else if (arg === '--release') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('--release requires a version argument (X.Y.Z)')
      }
      release = next
      i++
    } else if (arg.startsWith('--release=')) {
      release = arg.slice('--release='.length)
      if (!release) throw new Error('--release requires a version argument (X.Y.Z)')
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { check, release }
}

/** Executes generation, `--check`, or `--release X.Y.Z` against `root` (defaults to repo root). */
export function runPhoneReleaseNotes(argv, root = REPO_ROOT) {
  const { check, release } = parseCliArgs(argv)
  const sourcePath = resolve(root, SOURCE_REL)
  let source
  try {
    source = JSON.parse(readFileSync(sourcePath, 'utf8'))
  } catch (err) {
    return {
      ok: false,
      errors: [`Failed to read ${SOURCE_REL}: ${err instanceof Error ? err.message : String(err)}`],
    }
  }

  const errors = validateReleaseNotes(source)
  if (errors.length > 0) {
    return { ok: false, errors }
  }

  if (release !== null) {
    const releaseErrors = checkReleaseVersion(source, release)
    if (releaseErrors.length > 0) {
      return { ok: false, errors: releaseErrors }
    }
  }

  const outputs = [
    [ANDROID_OUT_REL, renderAndroidJson(source)],
    [HARMONY_OUT_REL, renderHarmonyTs(source)],
  ]

  if (check || release !== null) {
    const drift = []
    for (const [rel, expected] of outputs) {
      const fullPath = resolve(root, rel)
      if (!existsSync(fullPath) || readFileSync(fullPath, 'utf8') !== expected) {
        drift.push(
          `${rel} does not match ${SOURCE_REL}: run node tools/yuyu/phone-release-notes.mjs`,
        )
      }
    }
    if (drift.length > 0) return { ok: false, errors: drift }
    return {
      ok: true,
      message:
        release !== null
          ? `release notes ready for ${release}`
          : `android (${source.android.length}) and harmonyos (${source.harmonyos.length}) release notes match`,
    }
  }

  for (const [rel, content] of outputs) {
    const fullPath = resolve(root, rel)
    mkdirSync(dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
  }
  return {
    ok: true,
    message: `wrote ${source.android.length} Android and ${source.harmonyos.length} HarmonyOS releases`,
  }
}

function resolveEntryPath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolveEntryPath(process.argv[1])).href) {
  let result
  try {
    result = runPhoneReleaseNotes(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  if (!result.ok) {
    for (const line of result.errors) console.error(line)
    process.exit(1)
  }
  console.log(result.message)
}
