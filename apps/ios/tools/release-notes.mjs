// Checks that YuyuKit's bundled ReleaseNotes.json is well-formed, uses characters App Store
// Connect accepts, stays ordered newest-first, and matches Xcode's MARKETING_VERSION and
// CURRENT_PROJECT_VERSION. Can also print the newest build's notes one line per item for
// TestFlight. On Node.js 24 or later:
//
//   node apps/ios/tools/release-notes.mjs
//   node apps/ios/tools/release-notes.mjs --print en-US
//   node apps/ios/tools/release-notes.mjs --print zh-Hans

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { noteProblems } from './testflight-notes.mjs'

export const DEFAULT_PROJECT_PATH = resolve(
  import.meta.dirname,
  '../YuyuCode.xcodeproj/project.pbxproj',
)

export const DEFAULT_NOTES_PATH = resolve(
  import.meta.dirname,
  '../Packages/YuyuKit/Sources/YuyuKit/Resources/ReleaseNotes.json',
)

const LOCALE_FIELD = {
  'en-US': 'en',
  'zh-Hans': 'zh',
}

/// Reads the single MARKETING_VERSION and CURRENT_PROJECT_VERSION from project.pbxproj.
export function readProjectVersion(projectPath = DEFAULT_PROJECT_PATH) {
  const project = readFileSync(projectPath, 'utf8')
  const readSingle = (key) => {
    const values = new Set(
      [...project.matchAll(new RegExp(`\\b${key}\\s*=\\s*"?([^";\\s]+)"?;`, 'g'))].map((m) => m[1]),
    )
    if (values.size !== 1) {
      throw new Error(
        `Expected one ${key} in project.pbxproj, found ${[...values].join(', ') || 'none'}`,
      )
    }
    return [...values][0]
  }
  return {
    version: readSingle('MARKETING_VERSION'),
    build: readSingle('CURRENT_PROJECT_VERSION'),
  }
}

function isValidDate(value) {
  if (typeof value !== 'string') return false
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day
  )
}

function isPositiveIntegerString(value) {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value)
}

function entryLabel(entry, index) {
  if (typeof entry.version === 'string' && entry.version && typeof entry.build === 'string' && entry.build) {
    return `${entry.version} (${entry.build})`
  }
  return `entry #${index + 1}`
}

/// Validates parsed ReleaseNotes.json entries against the schema, ordering, TestFlight character
/// rules, and Xcode's current marketing version and build number. Returns a list of problem lines.
export function validateEntries(entries, project) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return ['ReleaseNotes.json must be a non-empty JSON array']
  }

  const problems = []

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`ReleaseNotes.json entry #${i + 1} must be an object`)
      continue
    }
    const label = entryLabel(entry, i)

    if (typeof entry.version !== 'string' || entry.version.length === 0 || entry.version.trim() !== entry.version) {
      problems.push(`ReleaseNotes.json ${label}: "version" must be a non-empty string without surrounding spaces`)
    }
    if (!isPositiveIntegerString(entry.build)) {
      problems.push(`ReleaseNotes.json ${label}: "build" must be a positive integer string`)
    }
    if (!isValidDate(entry.date)) {
      problems.push(`ReleaseNotes.json ${label}: "date" must be a valid YYYY-MM-DD date`)
    }

    for (const [field, locale] of [
      ['en', 'en-US'],
      ['zh', 'zh-Hans'],
    ]) {
      const list = entry[field]
      if (!Array.isArray(list) || list.length === 0) {
        problems.push(`ReleaseNotes.json ${label}: "${field}" must be a non-empty array of strings`)
        continue
      }
      let allStrings = true
      list.forEach((line, lineIndex) => {
        if (typeof line !== 'string') {
          allStrings = false
          problems.push(`ReleaseNotes.json ${label}: "${field}" item #${lineIndex + 1} must be a string`)
          return
        }
        if (line.trim().length === 0) {
          problems.push(`ReleaseNotes.json ${label}: "${field}" item #${lineIndex + 1} is empty`)
        }
        if (/[\r\n]/.test(line)) {
          problems.push(`ReleaseNotes.json ${label}: "${field}" item #${lineIndex + 1} must be a single line`)
        }
      })
      if (allStrings) {
        for (const problem of noteProblems(locale, list.join('\n'))) {
          problems.push(`ReleaseNotes.json ${label}: ${problem}`)
        }
      }
    }

    if (Array.isArray(entry.en) && Array.isArray(entry.zh) && entry.en.length !== entry.zh.length) {
      problems.push(
        `ReleaseNotes.json ${label}: "en" (${entry.en.length}) and "zh" (${entry.zh.length}) must have the same number of entries`,
      )
    }

    if (i > 0) {
      const prev = entries[i - 1]
      if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
        if (isPositiveIntegerString(prev.build) && isPositiveIntegerString(entry.build)) {
          if (BigInt(prev.build) <= BigInt(entry.build)) {
            problems.push(
              `ReleaseNotes.json builds must be strictly descending from newest to oldest: ${prev.build} comes before ${entry.build}`,
            )
          }
        }
        if (isValidDate(prev.date) && isValidDate(entry.date) && prev.date < entry.date) {
          problems.push(
            `ReleaseNotes.json dates must not move forward from newest to oldest: ${prev.date} (${prev.build ?? `#${i}`}) comes before ${entry.date} (${entry.build ?? `#${i + 1}`})`,
          )
        }
      }
    }
  }

  const first = entries[0]
  if (project && first && typeof first === 'object' && !Array.isArray(first)) {
    if (first.version !== project.version || first.build !== project.build) {
      if (first.version === project.version) {
        problems.push(
          `CURRENT_PROJECT_VERSION is ${project.build}, but ReleaseNotes.json does not have an entry for ${project.version} (${project.build}) yet (top entry is ${first.build ?? 'missing'}). Add ${project.version} (${project.build}) at the top of ReleaseNotes.json.`,
        )
      } else {
        problems.push(
          `Xcode project is at ${project.version} (${project.build}), but ReleaseNotes.json starts at ${first.version ?? 'missing'} (${first.build ?? 'missing'}). Add ${project.version} (${project.build}) at the top of ReleaseNotes.json.`,
        )
      }
    }
  }

  return problems
}

