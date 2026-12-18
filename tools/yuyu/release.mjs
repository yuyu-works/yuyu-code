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
// tools/yuyu/release-rehearsal.mjs goes through all of it on any Mac, with made-up builds, throwaway
// keys and a stand-in for GitHub and Apple.

import { createPrivateKey, createPublicKey } from 'node:crypto'
import { constants, realpathSync } from 'node:fs'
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
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { parse, stringify } from 'yaml'
import {
  buildAndSignNativePluginsManifest,
  NATIVE_PLUGINS_MANIFEST_FILE,
} from '../workflow/build-native-plugins-manifest.mjs'
import { AD_HOC_IDENTITY, MAC_SIGNING_IDENTITY } from '../workflow/sign-native-plugin-mac.mjs'
import { kettuKeysIn } from './kettu-keys.mjs'
import { INSTALL_NODE, scriptKey, signSums } from './node-key.mjs'
import {
  buildDifferences,
  checkCredentials,
  checkNotarized,
  checkRun,
  downloadArtifact,
  gatherRelease,
  git,
  github,
  identityFor,
  packageBuild,
  programsIn,
  RELEASE_WORKFLOW,
  REPO,
  run,
  runLong,
  runSigning,
  signBuild,
  signingConfig,
  takeApp,
  temporaryFolder,
} from './mac-sign.mjs'
import {
  artifactName,
  bridgeNames,
  buildParts,
  checkNames,
  checkVersion,
  DAEMON_SUMS,
  DAEMON_TARGETS,
  daemonName,
  dmgName,
  extensionNames,
  FEEDS,
  hashOf,
  joinParts,
  RECORD,
  relayNames,
  releaseFiles,
  signedFiles,
  SUMS,
  sumsOf,
  versionsOf,
  WEB,
  WEB_SUMS,
} from './release-files.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const KEYS = path.join(ROOT, 'src/main/update-keys.json')
const ARCHES = ['arm64', 'x64']
/** The daemon's package that holds Mac programs, and the bridge's builds for a Mac. */
const MAC_DAEMON = 'yuyu-daemon-darwin-arm64'
const isMacBridge = (/** @type {string} */ name) => name.includes('-darwin-')

/** @typedef {{ run: string, commit: string, version: string }} Source */
/** @typedef {import('./mac-sign.mjs').Identity} Identity */
/**
 * What a release asks of others, which a rehearsal stands in for.
 * @typedef {object} Outside
 * @property {(route: string, file?: string) => Promise<any>} api GitHub's answer to a GET
 * @property {(method: string, route: string, body: object | null) => Promise<any>} send
 * @property {(tag: string, files: string[]) => Promise<void>} upload
 * @property {(zip: string) => Promise<string>} submit sends a zip to Apple and gives its id
 * @property {(id: string) => Promise<{ status: string, log: string }>} notarized waits for Apple
 */

/** @param {string} file */
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))
/** @param {string} file */
const exists = async (file) => (await lstat(file).catch(() => null)) !== null
/** A copy that takes no space on the disk where it can. @param {string} from @param {string} to */
const clone = (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE)

// ---- The keys ----

/**
 * Checks that the update key is the one the app takes a release under: that the app no longer has
 * a key of Kettu's built in, and that its current release key is this one's public half.
 * @param {string} pem
 * @param {Record<string, Record<string, string>>} keys src/main/update-keys.json
 */
export function checkKeys(pem, keys) {
  const foreign = kettuKeysIn(keys)
  if (foreign.length > 0) {
    throw new Error(
      `src/main/update-keys.json holds Kettu's public keys (${foreign.join(', ')}), so the app would take Kettu's files and refuse ours: put our own in, and build the release again`,
    )
  }
  let key
  try {
    key = createPrivateKey(pem)
  } catch {
    throw new Error('the update key is not a PEM private key')
  }
  const { x } = createPublicKey(key).export({ format: 'jwk' })
  if (key.asymmetricKeyType !== 'ed25519' || !x) {
    throw new Error('the update key is not an Ed25519 key')
  }
  const publicKey = Buffer.from(x, 'base64url').toString('base64')
  if (publicKey !== keys.release?.current) {
    throw new Error(
      `the update key is not the one the app has built in: its public half is ${publicKey}, and release.current in src/main/update-keys.json is ${keys.release?.current}`,
    )
  }
  return publicKey
}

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
  const record = await readJson(path.join(recordFolder, RECORD))
  if (record.version !== version || record.commit !== commit) {
    throw new Error(
      `run ${id} recorded version ${record.version} of commit ${record.commit}, not ${version} of ${commit}`,
    )
  }
  const actual = await joinParts(version, commit, build)
  for (const [name, file] of Object.entries(actual.files)) {
    if (!isDeepStrictEqual(file, record.files?.[name])) {
      throw new Error(`${name} is not the file run ${id} built: its SHA-256 is ${file.sha256}`)
    }
  }
  if (!isDeepStrictEqual(actual, record))
    throw new Error(`run ${id} recorded files it did not keep`)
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
 * The daemon's Mac package and the protocol bridge's Mac builds, signed and notarized together.
 * A program outside an app has nowhere to keep Apple's ticket; macOS looks it up instead.
 * @param {string} work
 * @param {string} build
 * @param {{ source: Source, identity: Identity }} release
 * @param {Outside} outside
 */
