// @ts-check
// Refuses a change that takes something stable away from plugins, or tightens it.
//   node tools/yuyu/plugin-contract.mjs [base]
//   node tools/yuyu/plugin-contract.mjs --preview|--write|--check <tag> <commit> <version>
// Compares packages/plugin-api with the base, the first parent by default: a pull request's merge
// commit has its target branch there. contract.test.ts compares the contract with the code.
// To break plugins on purpose, name the entry under `breaking` in contract.json with the reason,
// as docs/plugins.md describes.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const FOLDER = 'packages/plugin-api'

/**
 * @typedef {import('./plugin-contract.d.mts').PermissionSpec} PermissionSpec
 * @typedef {import('./plugin-contract.d.mts').Entry} Entry
 * @typedef {import('./plugin-contract.d.mts').Direction} Direction
 * @typedef {import('./plugin-contract.d.mts').Limit} Limit
 * @typedef {import('./plugin-contract.d.mts').Contract} Contract
 * @typedef {import('./plugin-contract.d.mts').CheckContractOptions} CheckContractOptions
 * @typedef {import('./plugin-contract.d.mts').CheckContractResult} CheckContractResult
 */

/**
 * Normalizes a permission requirement into an OR-set of accepted permission names, or `null` when
 * no permission is required.
 *
 * @param {unknown} value
 * @returns {{ ok: true, anyOf: Set<string> | null } | { ok: false }}
 */
function normalizePermission(value) {
  if (value === undefined || value === null) return { ok: true, anyOf: null }
  if (typeof value === 'string') {
    return value.length > 0 ? { ok: true, anyOf: new Set([value]) } : { ok: false }
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.length > 0)
  ) {
    return { ok: true, anyOf: new Set(value) }
  }
  return { ok: false }
}

/**
 * Whether changing `permission` from `before` to `after` keeps or loosens access for existing
 * plugins:
 * - `null`/`undefined` may stay `null`/`undefined` (requiring a permission tightens)
 * - any permission or permission set may loosen to `null`/`undefined`
 * - any permission or permission set may expand into an array containing every previous permission
 *
 * @param {unknown} before
 * @param {unknown} after
 * @returns {boolean}
 */
export function isPermissionCompatible(before, after) {
  const prev = normalizePermission(before)
  const next = normalizePermission(after)
  if (!prev.ok || !next.ok) return false
  if (prev.anyOf === null) return next.anyOf === null
  if (next.anyOf === null) return true
  for (const permission of prev.anyOf) {
    if (!next.anyOf.has(permission)) return false
  }
  return true
}

/**
 * @param {unknown} value
 * @param {string} emptyLabel
 * @returns {string}
 */
function formatPermission(value, emptyLabel) {
  if (value === undefined || value === null) return emptyLabel
  if (Array.isArray(value)) return value.length > 0 ? value.join(',') : '[]'
  return String(value)
}

/**
 * @param {Entry} entry
 * @returns {Record<string, unknown>}
 */
function withoutPermission(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'permission'))
}

/**
 * @param {Limit} limit
 * @param {string} name
 * @returns {Direction}
 */
function limitDirection(limit, name) {
  // The original mixed groups predate explicit directions.
  return limit.direction ?? (/Min(?:Ms)?$/.test(name) ? 'minimum' : 'maximum')
}

/**
 * Every entry of a contract with since and stability, by a name such as `calls/app.locale`.
 *
 * @param {Contract} contract
 * @returns {Map<string, Entry>}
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

/**
 * Reads `docs/plugins.md` and every `docs/plugin-api/*.md` file under `rootDir`.
 *
 * @param {string} rootDir
 * @returns {string[]}
 */
export function readPluginDocs(rootDir) {
  const files = [join(rootDir, 'docs/plugins.md')]
  const apiDir = join(rootDir, 'docs/plugin-api')
  if (existsSync(apiDir)) {
    for (const name of readdirSync(apiDir).sort()) {
      if (name.endsWith('.md')) files.push(join(apiDir, name))
    }
  }
  return files.map((file) => readFileSync(file, 'utf8'))
}

/**
 * Extracts inline code spans outside fenced code blocks.
 *
 * @param {readonly string[]} docs
 * @returns {string[]}
 */
