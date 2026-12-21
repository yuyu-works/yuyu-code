// Refuses a change that takes something stable away from plugins, or tightens it.
//   node tools/yuyu/plugin-contract.mjs [base]
// Compares packages/plugin-api with the base, the first parent by default: a pull request's merge
// commit has its target branch there. contract.test.ts compares the contract with the code.
// To break plugins on purpose, name the entry under `breaking` in contract.json with the reason,
// as docs/plugins.md describes.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const FOLDER = 'packages/plugin-api'
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const base = process.argv[2] ?? 'HEAD^1'

/** @param {string[]} args */
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })

/**
 * @typedef {{ since: string, stability: string, permission?: string | null, risk?: string }} Entry
 * @typedef {'maximum' | 'minimum' | 'fixed'} Direction
 * @typedef {{ stability: string, direction?: Direction, values: Record<string, number> }} Limit
 * @typedef {{
 *   api: number
 *   format: number
 *   platforms?: Record<string, Entry>
 *   capabilities?: Record<string, Entry>
 *   components?: Record<string, Entry>
 *   policies?: Record<string, Entry>
 *   permissions: Record<string, Entry>
 *   calls: Record<string, Entry>
 *   events: Record<string, Entry>
 *   fields: Record<string, Record<string, Entry>>
 *   values: Record<string, Record<string, string>>
 *   limits: Record<string, Limit>
 *   breaking: { entry: string, reason: string }[]
 * }} Contract
 */

/** @type {Contract} */
const now = JSON.parse(readFileSync(join(root, FOLDER, 'contract.json'), 'utf8'))
const listed = git('ls-tree', '--name-only', base, `${FOLDER}/contract.json`).trim()
if (listed === '') {
  console.log(`${base} has no plugin API contract to compare with.`)
  process.exit(0)
}
/** @type {Contract} */
const before = JSON.parse(git('show', `${base}:${FOLDER}/contract.json`))

/** @type {Map<string, string>} */
const problems = new Map()
/** @type {{ name: string, entry: Entry }[]} */
const added = []

/**
 * Every entry of a contract with since and stability, by a name such as `calls/app.locale`.
 * @param {Contract} contract
 */
function entries(contract) {
  /** @type {Map<string, Entry>} */
  const all = new Map()
  const tables = /** @type {const} */ ([
    'permissions',
    'calls',
    'events',
    'platforms',
    'capabilities',
    'components',
    'policies',
  ])
  for (const kind of tables) {
    for (const [name, entry] of Object.entries(contract[kind] ?? {})) {
      all.set(`${kind}/${name}`, entry)
    }
  }
  for (const [group, fields] of Object.entries(contract.fields)) {
    for (const [name, entry] of Object.entries(fields)) all.set(`fields/${group}/${name}`, entry)
  }
  return all
}

const current = entries(now)
const previous = entries(before)
for (const [name, old] of previous) {
  const entry = current.get(name)
  if (old.stability !== 'stable') continue
  if (!entry) problems.set(name, 'is stable and was removed')
  else if (entry.stability !== 'stable')
    problems.set(name, 'is stable and may not go back to trial')
  else if (entry.permission !== old.permission) {
    problems.set(
      name,
      `needed ${old.permission ?? 'no permission'}, now ${entry.permission ?? 'none'}`,
    )
  } else if (entry.since !== old.since) {
    problems.set(name, `arrived in ${old.since}, which may not change`)
  } else if (!isDeepStrictEqual(entry, old)) {
    problems.set(name, 'changed stable metadata, including its type, defaults, risk or policy')
  }
}
for (const [name, entry] of current) {
  if (entry.since === 'unreleased' && entry.stability !== 'trial') {
    problems.set(name, 'only trial entries may be unreleased')
  }
  if (!previous.has(name)) added.push({ name, entry })
}

for (const [group, values] of Object.entries(before.values)) {
  for (const value of Object.keys(values)) {
    if (now.values[group]?.[value] === undefined) {
      problems.set(`values/${group}/${value}`, 'is accepted and was removed')
    }
  }
}
for (const [group, limit] of Object.entries(before.limits)) {
  if (limit.stability !== 'stable') continue
  const next = now.limits[group]
  if (next?.stability !== 'stable' || next.direction !== limit.direction) {
    problems.set(`limits/${group}`, 'removed or redefined a stable group of limits')
  }
  for (const [name, old] of Object.entries(limit.values)) {
    const value = next?.values[name]
    const key = `limits/${group}/${name}`
    // The original mixed groups predate explicit directions.
    const direction = limit.direction ?? (/Min(?:Ms)?$/.test(name) ? 'minimum' : 'maximum')
    if (value === undefined) problems.set(key, 'is a limit that was removed')
    else if (
      (direction === 'minimum' && value > old) ||
      (direction === 'maximum' && value < old) ||
      (direction === 'fixed' && value !== old)
    ) {
      problems.set(key, `was ${old} and may not change to ${value} (${direction})`)
    }
  }
}

const docs = readFileSync(join(root, 'docs/plugins.md'), 'utf8')
for (const { name, entry } of added) {
  const short = name.split('/').at(-1) ?? name
  const pending = entry.stability === 'trial' && entry.since === 'unreleased'
  if (
    (!pending && !/^\d+\.\d+\.\d+$/.test(entry.since)) ||
    !['stable', 'trial'].includes(entry.stability)
  ) {
    problems.set(name, 'needs a version under `since`, and `stable` or `trial` under `stability`')
  } else if (!docs.includes(`\`${short}\``)) {
    problems.set(name, 'is new and docs/plugins.md does not name it')
  }
}

// The frozen types only grow, and the plugins kept from a past version stay as they were.
const frozen = git('diff', '--no-renames', '--numstat', base, '--', `${FOLDER}/stable/v*.d.ts`)
for (const line of frozen.split('\n')) {
  const [, removed, file] = line.split('\t')
  if (Number(removed) > 0) problems.set(file.slice(FOLDER.length + 1), 'may only be added to')
}
const kept = git(
  'diff',
  '--no-renames',
  '--name-only',
  '--diff-filter=a',
  base,
  '--',
  `${FOLDER}/compat`,
  `:(exclude)${FOLDER}/compat/trial`,
)
for (const file of kept.split('\n').filter(Boolean)) {
  problems.set(file.slice(FOLDER.length + 1), 'is a plugin of a past version and may not change')
}

// Only what this change adds under `breaking` excuses it; what is there already was for an older one.
const known = new Set(before.breaking.map((item) => JSON.stringify(item)))
const allowed = new Map(
  now.breaking
    .filter((item) => !known.has(JSON.stringify(item)))
    .map(({ entry, reason }) => [entry, reason.trim()]),
)
let refused = 0
for (const [name, problem] of problems) {
  const reason = allowed.get(name)
  if (reason) console.log(`Breaks plugins on purpose: ${name} ${problem} (${reason})`)
  else {
    refused++
    console.error(`${name} ${problem}`)
  }
}
if (refused > 0) {
  console.error(
    '\nInstalled plugins rely on these. Keep them and add the new behavior under a new name; see' +
      ' "Versions and compatibility" in docs/plugins.md.',
  )
  process.exit(1)
}
console.log(
  `The plugin API keeps all that ${base} has${added.length ? `, and adds ${added.length}` : ''}.`,
)
