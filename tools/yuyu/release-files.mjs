// @ts-check
// The files of a Yuyu Code release: what each job of the release workflow builds, and what people
// and programs download. The workflow packs its builds by this list, tools/yuyu/release.mjs makes
// the release from it, and a test holds the table in README.md to it, so a file nobody makes, or
// one nobody asks for, shows in one place.
//
//   node tools/yuyu/release-files.mjs pack <part> <version> <new folder> <folder>...
//   node tools/yuyu/release-files.mjs join <version> <commit> <folder of parts> <new file>
//   node tools/yuyu/release-files.mjs highlights <version>
//
// `pack` copies a part's files, found by name in the folders given, into the new folder with their
// SHA256SUMS. `join` checks every part and writes one record of the whole build, which names each
// file's size and SHA-256 and is what release.mjs checks its downloads against. `highlights` checks
// the pictures a version has for its notes, if any. No dependencies, so a job can run it before or
// without pnpm install.

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PROTOCOL_BRIDGE_TARGETS,
  protocolBridgeAssetName,
  readProtocolBridgeVersion,
} from '../workflow/build-native-plugins-manifest.mjs'
import { checkBlockMap } from './block-map.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export const SUMS = 'SHA256SUMS'
export const DAEMON_SUMS = 'yuyu-daemon-sha256sums.txt'
export const WEB = 'yuyu-web-relay.tar.gz'
export const WEB_SUMS = 'yuyu-web-sha256sums.txt'
export const PLUGINS = 'native-plugins-manifest.json'
/**
 * The pictures of the notes' highlight, one for each language and theme. No build makes them: a
 * release that has them finds them in `highlightsFolder`. The app asks for these names first and
 * takes no larger file, as src/main/release-notes-highlight.ts has it.
 */
export const HIGHLIGHTS = ['en', 'zh'].flatMap((lang) =>
  ['dark', 'light'].map((theme) => `highlight-${lang}-${theme}.png`),
)
const HIGHLIGHT_MAX_BYTES = 2 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
/** The workflow's artifact of a part, and of the record `join` writes. @param {string} part */
export const artifactName = (part) => `release-${part}`
export const RECORD = 'build.json'

/** @param {string} version */
export function checkVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || version === '0.0.0') {
    throw new Error(`${version} is not a version to release: it must be X.Y.Z, such as 0.1.0`)
  }
}

/** @typedef {{ app: string, bridge: string, extension: string }} Versions */

/**
 * The versions in a release's file names: the app's, which its daemon and relay share, and the
 * protocol bridge's and the browser extension's own.
 * @param {string} app
 * @param {string} [root]
 * @returns {Versions}
 */
export function versionsOf(app, root = ROOT) {
  checkVersion(app)
  const extension = path.join(root, 'apps/browser-extension/package.json')
  return {
    app,
    bridge: readProtocolBridgeVersion(path.join(root, 'native/bridge/version.json')),
    extension: JSON.parse(readFileSync(extension, 'utf8')).version,
  }
}

/** @param {string} version @param {string} arch */
export const dmgName = (version, arch) => `Yuyu-Code-${version}-${arch}.dmg`
/** @param {string} version @param {string} arch */
export const macZipName = (version, arch) => `Yuyu-Code-${version}-${arch}-mac.zip`
/** @param {string} version @param {string} arch */
export const setupName = (version, arch) => `Yuyu-Code-${version}-${arch}-setup.exe`
/** electron-builder names x64 x86_64 in an AppImage. @param {string} arch */
export const appImageName = (arch) => `Yuyu-Code-${arch === 'x64' ? 'x86_64' : arch}.AppImage`
/** @param {string} target */
export const daemonName = (target) => `yuyu-daemon-${target}.tar.gz`
export const DAEMON_TARGETS = ['linux-x64', 'linux-arm64', 'darwin-arm64']

/** @param {string} version */
export function relayNames(version) {
  return ['linux', 'darwin', 'windows'].flatMap((os) =>
    ['amd64', 'arm64'].map(
      (arch) => `yuyu-relay-${version}-${os}-${arch}.${os === 'windows' ? 'zip' : 'tar.gz'}`,
    ),
  )
}