async function makeMacPrograms(work, build, { source, identity }, outside) {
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
    // The daemon's Node.js runs under the hardened runtime here for the first time.
    if (process.arch === 'arm64') {
      const { stdout } = await run(path.join(programs, MAC_DAEMON, 'bin/yuyu'), ['--version'])
      if (stdout.trim() !== source.version) {
        throw new Error(`the signed daemon says it is ${stdout.trim()}, not ${source.version}`)
      }
    }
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

// ---- The release's files ----

/**
 * Checks that an update file lists exactly the release's installers for it, as they are.
 * @param {string} folder
 * @param {string} name
 * @param {string} version
 * @param {any} info
 */
export async function checkFeed(folder, name, version, info) {
  const expected = FEEDS(version)[name]
  if (info?.version !== version) {
    throw new Error(`${name} is of version ${info?.version}, not ${version}`)
  }
  const listed = info.files?.map((/** @type {{ url: string }} */ file) => file.url)
  if (!isDeepStrictEqual(listed, expected)) {
    throw new Error(`${name} lists ${listed?.join(', ')}, not ${expected.join(', ')}`)
  }
  for (const { url, sha512, size } of info.files) {
    const file = path.join(folder, url)
    if (
      sha512 !== (await hashOf(file, 'sha512', 'base64')) ||
      (size !== undefined && size !== (await stat(file)).size)
    ) {
      throw new Error(`${name} does not describe the ${url} of this release`)
    }
  }
  if (info.path !== expected[0] || info.sha512 !== info.files[0].sha512) {
    throw new Error(`${name} does not name ${expected[0]} as its first file`)
  }
}

/**
 * Joins the update files each architecture's build wrote into the one its clients read, checks it
 * and adds the release's notes, which the app takes from here alone.
 * @param {string} folder the release's
 * @param {string} name
 * @param {string[]} sources
 * @param {string} version
 * @param {string} notes
 */
async function writeFeed(folder, name, sources, version, notes) {
  const infos = await Promise.all(sources.map(async (file) => parse(await readFile(file, 'utf8'))))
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
  const joined = { version, files, path: files[0]?.url, sha512: files[0]?.sha512, releaseDate }
  await checkFeed(folder, name, version, joined)
  const text = stringify({ ...joined, releaseNotes: notes }, { lineWidth: 0 })
  await writeFile(path.join(folder, name), text)
}

/**
 * Puts the release together in `folder`: what was signed here in place of what the run built, the
 * joined update files, and every signature and checksum.
 * @param {string} folder
 * @param {{ source: Source, build: string, mac: Record<string, string>, programs: string, notes: string, pem: string }} from
 */
async function gather(folder, { source, build, mac, programs, notes, pem }) {
  const { version } = source
  const versions = versionsOf(version, ROOT)
  const part = (/** @type {string} */ name) => path.join(build, artifactName(name))
  const take = (/** @type {string} */ from, /** @type {string} */ name) =>
    clone(path.join(from, name), path.join(folder, name))

  const gathered = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
  await gatherRelease(mac, gathered, version)
  const wanted = releaseFiles(versions)
  for (const name of await readdir(gathered)) {
    if (wanted.includes(name) && name !== 'latest-mac.yml') await take(gathered, name)
  }
  for (const name of ['win-x64', 'win-arm64', 'linux-x64', 'linux-arm64']) {
    const [installer] = buildParts(versions)[name]
    await take(part(name), installer)
  }
  const feed = (/** @type {string} */ name, /** @type {string[]} */ from) =>
    writeFeed(
      folder,
      name,
      from.map((one) => path.join(one, name)),
      version,
      notes,
    )
  await feed('latest-mac.yml', [gathered])
  await feed('latest.yml', [part('win-x64'), part('win-arm64')])
  await feed('latest-linux.yml', [part('linux-x64')])
  await feed('latest-linux-arm64.yml', [part('linux-arm64')])

  for (const target of DAEMON_TARGETS) {
    const name = daemonName(target)
    await take(name === `${MAC_DAEMON}.tar.gz` ? programs : part(`daemon-${target}`), name)
  }
  const daemons = DAEMON_TARGETS.map(daemonName)
  await writeFile(path.join(folder, DAEMON_SUMS), await sumsOf(folder, daemons))
  await clone(path.join(ROOT, 'tools/daemon/install.sh'), path.join(folder, 'install.sh'))

  for (const name of relayNames(version)) await take(part('relay'), name)
  await take(part('web'), WEB)
  await writeFile(path.join(folder, WEB_SUMS), await sumsOf(folder, [WEB]))

  // The manifest's signer finds the signing label of a Mac build beside it.
  const bridgeDir = temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-'))
  for (const name of bridgeNames(versions.bridge)) {
    const from = isMacBridge(name) ? programs : part('protocol-bridge')
    await take(from, name)
    await clone(path.join(from, name), path.join(bridgeDir, name))
    if (isMacBridge(name)) {
      await clone(path.join(from, `${name}.meta.json`), path.join(bridgeDir, `${name}.meta.json`))
    }
  }
  const manifest = buildAndSignNativePluginsManifest({
    version,
    protocolBridgeDir: bridgeDir,
    privateKeyPem: pem,
  })
  await writeFile(
    path.join(folder, NATIVE_PLUGINS_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  // It signs only what the app's built-in key then accepts. The key is in its environment alone.
  await runLong(
    process.execPath,
    [
      path.join(ROOT, 'tools/workflow/sign-update-files.mjs'),
      ...signedFiles(version).map((name) => path.join(folder, name)),
    ],
    { env: { PATH: process.env.PATH, UPDATE_SIGNING_KEY: pem } },
  )
  await checkNames(folder, wanted)
  await writeFile(path.join(folder, SUMS), await sumsOf(folder, wanted))
}

/** Checks that release/ is whole and as SHA256SUMS lists it. */
async function checkRelease(/** @type {string} */ folder, /** @type {string} */ version) {
  const release = path.join(folder, 'release')
  const names = releaseFiles(versionsOf(version, ROOT))
  await checkNames(release, [...names, SUMS])
  if ((await readFile(path.join(release, SUMS), 'utf8')) !== (await sumsOf(release, names))) {
    throw new Error(`${release} is not as its ${SUMS} lists it`)
  }
  return [...names, SUMS].map((name) => path.join(release, name))
}

/**
 * Lays the files out as the download service serves them: the release under download/v<version>/,
 * the relay where its install scripts look, and the browser extension where the site links it.
 * @param {string} folder
 * @param {string} version
 * @param {string} [nodePem] the key install-node.sh checks SHA256SUMS with
 */
async function layOutSite(folder, version, nodePem) {
  const versions = versionsOf(version, ROOT)
  const site = path.join(folder, 'site')
  await rm(site, { recursive: true, force: true })
  const put = async (
    /** @type {string} */ from,
    /** @type {string[]} */ names,
    /** @type {string} */ to,
  ) => {
    await mkdir(path.join(site, to), { recursive: true })
    for (const name of names) await clone(path.join(from, name), path.join(site, to, name))
  }
  const release = path.join(folder, 'release')
  await put(release, [...releaseFiles(versions), SUMS], `download/v${version}`)
  await put(release, [...relayNames(version), SUMS], `relay/download/v${version}`)
  await put(release, [SUMS], 'relay/latest/download')
  if (nodePem) {
    const signature = signSums(await readFile(path.join(release, SUMS)), nodePem)
    for (const to of [`relay/download/v${version}`, 'relay/latest/download']) {
      await writeFile(path.join(site, to, `${SUMS}.sig`), signature)
    }
  }
  const extension = path.join(folder, 'build', artifactName('extension'))
  await put(
    extension,
    [...extensionNames(versions.extension), SUMS],
    `extension/${versions.extension}`,
  )
  return site
}

// ---- The draft Release ----

/** @param {string} version @param {Outside['api']} api */
async function findRelease(version, api) {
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
 * @param {Outside['api']} api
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

/** @param {number} id @param {string[]} files @param {Outside['api']} api */
async function checkAssets(id, files, api) {
  const { missing, extra } = await compareAssets(id, files, api)
  const wrong = [...missing.map((file) => path.basename(file)), ...extra.map((one) => one.name)]
  if (wrong.length > 0) throw new Error(`the Release on GitHub differs in ${wrong.join(', ')}`)
}

/**
 * Makes the draft, or brings the one there to these files, then reads it back.
 * @param {Source} source
 * @param {string[]} files
 * @param {string} notes
 * @param {Outside} outside
 */
async function draftRelease({ version, commit }, files, notes, outside) {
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

// ---- The two commands ----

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
 * Everything up to the draft Release.
 * @param {{ run: string, folder: string, pem: string, notes: string, identity: Identity, nodePem?: string }} request
 * @param {Outside} outside
 */
export async function makeRelease({ run: id, folder, pem, notes, identity, nodePem }, outside) {
  // What would fail at the end fails here, before anything is downloaded or signed.
  if (nodePem) {
    signSums(Buffer.from('rehearsal'), nodePem)
  } else if (scriptKey(await readFile(INSTALL_NODE, 'utf8'))) {
    throw new Error('services/relay/install-node.sh checks a signature: give its key, --node-key')
  }
  const publicKey = checkKeys(pem, await readJson(KEYS))
  if (!notes.trim()) throw new Error('the release needs its notes')
  if (await git('status', '--porcelain', '--untracked-files=no')) {
    throw new Error('this checkout has changes: release from the commit as it was built')
  }
  const commit = await git('rev-parse', 'HEAD')
  const source = await takeRun(id, commit, outside.api)
  if ((await findRelease(source.version, outside.api))?.draft === false) {
    throw new Error(`v${source.version} is already published`)
  }
  await claimFolder(folder, source)
  console.log(`Releasing ${source.version} from run ${id} at ${commit}`)
  const build = await takeBuild(folder, source, outside.api)

  const work = path.join(folder, 'work')
  const config = await signingConfig(identity.hash !== undefined)
  const release = { source, publicKey, config, identity }
  /** @type {Record<string, string>} */
  const mac = {}
  for (const arch of ARCHES) {
    const dmg = path.join(build, artifactName(`mac-${arch}`), dmgName(source.version, arch))
    mac[arch] = await makeMacApp(arch, work, dmg, release, outside)
  }
  const programs = await makeMacPrograms(work, build, release, outside)

  const done = path.join(folder, 'release')
  if (!(await exists(done))) {
    const partial = `${done}.partial`
    await rm(partial, { recursive: true, force: true })
    await mkdir(partial)
    await gather(partial, { source, build, mac, programs, notes, pem })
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
 * Makes the draft public, once GitHub still has exactly the folder's files, and checks the tag.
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
    const fields = { draft: false, make_latest: 'true' }
    await outside.send('PATCH', `repos/${REPO}/releases/${found.id}`, fields)
  }
  const tag = await outside.api(`repos/${REPO}/git/ref/tags/v${version}`)
  if (tag.object.sha !== commit)
    throw new Error(`v${version} tags ${tag.object.sha}, not ${commit}`)
  const latest = await outside.api(`repos/${REPO}/releases/latest`)
  if (latest.tag_name !== `v${version}`) throw new Error(`the latest Release is ${latest.tag_name}`)
  console.log(`Published v${version} at ${commit}`)
}

/** GitHub through gh's own sign-in, and Apple through the notarytool profile. @returns {Outside} */
function outsideWorld() {
  const profile = ['--keychain-profile', `${process.env.APPLE_KEYCHAIN_PROFILE}`]
  const json = ['--output-format', 'json']
  return {
    api: github,
    async send(method, route, body) {
      const args = ['api', '--method', method, route]
      if (body) {
        const file = path.join(
          temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-')),
          'body.json',
        )
        await writeFile(file, JSON.stringify(body))
        args.push('--input', file)
      }
      const { stdout } = await run('gh', args)
      return stdout.trim() ? JSON.parse(stdout) : null
    },
    upload: (tag, files) =>
      runLong('gh', ['release', 'upload', tag, '--repo', REPO, '--clobber', ...files]),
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
   or: node tools/yuyu/release-rehearsal.mjs   (no keys, no network)`

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { key: { type: 'string' }, notes: { type: 'string' }, 'node-key': { type: 'string' } },
  })
  const [first, second, ...rest] = positionals
  if (!first || !second || rest.length > 0) throw new Error(USAGE)
  const folder = path.resolve(second)
  if (first === 'publish') return publishRelease(folder, outsideWorld())
  if (!/^\d+$/.test(first) || !values.key || !values.notes) throw new Error(USAGE)
  const qualifier = process.env.CSC_NAME?.trim() ?? ''
  if (!/^[0-9A-F]{40}$/i.test(qualifier)) {
    throw new Error(
      'set CSC_NAME to the SHA-1 of the Developer ID Application identity that `security find-identity -v -p codesigning` lists',
    )
  }
  checkCredentials(process.env)
  const identity = await identityFor(qualifier)
  const pem = await readFile(path.resolve(values.key), 'utf8')
  const notes = await readFile(path.resolve(values.notes), 'utf8')
  const nodeKey = values['node-key']
  const nodePem = nodeKey ? await readFile(path.resolve(nodeKey), 'utf8') : undefined
  // A profile that does not sign in would otherwise show only once the first app is signed.
  const profile = `${process.env.APPLE_KEYCHAIN_PROFILE}`
  await run('xcrun', ['notarytool', 'history', '--keychain-profile', profile])
  await makeRelease({ run: first, folder, pem, notes, identity, nodePem }, outsideWorld())
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) runSigning(main)
