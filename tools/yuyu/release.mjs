// @ts-check
// Makes a release of Yuyu Code on the one Mac that keeps the Developer ID certificate and the
// update key, from a finished run of the release workflow, in a checkout of the commit it built:
//
//   CSC_NAME=<the identity's SHA-1> APPLE_KEYCHAIN_PROFILE=<notarytool profile> \
//     node tools/yuyu/release.mjs <run id> <new folder> --key <release-current.pem> --notes <file> \
//       [--node-key <node-install.pem>]
//
// The node key is needed once services/relay/install-node.sh has its public half. It takes only
// what GitHub says a successful run of release.yml on main built from this commit, signs and notarizes the
// Mac's programs, joins the update files and signs them, and leaves in the folder:
//
//   release/  every file of the release, as tools/yuyu/release-files.mjs lists them
//   site/     the same files where the download service serves them
//
// and the files of release/ in a draft Release on GitHub, read back and compared. Run the same
// command again after it stopped: a step that finished is checked and kept, and what Apple already
// has is asked after, not sent again. Nothing is public until
//
//   node tools/yuyu/release.mjs publish <folder>
//
// which makes it a prerelease, and `promote <folder>` later makes it the latest release.
//
// tools/yuyu/release-rehearsal.mjs goes through all of it on any Mac, with made-up builds, throwaway
// keys and a stand-in for GitHub and Apple.

import { realpathSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { parse, stringify } from 'yaml'
import { AD_HOC_IDENTITY, MAC_SIGNING_IDENTITY } from '../workflow/sign-native-plugin-mac.mjs'
import {
  clone,
  exists,
  github,
  readJson,
  REPO,
  run,
  runLong,
  runSigning,
  send,
  temporaryFolder,
  upload,
} from './commands.mjs'
import {
  buildDifferences,
  checkCredentials,
  checkNotarized,
  checkRun,
  downloadArtifact,
  gatherRelease,
  git,
  identityFor,
  packageBuild,
  programsIn,
  RELEASE_WORKFLOW,
  signBuild,
  signingConfig,
  takeApp,
} from './mac-sign.mjs'
import { checkMarketKey } from './market-key.mjs'
import { INSTALL_NODE, scriptKey, signSums } from './node-key.mjs'
import { checkAssets, checkRelease, draftRelease, findRelease } from './release-draft.mjs'
import { checkNotes } from './release-notes.mjs'
import {
  artifactName,
  bridgeNames,
  buildParts,
  checkNames,
  checkVersion,
  dmgName,
  FEEDS,
  hashOf,
  highlightsOf,
  RECORD,
  SUMS,
  versionsOf,
} from './release-files.mjs'
import {
  appleFiles,
  appleRecord,
  checkApple,
  checkBuild,
  checkKeys,
  gather,
  isMacBridge,
  layOutSite,
  MAC_DAEMON,
} from './release-sign.mjs'

export { checkFeed, checkKeys } from './release-sign.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const KEYS = path.join(ROOT, 'src/main/update-keys.json')
const ARCHES = ['arm64', 'x64']

/** @typedef {{ run: string, commit: string, version: string }} Source */
/** @typedef {import('./mac-sign.mjs').Identity} Identity */
/** @typedef {import('./release-sign.mjs').Feed} Feed */
/**
 * What a release asks of others, which a rehearsal stands in for.
 * @typedef {object} Outside
 * @property {(route: string, file?: string) => Promise<any>} api GitHub's answer to a GET
 * @property {(method: string, route: string, body: object | null) => Promise<any>} send
 * @property {(tag: string, files: string[]) => Promise<void>} upload
 * @property {(zip: string) => Promise<string>} submit sends a zip to Apple and gives its id
 * @property {(id: string) => Promise<{ status: string, log: string }>} notarized waits for Apple
 */

// ---- The build it is made from ----

/**
 * The version a run built, once GitHub says the run is a successful one of release.yml at `commit`,
 * the commit is on main, and the version is not out yet.
 * @param {string} id
 * @param {string} commit
 * @param {Outside['api']} api
 * @returns {Promise<Source>}
 */
export async function takeRun(id, commit, api) {
  const found = await checkRun(id, { commit, workflow: RELEASE_WORKFLOW }, api)
  const version = /^Release (\S+)$/.exec(`${found.display_title}`)?.[1]
  if (!version) throw new Error(`run ${id} is titled "${found.display_title}", not "Release X.Y.Z"`)
  checkVersion(version)
  const { status } = await api(`repos/${REPO}/compare/${commit}...main`)
  if (status !== 'ahead' && status !== 'identical') {
    throw new Error(`commit ${commit} is not on main, which is ${status} from it`)
  }
  const tags = await api(`repos/${REPO}/git/matching-refs/tags/v${version}`)
  if (tags.some((/** @type {{ ref: string }} */ tag) => tag.ref === `refs/tags/v${version}`)) {
    throw new Error(`v${version} is already tagged: a fix is released as a new version`)
  }
  return { run: id, commit, version }
}

/**
 * Downloads every artifact of the run into `folder`, each as GitHub took it from the run, and
 * checks all their files against the run's own record. Artifacts already there are not downloaded
 * again, but they are checked again.
 * @param {string} folder
 * @param {Source} source
 * @param {Outside['api']} api
 */
export async function takeBuild(folder, { run: id, commit, version }, api) {
  const parts = Object.keys(buildParts(versionsOf(version, ROOT)))
  const { artifacts } = await api(`repos/${REPO}/actions/runs/${id}/artifacts?per_page=100`)
  const build = path.join(folder, 'build')
  const recordFolder = path.join(folder, 'record')
  await mkdir(build, { recursive: true })
  for (const name of [...parts, 'build'].map(artifactName)) {
    const to = name === artifactName('build') ? recordFolder : path.join(build, name)
    if (await exists(to)) continue
    const found = artifacts.filter((/** @type {{ name: string }} */ one) => one.name === name)
    if (found.length !== 1) throw new Error(`run ${id} has ${found.length} artifacts named ${name}`)
    if (found[0].expired) throw new Error(`${name} of run ${id} has expired: build it again`)
    console.log(`Downloading ${name}`)
    const partial = path.join(folder, 'download.partial')
    await rm(partial, { recursive: true, force: true })
    await downloadArtifact(id, found[0], partial, api)
    await rename(partial, to)
  }
  await checkBuild(build, await readJson(path.join(recordFolder, RECORD)), {
    run: id,
    commit,
    version,
  })
  return build
}

// ---- Steps that are done once ----

/** A hash of everything in a folder: its files' names, modes and bytes, and where links lead. */
export async function treeHash(/** @type {string} */ folder) {
  /** @type {string[]} */
  const lines = []
  const walk = async (/** @type {string} */ inside) => {
    for (const name of (await readdir(path.join(folder, inside))).sort()) {
      const shown = path.join(inside, name)
      const file = path.join(folder, shown)
      const entry = await lstat(file)
      if (entry.isSymbolicLink()) lines.push(`${shown} -> ${await readlink(file)}`)
      else if (entry.isDirectory()) await walk(shown)
      else lines.push(`${shown} ${entry.mode & 0o111 ? 'x' : '-'} ${await hashOf(file)}`)
    }
  }
  await walk('')
  return lines.join('\n')
}

/**
 * A folder that `make` fills once: it takes its name only when it is whole, with a record of what
 * is in it, and a later run takes it only as it was left.
 * @param {string} work
 * @param {string} name
 * @param {(folder: string) => Promise<void>} make
 */
export async function once(work, name, make) {
  const done = path.join(work, name)
  const record = `${done}.files`
  if (await exists(done)) {
    if ((await readFile(record, 'utf8')) !== (await treeHash(done))) {
      throw new Error(`${done} changed since it was made: delete it to make it again`)
    }
    console.log(`Kept ${name} from the run before`)
    return done
  }
  const partial = `${done}.partial`
  await rm(partial, { recursive: true, force: true })
  await mkdir(partial, { recursive: true })
  await make(partial)
  await writeFile(record, await treeHash(partial))
  await rename(partial, done)
  return done
}

/**
 * Waits for Apple's answer to a submission. How `notarytool wait` ends for a refused one is not
 * documented, so the answer is taken from `notarytool info`, however the wait ended.
 * @param {string} id
 * @param {(...args: string[]) => Promise<string>} notarytool runs it and gives what it printed
 */
export async function appleAnswer(id, notarytool) {
  const message = (/** @type {Error} */ error) => error.message
  const waited = await notarytool('wait', id).then(() => '', message)
  const { status } = JSON.parse(await notarytool('info', id, '--output-format', 'json'))
  if (typeof status !== 'string' || !status) {
    throw new Error(`notarytool gave no status for submission ${id}`)
  }
  if (status === 'Accepted') return { status, log: '' }
  if (status === 'In Progress') return { status, log: waited }
  return { status, log: await notarytool('log', id).catch(message) }
}

/**
 * Has Apple notarize a zip. The id Apple gives it is kept beside the work, so a run that stopped
 * while it waited, which may take hours, asks after that one and sends nothing again.
 * @param {string} work
 * @param {string} name
 * @param {string} zip
 * @param {Outside} outside
 */
export async function notarize(work, name, zip, outside) {
  const file = path.join(work, `${name}.submission.json`)
  const sha256 = await hashOf(zip)
  const kept = (await exists(file)) ? await readJson(file) : null
  let id = kept?.sha256 === sha256 ? kept.id : null
  if (id) {
    console.log(`Apple already has ${name}; waiting for its answer`)
  } else {
    console.log(`Sending ${name} to Apple and waiting for its answer`)
    id = await outside.submit(zip)
    await writeFile(file, JSON.stringify({ id, sha256 }))
  }
  const { status, log } = await outside.notarized(id)
  if (status !== 'Accepted') {
    // Only an answer still to come is worth asking after again.
    if (status !== 'In Progress') await rm(file)
    throw new Error(`Apple answered ${status} for ${name} (submission ${id}):\n${log}`)
  }
}

// ---- The Mac's programs ----

/**
 * Signs, notarizes and packages one app, each once.
 * @param {string} arch
 * @param {string} work
 * @param {string} dmg
 * @param {{ source: Source, publicKey: string, config: any, identity: Identity }} release
 * @param {Outside} outside
 * @returns {Promise<string>} the folder with its installers
 */
async function makeMacApp(arch, work, dmg, { source, publicKey, config, identity }, outside) {
  const { version, commit } = source
  const signing = { config, version, identity }
  const bundle = `${config.productName}.app`
  const signed = await once(work, `mac-${arch}-signed`, async (folder) => {
    const taken = await takeApp(dmg, folder, signing)
    if (taken.arch !== arch) throw new Error(`the ${arch} build is for ${taken.arch}`)
    const differences = await buildDifferences(taken.app, {
      version,
      commit,
      updateMode: 'install',
    })
    const archive = await readFile(path.join(taken.app, 'Contents/Resources/app.asar'))
    if (!archive.includes(publicKey)) {
      differences.push('it was not built with release.current of src/main/update-keys.json')
    }
    if (differences.length > 0) {
      throw new Error(`the ${arch} build is not one to release: ${differences.join('; ')}`)
    }
    await signBuild(taken.app, arch, signing)
    await rm(path.join(folder, 'build'), { recursive: true, force: true })
    await run('ditto', ['-c', '-k', '--keepParent', taken.app, path.join(folder, 'app.zip')])
  })
  const notarized = await once(work, `mac-${arch}-notarized`, async (folder) => {
    await notarize(work, `mac-${arch}`, path.join(signed, 'app.zip'), outside)
    const app = path.join(folder, bundle)
    await run('ditto', [path.join(signed, bundle), app])
    if (identity.hash) {
      await run('xcrun', ['stapler', 'staple', app])
      await checkNotarized(app)
    }
  })
  const packaged = await once(work, `mac-${arch}-installers`, async (folder) => {
    const scratch = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
    const installers = await packageBuild(path.join(notarized, bundle), arch, scratch, signing)
    for (const name of await readdir(installers)) {
      if (/^(Yuyu-Code-.*|latest-mac\.yml)$/.test(name)) {
        await clone(path.join(installers, name), path.join(folder, name))
      }
    }
  })
  return packaged
}

/**
 * Signs every program in a folder with the entitlements it came with, but for the one that lets a
 * debugger attach, which Node.js's own build has and Apple does not notarize.
 * @param {string} folder
 * @param {Identity} identity
 */
export async function signPrograms(folder, { hash }) {
  const scratch = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
  const programs = [...(await programsIn(folder))].sort()
  for (const name of programs) {
    const file = path.join(folder, name)
    const { stdout } = await run('codesign', ['-d', '--entitlements', '-', '--xml', file]).catch(
      () => ({ stdout: '' }), // It has no signature yet.
    )
    const flags = hash ? ['--options', 'runtime', '--timestamp'] : []
    if (stdout.trim()) {
      const plist = path.join(scratch, 'entitlements.plist')
      await writeFile(plist, stdout)
      const debug = 'com\\.apple\\.security\\.get-task-allow'
      await run('plutil', ['-remove', debug, plist]).catch(() => {}) // It has none.
      flags.push('--entitlements', plist)
    }
    await run('codesign', ['--force', '--sign', hash ?? '-', ...flags, file])
  }
  for (const name of programs) {
    const file = path.join(folder, name)
    const requirement = hash ? ['-R', `=certificate leaf = H"${hash}"`] : []
    await run('codesign', ['--verify', '--strict', ...requirement, file])
    const { stderr } = await run('codesign', ['--display', '--verbose=2', file])
    if (hash && !/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(stderr)) {
      throw new Error(`${name} is signed without the hardened runtime`)
    }
    const { stdout } = await run('codesign', ['-d', '--entitlements', '-', '--xml', file])
    if (stdout.includes('get-task-allow')) throw new Error(`${name} still lets a debugger attach`)
  }
  return programs
}

/**
 * Runs the signed daemon, whose Node.js is under the hardened runtime for the first time.
 * @param {string} programs
 * @param {string} version
 */
async function checkDaemon(programs, version) {
  if (process.arch !== 'arm64') return
  const { stdout } = await run(path.join(programs, MAC_DAEMON, 'bin/yuyu'), ['--version'])
  if (stdout.trim() !== version) {
    throw new Error(`the signed daemon says it is ${stdout.trim()}, not ${version}`)
  }
}

/**
 * The daemon's Mac package and the protocol bridge's Mac builds, signed and notarized together.
 * A program outside an app has nowhere to keep Apple's ticket; macOS looks it up instead.
 * @param {string} work
 * @param {string} build
 * @param {{ source: Source, identity: Identity }} release
 * @param {Outside} outside
 * @param {boolean} [runsDaemon] whether the signed daemon is run here, to see that it does
 */
async function makeMacPrograms(work, build, { source, identity }, outside, runsDaemon = true) {
  const bridges = bridgeNames(versionsOf(source.version, ROOT).bridge).filter(isMacBridge)
  const signed = await once(work, 'programs-signed', async (folder) => {
    console.log(`Signing the daemon and the protocol bridge${identity.hash ? '' : ' ad hoc'}`)
    const programs = path.join(folder, 'programs')
    await mkdir(programs)
    const daemon = path.join(build, artifactName('daemon-darwin-arm64'), `${MAC_DAEMON}.tar.gz`)
    await run('tar', ['-xzf', daemon, '-C', programs])
    await checkNames(programs, [MAC_DAEMON])
    for (const name of bridges) {
      const bridge = path.join(programs, name)
      await copyFile(path.join(build, artifactName('protocol-bridge'), name), bridge)
      await run('chmod', ['755', bridge])
    }
    await signPrograms(programs, identity)
    if (runsDaemon) await checkDaemon(programs, source.version)
    await run('ditto', ['-c', '-k', '--keepParent', programs, path.join(folder, 'programs.zip')])
  })
  return once(work, 'programs-notarized', async (folder) => {
    await notarize(work, 'programs', path.join(signed, 'programs.zip'), outside)
    const programs = path.join(signed, 'programs')
    const archive = path.join(folder, `${MAC_DAEMON}.tar.gz`)
    // macOS tar would add AppleDouble files for extended attributes.
    const env = { ...process.env, COPYFILE_DISABLE: '1' }
    await runLong('tar', ['-czf', archive, '-C', programs, MAC_DAEMON], { env })
    const meta = {
      notarized: identity.hash !== undefined,
      signingIdentity: identity.hash ? MAC_SIGNING_IDENTITY : AD_HOC_IDENTITY,
    }
    for (const name of bridges) {
      await copyFile(path.join(programs, name), path.join(folder, name))
      await writeFile(path.join(folder, `${name}.meta.json`), JSON.stringify(meta))
    }
  })
}

// ---- The update files ----

/**
 * Joins the update files each architecture's build wrote into the one its clients read.
 * @param {string} name
 * @param {string[]} folders
 * @param {string} version
 * @returns {Promise<Feed>}
 */
async function joinFeed(name, folders, version) {
  const texts = folders.map((folder) => readFile(path.join(folder, name), 'utf8'))
  const infos = (await Promise.all(texts)).map((text) => parse(text))
  for (const info of infos) {
    if (info?.version !== version) {
      throw new Error(`a build's ${name} is of version ${info?.version}, not ${version}`)
    }
  }
  const order = FEEDS(version)[name]
  const files = infos
    .flatMap((info) => info.files ?? [])
    .sort((a, b) => order.indexOf(a.url) - order.indexOf(b.url))
  const releaseDate = infos
    .map((info) => `${info.releaseDate}`)
    .sort()
    .at(-1)
  return /** @type {Feed} */ ({
    version,
    files,
    path: files[0]?.url,
    sha512: files[0]?.sha512,
    releaseDate,
  })
}

/**
 * The update files of the builds nobody signs again.
 * @param {(name: string) => string} part a part's folder
 * @param {string} version
 */
async function joinBuildFeeds(part, version) {
  const join = (/** @type {string} */ name, /** @type {string[]} */ ...parts) =>
    joinFeed(name, parts.map(part), version)
  return {
    'latest.yml': await join('latest.yml', 'win-x64', 'win-arm64'),
    'latest-linux.yml': await join('latest-linux.yml', 'linux-x64'),
    'latest-linux-arm64.yml': await join('latest-linux-arm64.yml', 'linux-arm64'),
  }
}

/** Every update file. @param {string} build @param {Record<string, string>} mac @param {string} version */
async function makeFeeds(build, mac, version) {
  const gathered = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
  await gatherRelease(mac, gathered, version)
  return {
    'latest-mac.yml': await joinFeed('latest-mac.yml', [gathered], version),
    ...(await joinBuildFeeds((name) => path.join(build, artifactName(name)), version)),
  }
}

// ---- The commands ----

/**
 * @param {string} folder
 * @param {Source} source
 */
async function claimFolder(folder, source) {
  const file = path.join(folder, 'release.json')
  if (await exists(file)) {
    const kept = await readJson(file)
    if (!isDeepStrictEqual(kept, source)) {
      throw new Error(`${folder} holds the release of run ${kept.run}: name a new folder`)
    }
    return
  }
  if ((await exists(folder)) && (await readdir(folder)).length > 0) {
    throw new Error(`${folder} is not empty`)
  }
  await mkdir(folder, { recursive: true })
  await writeFile(file, JSON.stringify(source))
}

/**
 * Every Mac program of the release, signed and notarized.
 * @param {string} folder
 * @param {string} build
 * @param {Source} source
 * @param {string} publicKey
 * @param {Identity} identity
 * @param {Outside} outside
 * @param {boolean} [runsDaemon]
 */
async function makeMac(folder, build, source, publicKey, identity, outside, runsDaemon) {
  const work = path.join(folder, 'work')
  const config = await signingConfig(identity.hash !== undefined)
  const release = { source, publicKey, config, identity }
  /** @type {Record<string, string>} */
  const mac = {}
  for (const arch of ARCHES) {
    const dmg = path.join(build, artifactName(`mac-${arch}`), dmgName(source.version, arch))
    mac[arch] = await makeMacApp(arch, work, dmg, release, outside)
  }
  return { mac, programs: await makeMacPrograms(work, build, release, outside, runsDaemon) }
}

/**
 * The Sign release workflow's job with Apple's credentials: signs and notarizes the Mac's programs
 * into the folder's apple/, and records them in apple.json. It has neither the update key nor the
 * node key, and does not run what was built.
 * @param {{ run: string, folder: string, identity: Identity }} request
 * @param {Outside} outside
 */
export async function signForApple({ run: id, folder, identity }, outside) {
  const source = await takeRun(id, await git('rev-parse', 'HEAD'), outside.api)
  await claimFolder(folder, source)
  const build = await takeBuild(folder, source, outside.api)
  const keys = await readJson(KEYS)
  const { mac, programs } = await makeMac(
    folder,
    build,
    source,
    keys.release.current,
    identity,
    outside,
    false,
  )
  const apple = path.join(folder, 'apple')
  await rm(apple, { recursive: true, force: true })
  /** @type {Record<string, string>} */
  const from = { 'mac-arm64': mac.arm64, 'mac-x64': mac.x64, programs }
  for (const [part, names] of Object.entries(appleFiles(source.version))) {
    await mkdir(path.join(apple, part), { recursive: true })
    for (const name of names) await clone(path.join(from[part], name), path.join(apple, part, name))
  }
  const record = await appleRecord(apple, source.version)
  await writeFile(path.join(folder, 'apple.json'), JSON.stringify(record, null, 2))
}

/**
 * The workflow's job without keys: runs the signed daemon, and joins the update files into the
 * folder's feeds.json. The folder has apple/ and apple.json, and gets the run's artifacts.
 * @param {{ run: string, folder: string }} request
 * @param {Outside} outside
 */
export async function checkSigned({ run: id, folder }, outside) {
  const source = await takeRun(id, await git('rev-parse', 'HEAD'), outside.api)
  const { version } = source
  const apple = path.join(folder, 'apple')
  await checkApple(apple, await readJson(path.join(folder, 'apple.json')), version)
  const programs = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
  await run('tar', ['-xzf', path.join(apple, 'programs', `${MAC_DAEMON}.tar.gz`), '-C', programs])
  await checkDaemon(programs, version)
  const build = await takeBuild(folder, source, outside.api)
  const part = (/** @type {string} */ name) => path.join(build, artifactName(name))
  const files = []
  for (const url of FEEDS(version)['latest-mac.yml']) {
    const file = path.join(apple, url.includes('arm64') ? 'mac-arm64' : 'mac-x64', url)
    files.push({
      url,
      sha512: await hashOf(file, 'sha512', 'base64'),
      size: (await stat(file)).size,
    })
  }
  const feeds = {
    'latest-mac.yml': {
      version,
      files,
      path: files[0].url,
      sha512: files[0].sha512,
      releaseDate: new Date().toISOString(),
    },
    ...(await joinBuildFeeds(part, version)),
  }
  await writeFile(path.join(folder, 'feeds.json'), JSON.stringify(feeds, null, 2))
}

/**
 * Everything up to the draft Release.
 * @param {{ run: string, folder: string, pem: string, notes: string, identity: Identity, nodePem?: string, allowLegacyUnkeyedMarket?: boolean }} request
 * @param {Outside} outside
 */
export async function makeRelease(
  { run: id, folder, pem, notes, identity, nodePem, allowLegacyUnkeyedMarket },
  outside,
) {
  // What would fail at the end fails here, before anything is downloaded or signed.
  if (nodePem) {
    signSums(Buffer.from('rehearsal'), nodePem)
  } else if (scriptKey(await readFile(INSTALL_NODE, 'utf8'))) {
    throw new Error('services/relay/install-node.sh checks a signature: give its key, --node-key')
  }
  checkMarketKey({ root: ROOT, allowLegacyUnkeyed: Boolean(allowLegacyUnkeyedMarket) })
  const publicKey = checkKeys(pem, await readJson(KEYS))
  if (!notes.trim()) throw new Error('the release needs its notes')
  const changes = ['status', '--porcelain']
  if (
    (await git(...changes, '--untracked-files=no')) ||
    // Pictures are taken from here, so one that was never committed would be released.
    (await git(...changes, '--untracked-files=all', '--', 'tools/yuyu/highlights'))
  ) {
    throw new Error('this checkout has changes: release from the commit as it was built')
  }
  const commit = await git('rev-parse', 'HEAD')
  const source = await takeRun(id, commit, outside.api)
  if ((await findRelease(source.version, outside.api))?.draft === false) {
    throw new Error(`v${source.version} is already published`)
  }
  const pictures = await highlightsOf(source.version)
  await claimFolder(folder, source)
  console.log(`Releasing ${source.version} from run ${id} at ${commit}`)
  console.log(`Pictures for its highlight: ${pictures.length || 'none'}`)
  const build = await takeBuild(folder, source, outside.api)

  const { mac, programs } = await makeMac(folder, build, source, publicKey, identity, outside)

  const done = path.join(folder, 'release')
  if (!(await exists(done))) {
    const partial = `${done}.partial`
    await rm(partial, { recursive: true, force: true })
    await mkdir(partial)
    await gather(partial, {
      version: source.version,
      build,
      mac,
      programs,
      feeds: await makeFeeds(build, mac, source.version),
      notes,
      pem,
      feedText: (feed) => stringify(feed, { lineWidth: 0 }),
    })
    await writeFile(path.join(folder, 'notes.md'), notes)
    await rename(partial, done)
  } else if ((await readFile(path.join(folder, 'notes.md'), 'utf8')) !== notes) {
    throw new Error(`the notes changed since ${done} was signed: delete that folder to redo it`)
  }
  const files = await checkRelease(folder, source.version)
  const site = await layOutSite(folder, source.version, nodePem)
  await draftRelease(source, files, notes, outside)
  console.log(`\n${await readFile(path.join(done, SUMS), 'utf8')}`)
  console.log(`${files.length} files in ${done}, the same in the draft Release v${source.version}.`)
  console.log(`For the download service: ${site}`)
  console.log(`Nothing is public yet. To publish: node tools/yuyu/release.mjs publish ${folder}`)
}

/**
 * Makes the draft public as a prerelease, once GitHub still has exactly the folder's files, and
 * checks the tag. A prerelease is not GitHub's latest release, so whoever takes that, people who
 * chose GitHub alone, the daemon's installer and Homebrew, stays on the one before until `promote`.
 * @param {string} folder
 * @param {Outside} outside
 */
export async function publishRelease(folder, outside) {
  /** @type {Source} */
  const { version, commit } = await readJson(path.join(folder, 'release.json'))
  const files = await checkRelease(folder, version)
  const found = await findRelease(version, outside.api)
  if (!found) throw new Error(`GitHub has no draft Release v${version}`)
  await checkAssets(found.id, files, outside.api)
  const already = !found.draft
  let actual = found
  if (found.draft) {
    if (found.target_commitish !== commit) {
      throw new Error(`the draft is for ${found.target_commitish}, not ${commit}`)
    }
    // GitHub would publish the draft under a tag made since, whatever commit that is on.
    const tags = await outside.api(`repos/${REPO}/git/matching-refs/tags/v${version}`)
    const made = tags.find(
      (/** @type {{ ref: string }} */ one) => one.ref === `refs/tags/v${version}`,
    )
    if (made && made.object.sha !== commit) {
      throw new Error(
        `v${version} already tags ${made.object.sha}, not ${commit}: nothing was published`,
      )
    }
    const fields = { draft: false, prerelease: true, make_latest: 'false' }
    actual = await outside.send('PATCH', `repos/${REPO}/releases/${found.id}`, fields)
  }
  await checkTag(version, commit, outside.api)
  if (actual?.prerelease === false) {
    console.warn(
      `Warning: v${version} at ${commit} is ${already ? 'already ' : ''}published as a full release, not a prerelease`,
    )
  } else {
    console.log(`Published v${version} at ${commit}, as a prerelease`)
  }
}

/** @param {unknown} error */
function isNotFound(error) {
  if (!error || typeof error !== 'object') return false
  const err = /** @type {{ stderr?: unknown, message?: unknown, status?: unknown }} */ (error)
  if (err.status === 404) return true
  return /\bHTTP 404\b/.test(`${err.stderr ?? ''}\n${err.message ?? ''}`)
}

/**
 * Makes a published prerelease a full release and GitHub's latest, once everyone is to have it.
 * Running it again changes nothing.
 * @param {string} folder
 * @param {Outside} outside
 */
export async function promoteRelease(folder, outside) {
  /** @type {Source} */
  const { version, commit } = await readJson(path.join(folder, 'release.json'))
  const found = await findRelease(version, outside.api)
  if (!found || found.draft) throw new Error(`v${version} is not published: publish it first`)
  await checkTag(version, commit, outside.api)
  // GitHub answers 404 while no release is the latest.
  const latest = async () => {
    try {
      return /** @type {string} */ (
        (await outside.api(`repos/${REPO}/releases/latest`))?.tag_name ?? 'none'
      )
    } catch (error) {
      if (isNotFound(error)) return 'none'
      throw error
    }
  }
  const before = await latest()
  if (before.localeCompare(`v${version}`, 'en', { numeric: true }) > 0) {
    throw new Error(`${before} is the latest release already, and newer than v${version}`)
  }
  if (found.prerelease || before !== `v${version}`) {
    const fields = { prerelease: false, make_latest: 'true' }
    await outside.send('PATCH', `repos/${REPO}/releases/${found.id}`, fields)
  }
  const now = await latest()
  if (now !== `v${version}`) throw new Error(`the latest Release is ${now}`)
  console.log(`v${version} is the latest release`)
}

/** @param {string} version @param {string} commit @param {Outside['api']} api */
async function checkTag(version, commit, api) {
  const tag = await api(`repos/${REPO}/git/ref/tags/v${version}`)
  if (tag.object.sha !== commit)
    throw new Error(`v${version} tags ${tag.object.sha}, not ${commit}`)
}

/** GitHub through gh's own sign-in, and Apple through the notarytool profile. @returns {Outside} */
function outsideWorld() {
  const profile = ['--keychain-profile', `${process.env.APPLE_KEYCHAIN_PROFILE}`]
  const json = ['--output-format', 'json']
  return {
    api: github,
    send,
    upload,
    async submit(zip) {
      const { stdout } = await run('xcrun', ['notarytool', 'submit', zip, ...profile, ...json])
      const { id } = JSON.parse(stdout)
      if (typeof id !== 'string' || !id) throw new Error(`notarytool gave no id: ${stdout}`)
      return id
    },
    notarized: (id) =>
      appleAnswer(
        id,
        async (...args) => (await run('xcrun', ['notarytool', ...args, ...profile])).stdout,
      ),
  }
}

const USAGE = `usage: CSC_NAME=<SHA-1> APPLE_KEYCHAIN_PROFILE=<profile> node tools/yuyu/release.mjs \\
         <run id> <new folder> --key <release-current.pem> --notes <file> [--node-key <pem>]
   or: node tools/yuyu/release.mjs publish <folder>
   or: node tools/yuyu/release.mjs promote <folder>
   or, in the Sign release workflow:
       CSC_NAME=<SHA-1> APPLE_KEYCHAIN_PROFILE=<profile> node tools/yuyu/release.mjs sign <run id> <folder>
       node tools/yuyu/release.mjs check <run id> <folder>
   or: node tools/yuyu/release-rehearsal.mjs   (no keys, no network)`

/** The certificate CSC_NAME names, once Apple's credentials are known to work. */
async function appleIdentity() {
  const qualifier = process.env.CSC_NAME?.trim() ?? ''
  if (!/^[0-9A-F]{40}$/i.test(qualifier)) {
    throw new Error(
      'set CSC_NAME to the SHA-1 of the Developer ID Application identity that `security find-identity -v -p codesigning` lists',
    )
  }
  checkCredentials(process.env)
  const identity = await identityFor(qualifier)
  // A profile that does not sign in would otherwise show only once the first app is signed.
  const profile = `${process.env.APPLE_KEYCHAIN_PROFILE}`
  await run('xcrun', ['notarytool', 'history', '--keychain-profile', profile])
  return identity
}

/** @param {string} message */
export function appleFailure(message) {
  const notary = /\bnotarytool\b/.test(message)
  const timestamp =
    /A timestamp was expected but was not found\.|The timestamp service is not available\b/i.test(
      message,
    )
  if (/Apple answered (Invalid|Rejected)\b/.test(message)) return 'refused'
  if (!notary && !timestamp) return

  // An explicit answer takes precedence over a timeout while fetching the log.
  const codes = Array.from(
    message.matchAll(
      /\b(?:HTTP(?:\/\d(?:\.\d)?)?(?: error)?|status\s*code)[:=\s]+(?:Optional\()?(\d{3})\b/gi,
    ),
    (match) => Number(match[1]),
  )
  if (/\b(Invalid|Rejected)\b/.test(message) || codes.includes(401) || codes.includes(403))
    return 'refused'
  if (timestamp) return 'timestamp'
  if (
    /\bNSURLErrorDomain\s+Code=-100[13459]\b/.test(message) ||
    codes.some((code) => code >= 500 && code < 600)
  )
    return 'notary'
}

/** @param {string} work */
async function signingProgress(work) {
  if (!(await exists(work))) return 0
  const entries = await readdir(work, { withFileTypes: true })
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
  let done = entries.filter(
    (entry) => entry.isDirectory() && files.has(`${entry.name}.files`),
  ).length
  for (const file of files) {
    if (!file.endsWith('.submission.json')) continue
    const submission = await readJson(path.join(work, file))
    if (typeof submission?.id === 'string' && submission.id) done++
  }
  return done
}

/**
 * @param {string} work
 * @param {() => Promise<void>} sign
 * @param {{ setExitCode: (code: number) => void, now?: () => number, sleep?: (ms: number) => Promise<void>, log?: (line: string) => void }} options
 */
export async function retryAppleSign(
  work,
  sign,
  { setExitCode, now = Date.now, sleep = delay, log = console.log },
) {
  const minute = 60_000
  const waits = [1, 2, 3, 4, 5, 5, 5]
  let progress = -1
  let deadline = 0
  let attempt = 0
  for (;;) {
    try {
      return await sign()
    } catch (error) {
      const failure = error instanceof Error && appleFailure(error.message)
      if (!failure) throw error
      if (failure === 'refused') {
        setExitCode(2)
        throw error
      }
      const done = await signingProgress(work)
      const time = now()
      if (done > progress) {
        progress = done
        deadline = time + 25 * minute
        attempt = 0
      }
      const remaining = deadline - time
      if (attempt === waits.length || remaining <= 0) {
        setExitCode(2)
        throw error
      }
      const wait = Math.min(waits[attempt++] * minute, remaining)
      const service = failure === 'timestamp' ? 'timestamp' : 'notarization'
      const left = Math.ceil((remaining - wait) / minute)
      log(
        `Apple's ${service} service is unavailable. Retrying in ${Math.ceil(wait / minute)} min, ${left} min left after that.`,
      )
      await sleep(wait)
    }
  }
}

/** @param {(code: number) => void} setExitCode */
async function main(setExitCode) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: 'string' },
      notes: { type: 'string' },
      'node-key': { type: 'string' },
      'allow-legacy-unkeyed-market': { type: 'boolean', default: false },
    },
  })
  if (positionals.length === 3 && /^\d+$/.test(positionals[1])) {
    const request = { run: positionals[1], folder: path.resolve(positionals[2]) }
    if (positionals[0] === 'check') return checkSigned(request, outsideWorld())
    if (positionals[0] === 'sign') {
      return retryAppleSign(
        path.join(request.folder, 'work'),
        async () => signForApple({ ...request, identity: await appleIdentity() }, outsideWorld()),
        { setExitCode },
      )
    }
  }
  const [first, second, ...rest] = positionals
  if (!first || !second || rest.length > 0) throw new Error(USAGE)
  const folder = path.resolve(second)
  if (first === 'publish') return publishRelease(folder, outsideWorld())
  if (first === 'promote') return promoteRelease(folder, outsideWorld())
  if (!/^\d+$/.test(first) || !values.key || !values.notes) throw new Error(USAGE)
  const notes = await readFile(path.resolve(values.notes), 'utf8')
  await checkNotes(notes)
  const identity = await appleIdentity()
  const pem = await readFile(path.resolve(values.key), 'utf8')
  const nodeKey = values['node-key']
  const nodePem = nodeKey ? await readFile(path.resolve(nodeKey), 'utf8') : undefined
  await makeRelease(
    {
      run: first,
      folder,
      pem,
      notes,
      identity,
      nodePem,
      allowLegacyUnkeyedMarket: values['allow-legacy-unkeyed-market'],
    },
    outsideWorld(),
  )
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) runSigning(main)