function collectInlineCode(docs) {
  /** @type {string[]} */
  const spans = []
  for (const doc of docs) {
    const withoutFences = doc.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')
    for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
      if (match[1]) spans.push(match[1])
    }
  }
  return spans
}

/**
 * @param {readonly string[]} inlineCodes
 * @param {string} short
 * @returns {boolean}
 */
function hasDocumentedCode(inlineCodes, short) {
  const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(?<![A-Za-z0-9_.-])${escaped}(?![A-Za-z0-9_.-])`)
  return inlineCodes.some((code) => pattern.test(code))
}

/**
 * Whether any document names `short` as a standalone identifier inside an inline code span
 * (e.g. `` `terminal` ``, `` `workspace.agents()` ``, or `` `"replyReview": false` ``).
 *
 * @param {readonly string[]} docs
 * @param {string} short
 * @returns {boolean}
 */
export function isDocumented(docs, short) {
  return hasDocumentedCode(collectInlineCode(docs), short)
}

/**
 * Compares two versions of the plugin API contract and reports incompatible changes.
 *
 * @param {CheckContractOptions} options
 * @returns {CheckContractResult}
 */
export function checkContract(options) {
  const { before, now, docs, frozenRemovedFiles = [], keptChangedFiles = [] } = options

  /** @type {Map<string, string>} */
  const problems = new Map()
  /** @type {{ name: string, entry: Entry }[]} */
  const added = []

  const current = entries(now)
  const previous = entries(before)
  for (const [name, old] of previous) {
    const entry = current.get(name)
    if (old.stability !== 'stable') continue
    if (!entry) problems.set(name, 'is stable and was removed')
    else if (entry.stability !== 'stable')
      problems.set(name, 'is stable and may not go back to trial')
    else if (!isPermissionCompatible(old.permission, entry.permission)) {
      problems.set(
        name,
        `needed ${formatPermission(old.permission, 'no permission')}, now ${formatPermission(entry.permission, 'none')}`,
      )
    } else if (entry.since !== old.since) {
      problems.set(name, `arrived in ${old.since}, which may not change`)
    } else if (!isDeepStrictEqual(withoutPermission(entry), withoutPermission(old))) {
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
    const oldEntries = Object.entries(limit.values)
    if (!next) {
      const allMaximum =
        oldEntries.length > 0 &&
        oldEntries.every(([name]) => limitDirection(limit, name) === 'maximum')
      if (!allMaximum) {
        problems.set(`limits/${group}`, 'removed a stable group of limits')
        for (const [name] of oldEntries) {
          const direction = limitDirection(limit, name)
          if (direction !== 'maximum') {
            problems.set(`limits/${group}/${name}`, `is a ${direction} limit that was removed`)
          }
        }
      }
      continue
    }
    if (next.stability !== 'stable' || next.direction !== limit.direction) {
      problems.set(`limits/${group}`, 'removed or redefined a stable group of limits')
    }
    for (const [name, old] of oldEntries) {
      const value = next.values[name]
      const key = `limits/${group}/${name}`
      const direction = limitDirection(limit, name)
      if (value === undefined) {
        if (direction !== 'maximum') {
          problems.set(key, `is a ${direction} limit that was removed`)
        }
      } else if (typeof value !== 'number' || !Number.isFinite(value)) {
        problems.set(key, `was ${old} and must stay a finite number`)
      } else if (
        (direction === 'minimum' && value > old) ||
        (direction === 'maximum' && value < old) ||
        (direction === 'fixed' && value !== old)
      ) {
        problems.set(key, `was ${old} and may not change to ${value} (${direction})`)
      }
    }
  }

  const inlineCodes = collectInlineCode(docs)
  for (const { name, entry } of added) {
    const short = name.split('/').at(-1) ?? name
    const pending = entry.stability === 'trial' && entry.since === 'unreleased'
    if (
      (!pending && !/^\d+\.\d+\.\d+$/.test(entry.since)) ||
      !['stable', 'trial'].includes(entry.stability)
    ) {
      problems.set(name, 'needs a version under `since`, and `stable` or `trial` under `stability`')
    } else if (!hasDocumentedCode(inlineCodes, short)) {
      problems.set(name, 'is new and docs/plugins.md and docs/plugin-api/*.md do not name it')
    }
  }

  for (const file of frozenRemovedFiles) {
    problems.set(file, 'may only be added to')
  }
  for (const file of keptChangedFiles) {
    problems.set(file, 'is a plugin of a past version and may not change')
  }

  // Only what this change adds under `breaking` excuses it; what is there already was for an older one.
  const known = new Set(before.breaking.map((item) => JSON.stringify(item)))
  const allowed = new Map(
    now.breaking
      .filter((item) => !known.has(JSON.stringify(item)))
      .map(({ entry, reason }) => [entry, reason.trim()]),
  )

  /** @type {{ name: string, problem: string, reason: string }[]} */
  const excused = []
  /** @type {{ name: string, problem: string }[]} */
  const refused = []
  for (const [name, problem] of problems) {
    const reason = allowed.get(name)
    if (reason) excused.push({ name, problem, reason })
    else refused.push({ name, problem })
  }

  return { problems, added, excused, refused }
}

/** @param {Contract} contract */
function releaseEntries(contract) {
  const all = entries(contract)
  for (const [name, limit] of Object.entries(contract.limits)) {
    if (limit.since !== undefined) all.set(`limits/${name}`, { ...limit, since: limit.since })
  }
  for (const [group, values] of Object.entries(contract.values)) {
    for (const [name, since] of Object.entries(values)) {
      all.set(`values/${group}/${name}`, { since, stability: 'trial' })
    }
  }
  return all
}

/**
 * Only read committed snapshots. A write applies the resulting edits to a matching checkout.
 * @param {import('./plugin-contract.d.mts').ReleaseOptions} options
 * @returns {Promise<import('./plugin-contract.d.mts').ReleaseResult>}
 */
export async function releaseContract({ rootDir, mode, previous, commit, version }) {
  const { releaseEvidence } = await import('./plugin-contract-source.mjs')
  const { default: semver } = await import('semver')
  if (!['preview', 'write', 'check'].includes(mode)) throw new Error('Invalid release mode')
  if (!/^v\d+\.\d+\.\d+$/.test(previous) || !semver.valid(previous)) {
    throw new Error('Expected a public tag such as v0.2.14')
  }
  if (!/^\d+\.\d+\.\d+$/.test(version) || !semver.valid(version) || !semver.gt(version, previous)) {
    throw new Error('Expected a newer release version without a v prefix')
  }
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const file = `${FOLDER}/contract.json`
  /** @param {string} ref */
  function snapshot(ref) {
    const sha = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
    const source = git('show', `${sha}:${file}`)
    const entries = releaseEntries(JSON.parse(source))
    /** @type {ReturnType<typeof releaseEvidence> | undefined} */
    let evidence
    return {
      source,
      sha,
      entries,
      /** @param {string} path @param {Entry} entry */
      async lookup(path, entry) {
        evidence ??= releaseEvidence(git, sha)
        return (await evidence)(path, entry)
      },
    }
  }
  const target = snapshot(commit)
  const tags = git('tag', '--list', 'v*')
    .trim()
    .split('\n')
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag) && semver.valid(tag) && semver.lte(tag, previous))
    .sort(semver.rcompare)
  if (tags[0] !== previous) throw new Error(`Missing tag ${previous}`)
  const history = [snapshot('refs/tags/' + previous)]
  /** @type {import('./plugin-contract.d.mts').ReleaseResult} */
  const result = { available: [], reserved: [], unknown: [] }
  for (const [path, entry] of target.entries) {
    if (entry.since !== 'unreleased') continue
    try {
      const status = await target.lookup(path, entry)
      if (status.reserved) {
        result.reserved.push({ path, reason: status.reserved })
        continue
      }
      if (status.unknown) throw new Error(status.unknown)
      let since = version
      for (const [index, tag] of tags.entries()) {
        const past = (history[index] ??= snapshot('refs/tags/' + tag))
        const old = past.entries.get(path)
        if (!old) break
        if (old.since !== 'unreleased') {
          if (semver.valid(old.since) !== old.since || semver.gt(old.since, tag)) {
            throw new Error(`Invalid first version in ${tag}`)
          }
          since = old.since
          break
        }
        const prior = await past.lookup(path, old)
        if (prior.unknown) throw new Error(`${tag}: ${prior.unknown}`)
        if (!prior.reserved) since = tag.slice(1)
        const patch = semver.patch(tag)
        if (patch > 0) {
          const earlier = tag.slice(0, tag.lastIndexOf('.') + 1) + (patch - 1)
          if (tags[index + 1] !== earlier) throw new Error(`Missing historical tag ${earlier}`)
        }
      }
      result.available.push({ path, since })
    } catch (error) {
      result.unknown.push({ path, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  if (mode === 'write' && !result.unknown.length && result.available.length) {
    const { parseTree, findNodeAtLocation, applyEdits } = await import('jsonc-parser')
    const tree = parseTree(target.source)
    if (!tree) throw new Error('Invalid contract')
    const edits = result.available.map(({ path, since }) => {
      const keys = path.split('/')
      if (keys[0] !== 'values') keys.push('since')
      const node = findNodeAtLocation(tree, keys)
      if (node?.value !== 'unreleased') throw new Error(`Cannot locate ${path}`)
      return { offset: node.offset, length: node.length, content: JSON.stringify(since) }
    })
    const updated = applyEdits(target.source, edits)
    const contract = join(rootDir, file)
    const actual = readFileSync(contract, 'utf8')
    if (
      git('rev-parse', 'HEAD').trim() !== target.sha ||
      (actual !== target.source && actual !== updated)
    ) {
      throw new Error('Checkout or contract differs from the specified commit')
    }
    if (actual !== updated) writeFileSync(contract, updated)
  }
  return result
}

if (import.meta.main && process.argv[2]?.startsWith('--')) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const [, , flag, previous, commit, version] = process.argv
  const mode = flag.slice(2)
  if ((mode !== 'preview' && mode !== 'check' && mode !== 'write') || process.argv.length !== 6) {
    console.error(
      'Usage: node tools/yuyu/plugin-contract.mjs --preview|--write|--check <tag> <commit> <version>',
    )
    process.exit(1)
  }
  try {
    const result = await releaseContract({ rootDir: root, mode, previous, commit, version })
    console.log(JSON.stringify(result, null, 2))
    process.exitCode =
      result.unknown.length || (mode === 'check' && result.available.length) ? 1 : 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
} else if (import.meta.main) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const base = process.argv[2] ?? 'HEAD^1'
  /** @param {string[]} args */
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })

  /** @type {Contract} */
  const now = JSON.parse(readFileSync(join(root, FOLDER, 'contract.json'), 'utf8'))
  const listed = git('ls-tree', '--name-only', base, `${FOLDER}/contract.json`).trim()
  if (listed === '') {
    console.log(`${base} has no plugin API contract to compare with.`)
    process.exit(0)
  }
  /** @type {Contract} */
  const before = JSON.parse(git('show', `${base}:${FOLDER}/contract.json`))

  // The frozen types only grow, and the plugins kept from a past version stay as they were.
  /** @type {string[]} */
  const frozenRemovedFiles = []
  const frozen = git('diff', '--no-renames', '--numstat', base, '--', `${FOLDER}/stable/v*.d.ts`)
  for (const line of frozen.split('\n')) {
    const [, removed, file] = line.split('\t')
    if (file && Number(removed) > 0) frozenRemovedFiles.push(file.slice(FOLDER.length + 1))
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
  const keptChangedFiles = kept
    .split('\n')
    .filter(Boolean)
    .map((file) => file.slice(FOLDER.length + 1))

  const result = checkContract({
    before,
    now,
    docs: readPluginDocs(root),
    frozenRemovedFiles,
    keptChangedFiles,
  })
  for (const { name, problem, reason } of result.excused) {
    console.log(`Breaks plugins on purpose: ${name} ${problem} (${reason})`)
  }
  for (const { name, problem } of result.refused) {
    console.error(`${name} ${problem}`)
  }
  if (result.refused.length > 0) {
    console.error(
      '\nInstalled plugins rely on these. Keep them and add the new behavior under a new name; see' +
        ' "Versions and compatibility" in docs/plugins.md.',
    )
    process.exit(1)
  }
  console.log(
    `The plugin API keeps all that ${base} has${result.added.length ? `, and adds ${result.added.length}` : ''}.`,
  )
}