/** @param {string} version the extension's */
export const extensionNames = (version) =>
  ['chrome', 'edge'].map((browser) => `yuyu-code-browser-connector-${version}-${browser}.zip`)

/** @param {string} version the bridge's */
export const bridgeNames = (version) =>
  PROTOCOL_BRIDGE_TARGETS.map(([os, arch]) => protocolBridgeAssetName(version, os, arch))

/**
 * The files each part of the workflow's run builds. The macOS apps leave as ad hoc signed dmgs
 * alone, since signing makes their zips and their update file.
 * @param {Versions} versions
 * @returns {Record<string, string[]>}
 */
export function buildParts({ app, bridge, extension }) {
  return {
    'mac-arm64': [dmgName(app, 'arm64')],
    'mac-x64': [dmgName(app, 'x64')],
    'win-x64': [setupName(app, 'x64'), `${setupName(app, 'x64')}.blockmap`, 'latest.yml'],
    'win-arm64': [setupName(app, 'arm64'), `${setupName(app, 'arm64')}.blockmap`, 'latest.yml'],
    'linux-x64': [appImageName('x64'), 'latest-linux.yml'],
    'linux-arm64': [appImageName('arm64'), 'latest-linux-arm64.yml'],
    ...Object.fromEntries(
      DAEMON_TARGETS.map((target) => [`daemon-${target}`, [daemonName(target)]]),
    ),
    'protocol-bridge': bridgeNames(bridge),
    relay: relayNames(app),
    web: [WEB],
    extension: extensionNames(extension),
  }
}

/** Each update file and the installers it lists, the first of them its top-level one. */
export const FEEDS = /** @type {(version: string) => Record<string, string[]>} */ (
  (version) => ({
    'latest-mac.yml': [macZipName, dmgName].flatMap((name) =>
      ['x64', 'arm64'].map((arch) => name(version, arch)),
    ),
    'latest.yml': ['x64', 'arm64'].map((arch) => setupName(version, arch)),
    'latest-linux.yml': [appImageName('x64')],
    'latest-linux-arm64.yml': [appImageName('arm64')],
  })
)

/** The files the update key signs, each with a .sig beside it. @param {string} version */
export const signedFiles = (version) => [...Object.keys(FEEDS(version)), 'install.sh', DAEMON_SUMS]

/**
 * Everything in the release, which GitHub and the download service hold alike under
 * download/v<version>/, but for the highlight's pictures, which not every release has, and for
 * SHA256SUMS, which lists all of these and the pictures.
 * @param {Versions} versions
 * @returns {string[]}
 */
export function releaseFiles({ app, bridge }) {
  const signed = signedFiles(app)
  return [
    ...new Set([
      ...Object.values(FEEDS(app)).flat(),
      // With the block map of a Mac's zip or a Windows installer there, the updater downloads only
      // the blocks that changed.
      ...[macZipName, setupName].flatMap((name) =>
        ['x64', 'arm64'].map((arch) => `${name(app, arch)}.blockmap`),
      ),
      ...signed,
      ...signed.map((name) => `${name}.sig`),
      ...DAEMON_TARGETS.map(daemonName),
      ...bridgeNames(bridge),
      PLUGINS,
      ...relayNames(app),
      WEB,
      WEB_SUMS,
    ]),
  ].sort()
}

