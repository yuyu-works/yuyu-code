// @ts-check
// The draft Release on GitHub: makes it from a folder's release/, or brings the one there to these
// files, and reads it back. tools/yuyu/release.mjs does this last, and the Sign release workflow in
// a job of its own, the only one that may write to GitHub, which has no keys:
//
//   node tools/yuyu/release-draft.mjs <folder> <notes file>
//
// Nothing is published. It uses nothing but Node.js and gh.

import { realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { github, readJson, REPO, runSigning, send, upload } from './commands.mjs'
import { checkNames, filesOf, hashOf, SUMS, sumsOf, versionsOf } from './release-files.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** @typedef {Pick<import('./release.mjs').Outside, 'api' | 'send' | 'upload'>} GitHub */

/** Checks that release/ is whole and as SHA256SUMS lists it. */
export async function checkRelease(/** @type {string} */ folder, /** @type {string} */ version) {
  const release = path.join(folder, 'release')
  const names = await filesOf(release, versionsOf(version, ROOT))
  await checkNames(release, [...names, SUMS])
  if ((await readFile(path.join(release, SUMS), 'utf8')) !== (await sumsOf(release, names))) {
    throw new Error(`${release} is not as its ${SUMS} lists it`)
  }
  return [...names, SUMS].map((name) => path.join(release, name))
}

/** @param {string} version @param {GitHub['api']} api */
export async function findRelease(version, api) {
  const releases = await api(`repos/${REPO}/releases?per_page=100`)
  const found = releases.filter(
    (/** @type {{ tag_name: string }} */ release) => release.tag_name === `v${version}`,
  )
  if (found.length > 1) throw new Error(`GitHub has ${found.length} releases v${version}: keep one`)
  return found[0] ?? null
}

/**
 * How the files GitHub has of a release differ from `files`.
 * @param {number} id
 * @param {string[]} files
 * @param {GitHub['api']} api
 */
async function compareAssets(id, files, api) {
  /** @type {{ id: number, name: string, size: number, state: string, digest: string }[]} */
  const assets = await api(`repos/${REPO}/releases/${id}/assets?per_page=100`)
  const missing = []
  for (const file of files) {
    const asset = assets.find((one) => one.name === path.basename(file))
    const same =
      asset?.state === 'uploaded' &&
      asset.size === (await stat(file)).size &&
      asset.digest === `sha256:${await hashOf(file)}`
    if (!same) missing.push(file)
  }
  const names = files.map((file) => path.basename(file))
  return { missing, extra: assets.filter((asset) => !names.includes(asset.name)) }
}

/** @param {number} id @param {string[]} files @param {GitHub['api']} api */
export async function checkAssets(id, files, api) {
  const { missing, extra } = await compareAssets(id, files, api)
  const wrong = [...missing.map((file) => path.basename(file)), ...extra.map((one) => one.name)]
  if (wrong.length > 0) throw new Error(`the Release on GitHub differs in ${wrong.join(', ')}`)
}

/**
 * Makes the draft, or brings the one there to these files, then reads it back.
 * @param {{ version: string, commit: string }} source
 * @param {string[]} files
 * @param {string} notes
 * @param {GitHub} outside
 */
export async function draftRelease({ version, commit }, files, notes, outside) {
  const fields = {
    tag_name: `v${version}`,
    target_commitish: commit,
    name: `Yuyu Code ${version}`,
    body: notes,
    draft: true,
    prerelease: false,
  }
  const found = await findRelease(version, outside.api)
  if (found && !found.draft) {
    throw new Error(`v${version} is already published: a fix is released as a new version`)
  }
  const { id } = found
    ? await outside.send('PATCH', `repos/${REPO}/releases/${found.id}`, fields)
    : await outside.send('POST', `repos/${REPO}/releases`, fields)
  const { missing, extra } = await compareAssets(id, files, outside.api)
  for (const asset of extra) {
    await outside.send('DELETE', `repos/${REPO}/releases/assets/${asset.id}`, null)
  }
  if (missing.length > 0) {
    console.log(`Uploading ${missing.length} of ${files.length} files to the draft`)
    await outside.upload(`v${version}`, missing)
  }
  await checkAssets(id, files, outside.api)
}

async function main() {
  const [folder, notesFile, ...rest] = process.argv.slice(2)
  if (!folder || !notesFile || rest.length > 0) {
    throw new Error('usage: node tools/yuyu/release-draft.mjs <folder> <notes file>')
  }
  const source = await readJson(path.join(folder, 'release.json'))
  const files = await checkRelease(path.resolve(folder), source.version)
  const notes = await readFile(notesFile, 'utf8')
  await draftRelease(source, files, notes, { api: github, send, upload })
  console.log(`The draft Release v${source.version} has these ${files.length} files.`)
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) runSigning(main)
