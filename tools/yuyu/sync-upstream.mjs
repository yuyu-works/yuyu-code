// Merge the six upstream releases using the public commits in upstream-bases.json.
// status exits 4 when a release is available. merge exits 3 for conflicts to resolve
// and commit before resuming on the same sync/ branch. Other errors exit 1.
// merge takes every upstream, or only the ones named after it, such as merge main relay.

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brandStrings, STRINGS } from './android-strings.mjs'
import {
  brandHarmonyStrings,
  STRINGS as HARMONYOS_STRINGS,
  writeHarmonyStringsBaselineFromDisk,
} from './harmonyos-strings.mjs'
import { renamedTree } from './rename-upstream.mjs'
import { brandCatalogs, CATALOGS } from './ios-strings.mjs'

const UPSTREAMS = [
  { name: 'main', label: 'Kettu', remote: 'upstream', tags: 'kettu/', repo: 'KettuAI/Kettu' },
  {
    name: 'ios',
    label: 'Kettu iOS',
    remote: 'upstream-ios',
    tags: 'kettu-ios/',
    repo: 'KettuAI/ios',
    prefix: 'apps/ios',
  },
  {
    name: 'android',
    label: 'Kettu Android',
    remote: 'upstream-android',
    tags: 'kettu-android/',
    repo: 'KettuAI/android',
    prefix: 'apps/android',
  },
  {
    name: 'harmonyos',
    label: 'Kettu HarmonyOS',
    remote: 'upstream-harmonyos',
    tags: 'kettu-harmonyos/',
    repo: 'KettuAI/harmonyos',
    prefix: 'apps/harmonyos',
  },
  {
    name: 'relay',
    label: 'Kettu relay',
    remote: 'upstream-relay',
    tags: 'kettu-relay/',
    repo: 'KettuAI/relay',
    prefix: 'services/relay',
  },
  {
    name: 'extension',
    label: 'Kettu extension',
    remote: 'upstream-extension',
    tags: 'kettu-extension/',
    repo: 'KettuAI/browser-extension',
    prefix: 'apps/browser-extension',
  },
]

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const gitOk = (...args) => {
  try {
    execFileSync('git', args, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const root = git('rev-parse', '--show-toplevel')
process.chdir(root)

/** A release's version, or null for a tag that is not a release, such as v0.2.0-beta.1. */
function version(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:\+(\d+))?$/.exec(tag)
  return match ? match.slice(1).map((part) => Number(part ?? 0)) : null
}

function newer(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** The upstream's releases, newest first, as full tag names. */
function releases(upstream) {
  return git('tag', '-l', `${upstream.tags}*`)
    .split('\n')
    .filter(Boolean)
    .map((tag) => ({ tag, version: version(tag.slice(upstream.tags.length)) }))
    .filter((release) => release.version)
    .sort((a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0))
}

const isAncestor = (a, b) => gitOk('merge-base', '--is-ancestor', a, b)
const count = (range) => Number(git('rev-list', '--count', range))
const BASES = 'tools/yuyu/upstream-bases.json'
const KETTU = 'src/shared/yuyu/kettu-version.ts'

function readBases(ref) {
  const bases = JSON.parse(git('show', `${ref}:${BASES}`))
  for (const { name } of UPSTREAMS) {
    if (typeof bases[name] !== 'string' || !/^[0-9a-f]{40}$/.test(bases[name]))
      throw new Error(`Invalid ${name} commit in ${ref}:${BASES}`)
  }
  return bases
}

/**
 * The dev commit a release was squashed from, which its subject names as "promote dev (1a2b3c4)",
 * or null when it names none, dev does not hold it or its files are not the release's.
 */
function promoted(raw) {
  const [, dev] =
    /promote dev \(([0-9a-f]{7,40})\)/.exec(git('log', '-1', '--format=%s', raw)) ?? []
  if (!dev || !gitOk('cat-file', '-e', `${dev}^{commit}`)) return null
  return gitOk('diff', '--quiet', dev, raw) ? dev : null
}

// Compare raw public commits. A base may also be a commit of upstream's dev that a release was
// squashed from later. A squash or a subtree import need not make them ancestors of HEAD.
function nextRelease(upstream, last) {
  const [latest] = releases(upstream)
  if (!latest) throw new Error(`No release tags found for ${upstream.repo}`)
  const raw = git('rev-parse', `refs/tags/${latest.tag}^{commit}`)
  if (!gitOk('cat-file', '-e', `${last}^{commit}`))
    throw new Error(`Missing ${upstream.repo} commit ${last}. Fetch its full release history.`)
  const dev = promoted(raw)
  if (isAncestor(raw, last) || (dev && isAncestor(dev, last))) return null
  const from = [raw, dev].find((commit) => commit && isAncestor(last, commit))
  if (!from)
    throw new Error(
      `${latest.tag} does not descend from ${last}. Check ${BASES} and the release history.`,
    )
  return { tag: latest.tag, raw, ahead: count(`${last}..${from}`) }
}

// Neither snapshot names the upstream commit as a parent, so its history never enters ours.
function snapshot(upstream, tree, raw, previous) {
  const parents = previous ? ['-p', previous] : []
  return git(
    'commit-tree',
    tree,
    ...parents,
    '-m',
    `chore(sync): map ${upstream.label} paths and symbols`,
    '-m',
    `Yuyu-upstream: ${upstream.name} ${raw}`,
  )
}

function prepare(upstream, last, raw) {
  const base = snapshot(upstream, renamedTree(last, upstream.prefix), last)
  const tip = snapshot(upstream, renamedTree(raw, upstream.prefix), raw, base)
  return { base, tip }
}

/**
 * The files a release changes since the last sync that .gitattributes keeps as ours (merge=ours):
 * the icons and pictures we draw, the text we wrote and our update keys, which the merge leaves as
 * they are, and new ones it brings in.
 */
function keptFiles(base, tip) {
  const changed = git('diff', '--name-only', base, tip).split('\n').filter(Boolean)
  if (!changed.length) return []
  const attributes = execFileSync('git', ['check-attr', '--stdin', 'merge'], {
    input: `${changed.join('\n')}\n`,
    encoding: 'utf8',
  })
  return attributes
    .split('\n')
    .filter((line) => line.endsWith(': merge: ours'))
    .map((line) => line.slice(0, -': merge: ours'.length))
}

function fetchReleases(upstreams) {
  git('fetch', '--quiet', '--no-tags', '--no-prune-tags', 'origin')
  const remotes = new Set(git('remote').split('\n'))
  for (const upstream of upstreams) {
    const source = remotes.has(upstream.remote)
      ? upstream.remote
      : `https://github.com/${upstream.repo}.git`
    // Drop withdrawn releases only in this upstream's namespace. Ignore configured
    // tag pruning and extra ref mappings that could affect unrelated local tags.
    git(
      'fetch',
      '--quiet',
      '--no-tags',
      '--prune',
      '--no-prune-tags',
      '--refmap=',
      source,
      `refs/tags/v*:refs/tags/${upstream.tags}v*`,
      // Only to place a base taken from dev: a merge still takes releases alone.
      `+refs/heads/dev:refs/yuyu-upstream/${upstream.name}/dev`,
    )
  }
}

function status() {
  fetchReleases(UPSTREAMS)
  const bases = readBases('origin/main')
  let pending = 0
  for (const upstream of UPSTREAMS) {
    const last = bases[upstream.name]
    const release = nextRelease(upstream, last)
    if (!release) {
      console.log(`${upstream.label}: up to date at ${last}`)
      continue
    }
    pending++
    const { tag, ahead } = release
    console.log(`${upstream.label}: ${tag} is new, ${ahead} commits past ${last}`)
    console.log(
      `  https://github.com/${upstream.repo}/releases/tag/${tag.slice(upstream.tags.length)}`,
    )
  }
  return pending ? 4 : 0
}

/** Each app's files of upstream's text, under its folder, and what writes Yuyu Code into them. */
const TEXT = {
  ios: { files: CATALOGS, brand: brandCatalogs },
  android: { files: STRINGS, brand: brandStrings },
  harmonyos: {
    files: HARMONYOS_STRINGS,
    brand: brandHarmonyStrings,
    writeBaseline: writeHarmonyStringsBaselineFromDisk,
    extraAdd: ['tools/yuyu/harmonyos-strings-baseline.json'],
  },
}

/**
 * After a merge of the iOS, Android or HarmonyOS app, its files of upstream's text become
 * upstream's again with Yuyu Code written into them by ios-strings.mjs, android-strings.mjs or
 * harmonyos-strings.mjs, which also settles any conflict in them.
 */
function rebrandStrings(upstream, tip, raw) {
  const text = TEXT[upstream.name]
  if (!text) return
  const paths = text.files.map((path) => join(upstream.prefix, path))
  for (const path of paths) {
    writeFileSync(path, execFileSync('git', ['show', `${tip}:${path}`], { maxBuffer: 1 << 28 }))
  }
  if (text.writeBaseline) text.writeBaseline(raw)
  text.brand()
  git('add', '--', ...paths, ...(text.extraAdd ?? []))
}

/** The app's record of the Kettu release it is built on, which a test holds to upstream-bases.json. */
function recordKettu(name, raw) {
  const before = readFileSync(KETTU, 'utf8')
  const after = before
    .replace(/(?<=^export const KETTU_VERSION = ')[^']*(?=')/m, name.slice(1))
    .replace(/(?<=^export const KETTU_COMMIT = ')[^']*(?=')/m, raw)
  if (!after.includes(`'${name.slice(1)}'`) || !after.includes(`'${raw}'`))
    throw new Error(`${KETTU} no longer holds KETTU_VERSION and KETTU_COMMIT`)
  writeFileSync(KETTU, after)
}

/** The upstreams the arguments name, in the order they merge, or all of them for no argument. */
function selected(names) {
  const known = UPSTREAMS.map(({ name }) => name)
  const unknown = names.filter((name) => !known.includes(name))
  if (unknown.length)
    throw new Error(`Unknown upstream ${unknown.join(', ')}. Use ${known.join(', ')}.`)
  return names.length ? UPSTREAMS.filter(({ name }) => names.includes(name)) : UPSTREAMS
}

function merge(names) {
  const upstreams = selected(names)
  if (git('ls-files', '--unmerged')) {
    console.error('A release is under way: resolve it and commit, then run merge again.')
    return 1
  }
  if (git('status', '--porcelain')) {
    console.error('The working tree has changes; commit or stash them first.')
    return 1
  }
  fetchReleases(upstreams)
  let branch = git('branch', '--show-current')
  if (branch === 'main') {
    const day = `sync/${new Date().toISOString().slice(0, 10)}`
    const taken = (name) =>
      gitOk('rev-parse', '--verify', '--quiet', `refs/heads/${name}`) ||
      gitOk('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`)
    branch = day
    for (let n = 2; taken(branch); n++) branch = `${day}-${n}`
    git('switch', '--quiet', '-c', branch, 'origin/main')
    console.log(`On a new branch ${branch} from origin/main`)
  } else if (!branch.startsWith('sync/')) {
    console.error(`Run it on main or on a sync/ branch, not on ${branch}.`)
    return 1
  }
  const bases = readBases('HEAD')
  for (const upstream of upstreams) {
    const last = bases[upstream.name]
    const release = nextRelease(upstream, last)
    if (!release) continue
    const { tag, raw, ahead } = release
    const name = tag.slice(upstream.tags.length)
    const subject = `chore(sync): merge ${upstream.label} ${name}`
    const body = [
      upstream.prefix
        ? `Brings ${upstream.repo} ${name} into ${upstream.prefix}.`
        : `Brings ${upstream.repo} ${name}.`,
      `Release: https://github.com/${upstream.repo}/releases/tag/${name}`,
    ].join('\n\n')
    const { base, tip } = prepare(upstream, last, raw)
    console.log(`Merging ${upstream.label} ${name} (${ahead} commits)`)
    const kept = keptFiles(base, tip)
    if (kept.length) {
      console.log(
        `  It changes ${kept.length} of the files we keep as ours. For a picture we draw, if it changed what it shows or added one, run tools/yuyu/brand/build.mjs again; for a README, read the change and carry over what applies:\n    ${kept.join('\n    ')}`,
      )
    }
    // Only root workflows can run when a sync branch is pushed or a PR is opened.
    const workflows = upstream.prefix
      ? []
      : git('diff', '--no-renames', '--name-only', base, tip, '--', '.github/workflows')
          .split('\n')
          .filter(Boolean)
    if (workflows.length) {
      console.warn(
        `  Review these workflow changes before pushing. Remove unexpected workflows and check triggers, runners, permissions and secret access:\n    ${workflows.join('\n    ')}`,
      )
    }
    // A three-way merge of what changed from base to tip, which leaves one commit of our own.
    const pick = ['-c', 'merge.ours.driver=true', 'cherry-pick', '--no-commit', tip]
    try {
      execFileSync('git', pick, { stdio: ['ignore', 'ignore', 'inherit'] })
    } catch {
      if (!git('ls-files', '--unmerged')) throw new Error(`Applying ${tag} failed`)
    }
    // A merge driver misses additions and modify/delete conflicts. This directory is
    // generated entirely from our own artwork, including the choice cards.
    if (upstream.name === 'main') {
      const dir = 'src/renderer/src/assets/onboarding'
      // Resolve the index first: restore refuses an unmerged path absent from HEAD.
      if (git('ls-files', '--unmerged', '--', dir)) git('add', '-u', '--', dir)
      git('restore', '--source=HEAD', '--staged', '--worktree', '--', dir)
    }
    // What git commit --no-edit takes, here or after the conflicts are resolved by hand.
    writeFileSync(git('rev-parse', '--git-path', 'MERGE_MSG'), `${subject}\n\n${body}\n`)
    const unmerged = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)
    console.log(`  Conflicts before regenerating catalogs: ${unmerged.length}`)
    rebrandStrings(upstream, tip, raw)
    // Record the new base in the merge even when a contributor finishes it by hand.
    bases[upstream.name] = raw
    writeFileSync(BASES, JSON.stringify(bases, null, 2) + '\n')
    if (upstream.name === 'main') recordKettu(name, raw)
    git('add', '--', BASES, KETTU)
    const conflicts = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)
    if (conflicts.length) {
      console.error(`Conflicts in ${conflicts.length} files:\n  ${conflicts.join('\n  ')}`)
      console.error('Resolve them, commit with git commit --no-edit, then run merge again.')
      return 3
    }
    git('commit', '--no-edit', '--quiet')
  }
  const scope = names.length ? ` of ${upstreams.map(({ name }) => name).join(', ')}` : ''
  console.log(`Merged every new release${scope} into ${branch}.`)
  return 0
}

const [command = 'status', ...names] = process.argv.slice(2)
const commands = { status, merge }
if (!Object.hasOwn(commands, command) || (command === 'status' && names.length)) {
  console.error('Usage: node tools/yuyu/sync-upstream.mjs [status|merge [upstream...]]')
  process.exit(1)
}
try {
  process.exit(commands[command](names))
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