/** @param {string} file @param {'sha256' | 'sha512'} [algorithm] @param {'hex' | 'base64'} [encoding] */
export async function hashOf(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

/** The lines of a SHA256SUMS for files of a folder. @param {string} folder @param {string[]} names */
export async function sumsOf(folder, names) {
  let sums = ''
  for (const name of names) sums += `${await hashOf(path.join(folder, name))}  ${name}\n`
  return sums
}

/** @param {string} folder @param {string[]} names */
export async function checkNames(folder, names) {
  const found = (await readdir(folder)).sort()
  const missing = names.filter((name) => !found.includes(name))
  const extra = found.filter((name) => !names.includes(name))
  if (missing.length > 0) throw new Error(`${folder} has no ${missing.join(', ')}`)
  if (extra.length > 0) throw new Error(`${folder} also has ${extra.join(', ')}`)
}

/** Where a version's pictures are. @param {string} version @param {string} [root] */
export const highlightsFolder = (version, root = ROOT) =>
  path.join(root, 'tools/yuyu/highlights', version)

/**
 * The pictures a version has: all of them, each as the app takes it, or none without the folder.
 * @param {string} version
 * @param {string} [root]
 */
export async function highlightsOf(version, root = ROOT) {
  checkVersion(version)
  const folder = highlightsFolder(version, root)
  if (!existsSync(folder)) return []
  await checkNames(folder, HIGHLIGHTS)
  for (const name of HIGHLIGHTS) {
    const picture = await readFile(path.join(folder, name))
    if (!picture.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new Error(`${name} of ${version} is not a PNG`)
    }
    if (picture.length > HIGHLIGHT_MAX_BYTES) {
      throw new Error(
        `${name} of ${version} has ${picture.length} bytes: the app takes up to ${HIGHLIGHT_MAX_BYTES}`,
      )
    }
  }
  return HIGHLIGHTS
}

/**
 * What a release's folder must hold but for SHA256SUMS: all four pictures once it has one.
 * @param {string} folder
 * @param {Versions} versions
 */
export async function filesOf(folder, versions) {
  const found = await readdir(folder)
  const pictures = HIGHLIGHTS.some((name) => found.includes(name)) ? HIGHLIGHTS : []
  return [...releaseFiles(versions), ...pictures].sort()
}

/** @param {string} part @param {string} version @param {string} out @param {string[]} folders */
async function pack(part, version, out, folders) {
  const names = buildParts(versionsOf(version))[part]
  if (!names) throw new Error(`no part of the release is called ${part}`)
  await mkdir(out)
  for (const name of names) {
    const found = []
    for (const folder of folders) {
      const file = path.join(folder, name)
      if ((await stat(file).catch(() => null))?.size) found.push(file)
    }
    if (found.length !== 1) {
      throw new Error(`${found.length} files called ${name} in ${folders.join(', ')}, not one`)
    }
    await copyFile(found[0], path.join(out, name))
  }
  const sums = await sumsOf(out, names)
  await writeFile(path.join(out, SUMS), sums)
  return sums
}

/**
 * Checks the parts of a build, one folder each, and returns its record.
 * @param {string} version
 * @param {string} commit
 * @param {string} folder
 */
export async function joinParts(version, commit, folder) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${commit} is not a commit`)
  const parts = buildParts(versionsOf(version))
  await checkNames(folder, Object.keys(parts).map(artifactName))
  /** @type {Record<string, { size: number, sha256: string }>} */
  const files = {}
  for (const [part, names] of Object.entries(parts)) {
    const from = path.join(folder, artifactName(part))
    await checkNames(from, [...names, SUMS])
    const sums = await sumsOf(from, names)
    if ((await readFile(path.join(from, SUMS), 'utf8')) !== sums) {
      throw new Error(`the files of ${part} are not the ones its ${SUMS} lists`)
    }
    for (const name of names.filter((one) => one.endsWith('.blockmap'))) {
      await checkBlockMap(path.join(from, name.replace(/\.blockmap$/, '')))
    }
    for (const line of sums.trimEnd().split('\n')) {
      const [sha256, name] = line.split('  ')
      files[`${part}/${name}`] = { size: (await stat(path.join(from, name))).size, sha256 }
    }
  }
  return { version, commit, files }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'pack' && args.length >= 4) {
    const [part, version, out, ...folders] = args
    process.stdout.write(await pack(part, version, out, folders))
  } else if (command === 'join' && args.length === 4) {
    const [version, commit, folder, out] = args
    const record = await joinParts(version, commit, folder)
    await writeFile(out, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
    for (const [name, { sha256 }] of Object.entries(record.files)) console.log(`${sha256}  ${name}`)
  } else if (command === 'highlights' && args.length === 1) {
    const [version] = args
    const { length } = await highlightsOf(version)
    const folder = path.relative(ROOT, highlightsFolder(version))
    console.log(`Pictures for the highlight of ${version}: ${length || `none, without ${folder}`}`)
  } else {
    throw new Error(
      'usage: release-files.mjs pack <part> ... | join <version> ... | highlights <version>',
    )
  }
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
