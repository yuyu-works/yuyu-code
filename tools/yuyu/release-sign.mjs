// @ts-check
// Puts a release's files together and signs them with the update key and the node key. Whoever has
// the update key can give every installed app an update, so what holds it runs only this
// repository's own code on Node.js alone: no package, and no program that was built.
//
// tools/yuyu/release.mjs does this on a Mac. The Sign release workflow does it in a job of its own,
// with the keys in UPDATE_KEY and NODE_KEY:
//
//   node tools/yuyu/release-sign.mjs <folder>
//
// The folder has source.json and notes.md; build/ and record/, the Release run's artifacts; apple/
// and apple.json, what release.mjs sign left; and feeds.json, what release.mjs check did. Each file
// must have the SHA-256 that the run, or the job that signed it for Apple, recorded. It leaves
// release/ and site/ there, as release.mjs does.

import { createPrivateKey, createPublicKey } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  buildAndSignNativePluginsManifest,
  NATIVE_PLUGINS_MANIFEST_FILE,
} from '../workflow/build-native-plugins-manifest.mjs'
import { clone, readJson, runLong, runSigning, temporaryFolder } from './commands.mjs'
import { kettuKeysIn } from './kettu-keys.mjs'
import { checkMarketKey } from './market-key.mjs'
import { signSums } from './node-key.mjs'
import {
  artifactName,
  bridgeNames,
  buildParts,
  checkNames,
  DAEMON_SUMS,
  DAEMON_TARGETS,
  daemonName,
  dmgName,
  extensionNames,
  FEEDS,
  filesOf,
  hashOf,
  highlightsFolder,
  highlightsOf,
  joinParts,
  macZipName,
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
/** The daemon's package that holds Mac programs, and the bridge's builds for a Mac. */
export const MAC_DAEMON = 'yuyu-daemon-darwin-arm64'
export const isMacBridge = (/** @type {string} */ name) => name.includes('-darwin-')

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

// ---- What it is given ----

/**
 * Checks every file of a run's artifacts against the run's own record.
 * @param {string} build
 * @param {any} record
 * @param {import('./release.mjs').Source} source
 */
export async function checkBuild(build, record, { run: id, commit, version }) {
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
}

/** The files signed for Apple, each in its folder of apple/. @param {string} version */
export function appleFiles(version) {
  const bridges = bridgeNames(versionsOf(version, ROOT).bridge).filter(isMacBridge)
  const app = (/** @type {string} */ arch) => {
    const zip = macZipName(version, arch)
    return [zip, `${zip}.blockmap`, dmgName(version, arch)].sort()
  }
  return /** @type {Record<string, string[]>} */ ({
    'mac-arm64': app('arm64'),
    'mac-x64': app('x64'),
    programs: [
      `${MAC_DAEMON}.tar.gz`,
      ...bridges,
      ...bridges.map((name) => `${name}.meta.json`),
    ].sort(),
  })
}

/** The SHA-256 of each file signed for Apple. @param {string} apple @param {string} version */
export async function appleRecord(apple, version) {
  const parts = appleFiles(version)
  await checkNames(apple, Object.keys(parts))
  /** @type {Record<string, string>} */
  const record = {}
  for (const [part, names] of Object.entries(parts)) {
    await checkNames(path.join(apple, part), names)
    for (const name of names) record[`${part}/${name}`] = await hashOf(path.join(apple, part, name))
  }
  return record
}

/** @param {string} apple @param {Record<string, string>} record @param {string} version */
export async function checkApple(apple, record, version) {
  const actual = await appleRecord(apple, version)
  for (const [name, sha256] of Object.entries(actual)) {
    if (record[name] !== sha256) {
      throw new Error(`${name} is not the file signed for Apple: its SHA-256 is ${sha256}`)
    }
  }
  if (!isDeepStrictEqual(actual, record)) throw new Error('files signed for Apple are missing')
}

// ---- The release's files ----

/** @typedef {{ version: string, files: { url: string, sha512: string, size?: number, blockMapSize?: number }[], path: string, sha512: string, releaseDate: string }} Feed */
/**
 * @typedef {object} Parts
 * @property {string} version
 * @property {string} build the run's artifacts
 * @property {Record<string, string>} mac the signed installers' folder of each architecture
 * @property {string} programs the folder of the other signed programs
 * @property {Record<string, Feed>} feeds
 * @property {string} notes
 * @property {string} pem
 * @property {(feed: Feed & { releaseNotes: string }) => string} [feedText]
 */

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
 * An update file as YAML, with no package to write it: JSON's strings and numbers are YAML's. It
 * refuses any field it does not know, as the one who joined the files had packages loaded.
 * @param {Feed & { releaseNotes: string }} feed
 */
export function plainFeed({
  version,
  files,
  path: first,
  sha512,
  releaseDate,
  releaseNotes,
  ...rest
}) {
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(releaseDate)) throw new Error('a feed has no release date')
  const lines = [`version: ${JSON.stringify(version)}`, 'files:']
  const unknown = Object.keys(rest)
  for (const { url, sha512: hash, size, blockMapSize, ...other } of files) {
    unknown.push(...Object.keys(other))
    lines.push(`  - url: ${JSON.stringify(url)}`, `    sha512: ${JSON.stringify(hash)}`)
    for (const [name, value] of Object.entries({ size, blockMapSize })) {
      if (value === undefined) continue
      if (!Number.isSafeInteger(value)) throw new Error(`a feed's ${name} is not a number`)
      lines.push(`    ${name}: ${value}`)
    }
  }
  if (unknown.length > 0) throw new Error(`a feed also has ${unknown.join(', ')}`)
  for (const [name, value] of Object.entries({ path: first, sha512, releaseDate, releaseNotes })) {
    lines.push(`${name}: ${JSON.stringify(value)}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Puts the release together in `folder`: what was signed here in place of what the run built, the
 * joined update files, and every signature and checksum.
 * @param {string} folder
 * @param {Parts} from
 */
export async function gather(
  folder,
  { version, build, mac, programs, feeds, notes, pem, feedText = plainFeed },
) {
  const versions = versionsOf(version, ROOT)
  const part = (/** @type {string} */ name) => path.join(build, artifactName(name))
  const take = (/** @type {string} */ from, /** @type {string} */ name) =>
    clone(path.join(from, name), path.join(folder, name))

  const pictures = await highlightsOf(version)
  for (const name of pictures) await take(highlightsFolder(version), name)
  const wanted = [...releaseFiles(versions), ...pictures].sort()
  for (const arch of ['x64', 'arm64']) {
    const zip = macZipName(version, arch)
    for (const name of [zip, `${zip}.blockmap`, dmgName(version, arch)]) await take(mac[arch], name)
  }
  for (const name of ['win-x64', 'win-arm64', 'linux-x64', 'linux-arm64']) {
    const files = buildParts(versions)[name].filter((file) => !file.endsWith('.yml'))
    for (const file of files) await take(part(name), file)
  }
  for (const name of Object.keys(FEEDS(version))) {
    await checkFeed(folder, name, version, feeds[name])
    await writeFile(path.join(folder, name), feedText({ ...feeds[name], releaseNotes: notes }))
  }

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

/**
 * Lays the files out as the download service serves them: the release under download/v<version>/,
 * the relay where its install scripts look, and the browser extension where the site links it.
 * @param {string} folder
 * @param {string} version
 * @param {string} [nodePem] the key install-node.sh checks SHA256SUMS with
 */
export async function layOutSite(folder, version, nodePem) {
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
  await put(release, [...(await filesOf(release, versions)), SUMS], `download/v${version}`)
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

/**
 * The workflow's step with the keys. Nothing is signed unless every file is the recorded one.
 * @param {string} folder
 * @param {{ pem: string, nodePem: string, allowLegacyUnkeyedMarket?: boolean }} keys
 */
export async function signRelease(folder, { pem, nodePem, allowLegacyUnkeyedMarket }) {
  const inside = (/** @type {string[]} */ ...names) => path.join(folder, ...names)
  /** @type {import('./release.mjs').Source} */
  const source = await readJson(inside('source.json'))
  const { version } = source
  const notes = await readFile(inside('notes.md'), 'utf8')
  if (!notes.trim()) throw new Error('the release needs its notes')
  checkKeys(pem, await readJson(path.join(ROOT, 'src/main/update-keys.json')))
  checkMarketKey({ root: ROOT, allowLegacyUnkeyed: Boolean(allowLegacyUnkeyedMarket) })
  signSums(Buffer.from('rehearsal'), nodePem)
  await checkBuild(inside('build'), await readJson(inside('record', RECORD)), source)
  await checkApple(inside('apple'), await readJson(inside('apple.json')), version)
  console.log('Every file is the one recorded')
  const partial = inside('release.partial')
  await rm(partial, { recursive: true, force: true })
  await mkdir(partial)
  await gather(partial, {
    version,
    build: inside('build'),
    mac: { arm64: inside('apple/mac-arm64'), x64: inside('apple/mac-x64') },
    programs: inside('apple/programs'),
    feeds: await readJson(inside('feeds.json')),
    notes,
    pem,
  })
  await rename(partial, inside('release'))
  await writeFile(inside('release.json'), JSON.stringify(source))
  await layOutSite(folder, version, nodePem)
  console.log(await readFile(inside('release', SUMS), 'utf8'))
}

async function main() {
  const [folder, ...rest] = process.argv.slice(2)
  if (!folder || rest.length > 0)
    throw new Error('usage: node tools/yuyu/release-sign.mjs <folder>')
  const { UPDATE_KEY: pem, NODE_KEY: nodePem, ALLOW_LEGACY_UNKEYED_MARKET } = process.env
  delete process.env.UPDATE_KEY
  delete process.env.NODE_KEY
  if (!pem || !nodePem) throw new Error('UPDATE_KEY and NODE_KEY hold the keys')
  await signRelease(path.resolve(folder), {
    pem,
    nodePem,
    allowLegacyUnkeyedMarket: ALLOW_LEGACY_UNKEYED_MARKET === '1',
  })
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) runSigning(main)
