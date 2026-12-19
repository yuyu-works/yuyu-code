// The app keeps an installed protocol converter until native/bridge/version.json names another
// version, so a change to its code reaches nobody without a new version. Compares the last commit
// with the last release.
//   node tools/yuyu/check-bridge-version.mjs

import { execFileSync } from 'node:child_process'

const BRIDGE = 'native/bridge'
const VERSION_FILE = `${BRIDGE}/version.json`
// What the program is not built from.
const NOT_BUILT = /(_test\.go|\/version\.json|\/LICENSES\.txt)$/

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const numbers = (version) => version.split('.').map(Number)

function compareVersions(a, b) {
  const [left, right] = [numbers(a), numbers(b)]
  const index = left.findIndex((part, i) => part !== right[i])
  return index < 0 ? 0 : left[index] - right[index]
}

function versionAt(commit) {
  const { version } = JSON.parse(git('show', `${commit}:${VERSION_FILE}`))
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${VERSION_FILE} holds no X.Y.Z version`)
  return version
}

process.chdir(git('rev-parse', '--show-toplevel'))

// Local tags can be old, or Kettu's, so only the ones on GitHub count.
const releases = git('ls-remote', '--tags', '--refs', 'origin', 'refs/tags/v*')
  .split('\n')
  .flatMap((line) => /\trefs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line)?.[1] ?? [])
  .sort(compareVersions)
const release = releases.at(-1)
if (!release) throw new Error('origin has no release tag to compare with')

// CI has only the last commits. In a full checkout, a depth would cut its history off.
const depth = git('rev-parse', '--is-shallow-repository') === 'true' ? ['--depth=1'] : []
git('fetch', '--quiet', '--no-tags', ...depth, 'origin', `refs/tags/v${release}`)
const released = git('rev-parse', 'FETCH_HEAD^{commit}')
const changed = git('diff', '--no-renames', '--name-only', released, 'HEAD', '--', BRIDGE)
  .split('\n')
  .filter((file) => file && !NOT_BUILT.test(file))
const [before, now] = [versionAt(released), versionAt('HEAD')]

if (changed.length > 0 && compareVersions(now, before) <= 0) {
  console.error(
    `::error file=${VERSION_FILE}::The protocol converter changed since v${release}, which has ` +
      `version ${before} of it. Raise ${now} above that, or nobody who has it gets the change.`,
  )
  for (const file of changed) console.error(`  ${file}`)
  process.exitCode = 1
} else {
  console.log(
    `Protocol converter ${now}, ${before} in v${release}: ${changed.length} files changed.`,
  )
}