/// Loads and checks the project version and ReleaseNotes.json, throwing with all problems found.
export function checkReleaseNotes({
  projectPath = DEFAULT_PROJECT_PATH,
  notesPath = DEFAULT_NOTES_PATH,
} = {}) {
  const project = readProjectVersion(projectPath)
  let entries
  try {
    entries = JSON.parse(readFileSync(notesPath, 'utf8'))
  } catch (error) {
    throw new Error(`Failed to parse ReleaseNotes.json: ${error.message}`)
  }
  const problems = validateEntries(entries, project)
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return { project, entries }
}

/// Formats the newest build's release notes for a TestFlight locale, one item per line.
export function formatReleaseNotes(entries, locale) {
  const field = LOCALE_FIELD[locale]
  if (!field) {
    throw new Error(`Unsupported locale "${locale}". Expected en-US or zh-Hans.`)
  }
  return entries[0][field].join('\n')
}

function parseArgs(argv) {
  const options = {
    printLocale: null,
    projectPath: DEFAULT_PROJECT_PATH,
    notesPath: DEFAULT_NOTES_PATH,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--print') {
      const locale = argv[i + 1]
      if (!locale || locale.startsWith('--')) throw new Error('--print requires a locale (en-US or zh-Hans)')
      options.printLocale = locale
      i += 1
    } else if (arg.startsWith('--print=')) {
      options.printLocale = arg.slice('--print='.length)
    } else if (arg === '--project') {
      const path = argv[i + 1]
      if (!path) throw new Error('--project requires a path')
      options.projectPath = resolve(path)
      i += 1
    } else if (arg === '--notes') {
      const path = argv[i + 1]
      if (!path) throw new Error('--notes requires a path')
      options.notesPath = resolve(path)
      i += 1
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { printLocale, projectPath, notesPath } = parseArgs(process.argv.slice(2))
    const { project, entries } = checkReleaseNotes({ projectPath, notesPath })
    if (printLocale !== null) {
      process.stdout.write(`${formatReleaseNotes(entries, printLocale)}\n`)
    } else {
      console.log(
        `ReleaseNotes.json matches ${project.version} (${project.build}) (${entries.length} releases, fine)`,
      )
    }
  } catch (error) {
    // Each line of its own, as a GitHub Actions annotation ends with its line.
    const mark = process.env.GITHUB_ACTIONS ? '::error::' : ''
    for (const line of error.message.split('\n')) console.error(`${mark}${line}`)
    process.exitCode = 1
  }
}
