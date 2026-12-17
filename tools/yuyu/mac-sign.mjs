// @ts-check
// Signs a macOS release of Yuyu Code with the Developer ID certificate on the one Mac that keeps
// it, notarizes it and makes the release's files there, so the machines that build need neither the
// certificate nor Apple's credentials. The package workflow builds the app for each architecture,
// ad hoc signed in a dmg; on that Mac, in a checkout of the commit on main both runs built:
//
//   CSC_NAME=<the identity's SHA-1> APPLE_KEYCHAIN_PROFILE=<notarytool profile> \
//     node tools/yuyu/mac-sign.mjs <mac-arm64 run id> <mac-x64 run id> <new folder>
//
// It downloads the two dmgs itself and takes them only as GitHub says those runs made them: what is
// beside a file somebody hands over proves nothing about it. It signs each app inside out as
// electron-builder signs with electron-builder.mac-signed.yml (the hardened runtime, the
// entitlements and the sign hook in its mac.sign), through electron-builder's own code, notarizes
// and staples it, and makes the dmg and the zip Squirrel.Mac updates from with electron-builder
// --prepackaged, which signs nothing more. The new folder appears only once everything in it is
// checked: both architectures' installers, the one latest-mac.yml that lists them and SHA256SUMS.
//
// A build says in its build-info.json which commit it is of and how it updates. A release takes
// only builds that install their updates; with --private it takes one or both architectures of a
// build for a few people, with updates off, and makes no latest-mac.yml, so that one never joins
// the updates everybody gets.
//
//   CSC_NAME=- node tools/yuyu/mac-sign.mjs <run id or dmg>...
//
// rehearses on any Mac: it signs ad hoc, without the hardened runtime or notarization, runs the
// same steps and checks, and keeps none of the files, so nothing of a rehearsal can be released.
// It only says what a release would refuse of how a build updates.
//
// tools/yuyu/release.mjs makes a whole release from a run of the release workflow, whose apps it
// signs with the functions here.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util'
import { parse, stringify } from 'yaml'
import { SECRETS } from '../workflow/mac-signing.mjs'
import { validateTicket } from '../workflow/mac-stapler.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASE_CONFIG = 'electron-builder.yml'
const SIGNED_CONFIG = 'electron-builder.mac-signed.yml'
export const REPO = 'yuyu-works/yuyu-code'
const WORKFLOW = '.github/workflows/package.yml'
export const RELEASE_WORKFLOW = '.github/workflows/release.yml'
const MANIFEST = 'latest-mac.yml'
/** The architectures as electron-builder orders and names them, with lipo's names. */
const ARCHES = /** @type {Record<string, string>} */ ({ x64: 'x86_64', arm64: 'arm64' })
const ICON = 'Contents/Resources/icon.icns'
const ENTITLEMENTS = 'build/entitlements.mac.plist'

const rootRequire = createRequire(path.join(ROOT, 'package.json'))
// electron-builder's internals, as tools/workflow/mac-sign-app.mjs reaches them.
const builderRequire = createRequire(rootRequire.resolve('electron-builder/package.json'))
/** @type {{ getConfig: (dir: string, file: string, options: null) => Promise<any> }} */
const { getConfig } = builderRequire('app-builder-lib/out/util/config/config')
/** @type {any} */
const { MacTargetHelper } = builderRequire('app-builder-lib/out/mac/MacTargetHelper')
const libRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'))
/** @type {{ extractFile: (archive: string, file: string) => Buffer }} */
const asar = libRequire('@electron/asar')
/** @type {{ parse: (xml: string) => unknown }} */
const plist = libRequire('plist')

/** @typedef {{ name: string, hash?: string }} Identity */
/** @typedef {{ url: string, sha512: string, size: number }} ManifestFile */

// ---- What it prints ----

/** Names redact cannot know by their form, such as the certificate's. @type {Set<string>} */
const privateNames = new Set()

/**
 * `text` without what Apple's tools say about a person: certificate names, team ids, addresses and
 * the home folder's name. The certificate's types and labels stay, so an error still reads.
 * @param {string} text
 */
export function redact(text) {
  let out = text
  for (const name of privateNames) out = out.replaceAll(name, '[redacted]')
  return out
    .replace(/\b(Authority|origin)=.*/g, '$1=[redacted]')
    .replace(
      /\b((?:Developer ID|Apple|Mac|3rd Party Mac|iPhone)(?: \w+)* ?(?:Application|Installer|Development|Distribution|Developer)): [^"'\r\n]+/g,
      '$1: [redacted]',
    )
    .replace(
      /(\bteam[ _-]?(?:id(?:entifier)?)?["']?\s*[:=]?\s*["'(]?)\b[A-Z0-9]{10}\b/gi,
      '$1[redacted]',
    )
    .replace(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi, '[redacted]')
    .replace(/\/Users\/[^/\s"':]+/g, '~')
}

/**
 * Sends all this process prints to `stream` through redact, a line at a time: its own text, its
 * children's and what electron-builder's code and the notarizing one print or throw.
 * @param {NodeJS.WriteStream} stream
 */
function redactStream(stream) {
  const write = stream.write.bind(stream)
  let rest = ''
  stream.write = (/** @type {string | Uint8Array} */ chunk) => {
    const text = rest + (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    const end = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
    rest = text.slice(end)
    return end === 0 || write(redact(text.slice(0, end)))
  }
  process.on('exit', () => rest && write(redact(rest)))
}

// ---- Commands, and what is undone however the script ends ----

const stop = new AbortController()
const execute = promisify(execFile)

/**
 * @param {string} command
 * @param {string[]} args
 */
export function run(command, args) {
  return execute(command, args, { maxBuffer: 64 * 1024 * 1024, signal: stop.signal })
}

/**
 * Runs a long command, its output shown as it comes or written to `file`.
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, file?: string }} [options]
 */
export async function runLong(command, args, { env = process.env, file } = {}) {
  const output = file ? await open(file, 'wx') : null
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ['ignore', output ? output.fd : 'pipe', 'pipe'],
        env,
        signal: stop.signal,
      })
      child.stdout?.setEncoding('utf8').on('data', (text) => process.stdout.write(text))
      child.stderr?.setEncoding('utf8').on('data', (text) => process.stderr.write(text))
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0
          ? resolve(undefined)
          : reject(new Error(`${path.basename(command)} exited with ${code}`)),
      )
    })
  } finally {
    await output?.close()
  }
}

/** Folders to remove and dmgs to eject, the last one first. @type {(() => void)[]} */
const undos = []

function undoLast() {
  const undo = undos.pop()
  try {
    undo?.()
  } catch (error) {
    console.error(`Could not clean up: ${error instanceof Error ? error.message : error}`)
  }
}

/** @param {string} prefix @returns {string} a new folder that only this user can open */
export function temporaryFolder(prefix) {
  const folder = mkdtempSync(prefix)
  undos.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/**
 * Mounts a dmg read-only for `use`, and always ejects it. Mounting and ejecting block, so a signal
 * finds the dmg either mounted and listed in `undos` or not mounted.
 * @template T
 * @param {string} dmg
 * @param {string} mount a new folder
 * @param {(mount: string) => Promise<T>} use
 */
export async function withDmg(dmg, mount, use) {
  await mkdir(mount)
  const flags = ['-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]
  execFileSync('hdiutil', ['attach', dmg, ...flags], { stdio: 'pipe' })
  undos.push(() => {
    for (let attempt = 1; ; attempt++) {
      try {
        execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'pipe' })
        return
      } catch (error) {
        if (attempt === 3) throw error
        execFileSync('sleep', ['1'])
      }
    }
  })
  try {
    return await use(mount)
  } finally {
    undoLast()
  }
}

/** @param {string} file @param {'sha256' | 'sha512'} algorithm @param {'hex' | 'base64'} encoding */
async function hashOf(file, algorithm, encoding) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

// ---- Where a build comes from ----

/** @param {string} version @param {string} arch */
const dmgName = (version, arch) => `Yuyu-Code-${version}-${arch}.dmg`
/** @param {string} version @param {string} arch */
const zipName = (version, arch) => `Yuyu-Code-${version}-${arch}-mac.zip`

/**
 * GitHub's API, through gh's own sign-in: the answer as JSON, or its bytes in `file`.
 * @param {string} route
 * @param {string} [file]
 * @returns {Promise<any>}
 */
export async function github(route, file) {
  if (file) return runLong('gh', ['api', route], { file })
  return JSON.parse((await run('gh', ['api', route])).stdout)
}

/**
 * What GitHub says of a run, once it is a successful one of `workflow` on our main at `commit`.
 * @param {string} id
 * @param {{ commit: string, workflow: string }} expected
 * @param {typeof github} [api]
 */
export async function checkRun(id, { commit, workflow }, api = github) {
  const found = await api(`repos/${REPO}/actions/runs/${id}`)
  const facts = [
    ['repository', found.repository?.full_name, REPO],
    ['source repository', found.head_repository?.full_name, REPO],
    ['workflow', found.path, workflow],
    ['trigger', found.event, 'workflow_dispatch'],
    ['branch', found.head_branch, 'main'],
    ['result', found.conclusion, 'success'],
    ['commit', found.head_sha, commit],
  ]
  for (const [what, actual, expected] of facts) {
    if (actual !== expected) throw new Error(`run ${id}: its ${what} is ${actual}, not ${expected}`)
  }
  return found
}

/**
 * Downloads an artifact into a new folder, once it has the digest GitHub took of it when the run
 * uploaded it.
 * @param {string} id the run's
 * @param {{ id: number, digest: string }} artifact
 * @param {string} folder
 * @param {typeof github} [api]
 */
export async function downloadArtifact(id, artifact, folder, api = github) {
  await mkdir(folder)
  const zip = path.join(folder, 'artifact.zip')
  await api(`repos/${REPO}/actions/artifacts/${artifact.id}/zip`, zip)
  if (`sha256:${await hashOf(zip, 'sha256', 'hex')}` !== artifact.digest) {
    throw new Error(`run ${id}: the download is not the artifact the run uploaded`)
  }
  await run('ditto', ['-x', '-k', zip, folder])
  await rm(zip)
}

/**
 * Downloads the dmg a run of the package workflow built from `commit` on main, with nothing taken
 * on the download's own word: GitHub says which workflow, commit and branch the run was, and the
 * digest it took of the artifact when the run uploaded it.
 * @param {string} id
 * @param {{ commit: string, version: string, folder: string }} build `folder` is a new one
 * @param {typeof github} [api]
 * @returns {Promise<string>} the dmg
 */
export async function downloadBuild(id, { commit, version, folder }, api = github) {
  const found = await checkRun(id, { commit, workflow: WORKFLOW }, api)
  // A re-run keeps the run id, and the artifact list does not identify the attempt.
  if (found.run_attempt !== 1) {
    throw new Error(
      `run ${id}: expected run_attempt 1, got ${JSON.stringify(found.run_attempt)}. Start a new run.`,
    )
  }
  const { total_count, artifacts } = await api(`repos/${REPO}/actions/runs/${id}/artifacts`)
  if (total_count !== 1) {
    throw new Error(
      `run ${id}: expected exactly one artifact, got total_count ${JSON.stringify(total_count)}`,
    )
  }
  const arch = Object.keys(ARCHES).find(
    (name) => artifacts[0]?.name === `yuyu-code-mac-${name}-${commit.slice(0, 7)}`,
  )
  if (artifacts.length !== 1 || !arch || artifacts[0].expired) {
    throw new Error(`run ${id} has no one macOS package to download: build it again`)
  }
  await downloadArtifact(id, artifacts[0], folder, api)
  return path.join(folder, dmgName(version, arch))
}

/** @param {string[]} args */
export async function git(...args) {
  return (await run('git', ['-C', ROOT, ...args])).stdout.trim()
}

/**
 * What the app's build-info.json says otherwise than `expected`: the commit and version it was
 * built from, and whether it installs its updates, links to them or has them off, which is fixed
 * when the app is built.
 * @param {string} app
 * @param {{ version: string, commit: string, updateMode: string }} expected
 * @returns {Promise<string[]>}
 */
export async function buildDifferences(app, expected) {
  const file = 'out/main/build-info.json'
  /** @type {Record<string, unknown>} */
  let info
  try {
    info = JSON.parse(`${asar.extractFile(path.join(app, 'Contents/Resources/app.asar'), file)}`)
  } catch {
    return [`it has no readable ${file} to say how it was built`]
  }
  return Object.entries(expected)
    .filter(([key, value]) => info?.[key] !== value)
    .map(([key, value]) => `its ${key} is ${JSON.stringify(info?.[key])}, not "${value}"`)
}

// ---- What an app holds ----

/** @param {string} file */
async function isProgram(file) {
  const handle = await open(file)
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0)
    return bytesRead === 4 && /^(cffaedfe|cefaedfe|cafebabe|cafebabf)$/.test(buffer.toString('hex'))
  } finally {
    await handle.close()
  }
}

/**
 * The app's programs and libraries, as paths in it. Signing walks an app through its links and
 * writes to what it finds, so this walks the same way first and refuses a link that leads out of
 * the app, to nothing or around in a circle, and what is neither a file nor a folder.
 * @param {string} app
 * @returns {Promise<Set<string>>}
 */
export async function programsIn(app) {
  if (!(await lstat(app)).isDirectory()) throw new Error(`${path.basename(app)} is not an app`)
  const root = await realpath(app)
  /** @type {Set<string>} */
  const programs = new Set()
  const walk = async (/** @type {string} */ folder, /** @type {string[]} */ around) => {
    for (const name of await readdir(folder)) {
      const file = path.join(folder, name)
      const shown = path.relative(root, file)
      if (/\p{Cc}/u.test(name)) throw new Error(`the app has a file name with control characters`)
      const real = await realpath(file).catch(() => '')
      if (
        !real.startsWith(root + path.sep) ||
        path.isAbsolute(await readlink(file).catch(() => ''))
      )
        throw new Error(`${shown} in the app leads out of it or to nothing`)
      const entry = await stat(real)
      if (entry.isDirectory()) {
        if (around.includes(real)) throw new Error(`${shown} in the app leads back around itself`)
        await walk(real, [...around, real])
      } else if (!entry.isFile()) {
        throw new Error(`${shown} in the app is neither a file nor a folder`)
      } else if (await isProgram(real)) {
        programs.add(path.relative(root, real))
      }
    }
  }
  await walk(root, [root])
  return programs
}

/**
 * What the package for an architecture ships, so a build that lost a part on the way is not signed.
 * Programs have the app's architecture. serve-sim is installed on Apple silicon alone, so the app
 * for Intel comes without it.
 * @param {string} arch
 */
export function requiredParts(arch) {
  const modules = 'Contents/Resources/app.asar.unpacked/node_modules'
  return {
    programs: [
      'Contents/PlugIns/YuyuDockTile.docktileplugin/Contents/MacOS/YuyuDockTile',
      'Contents/Resources/helpers/kettu-mcp-bridge',
      'Contents/Resources/helpers/kettu-browser-host',
      'Contents/Resources/helpers/kettu-ios-device',
      'Contents/Resources/helpers/kettu-ios-usb-capture',
      'Contents/Resources/cua-driver/cua-driver',
      `${modules}/node-pty/build/Release/pty.node`,
      `${modules}/node-pty/build/Release/spawn-helper`,
      `${modules}/@node-datachannel/darwin-${arch}/node_datachannel.node`,
    ],
    files: [
      ICON,
      'Contents/Resources/app.asar',
      'Contents/Resources/helpers/scrcpy-server',
      ...(arch === 'arm64' ? [`${modules}/@expo/serve-sim/dist/native/serve-sim-native.node`] : []),
    ],
  }
}

/** @param {string} app @param {string} key */
async function infoOf(app, key) {
  const plist = path.join(app, 'Contents/Info.plist')
  return (await run('plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim()
}

/** @param {string} file @returns {Promise<string[]>} its architectures, as lipo names them */
async function architecturesOf(file) {
  return (await run('lipo', ['-archs', file])).stdout.trim().split(/\s+/)
}

/**
 * Checks that the app is the one this checkout builds, whole and for one architecture.
 * @param {string} app
 * @param {{ appId: string, productName: string }} config
 * @param {string} version
 * @returns {Promise<{ arch: string, programs: Set<string> }>}
 */
export async function checkApp(app, config, version) {
  const programs = await programsIn(app)
  const facts = {
    CFBundleIdentifier: config.appId,
    CFBundleShortVersionString: version,
    CFBundleExecutable: config.productName,
    CFBundleIconFile: path.basename(ICON),
  }
  for (const [key, expected] of Object.entries(facts)) {
    const actual = await infoOf(app, key)
    if (actual !== expected) throw new Error(`the app's ${key} is ${actual}, not ${expected}`)
  }
  const main = `Contents/MacOS/${config.productName}`
  if (!programs.has(main)) throw new Error(`the app has no ${main}`)
  const built = await architecturesOf(path.join(app, main))
  const arch = Object.keys(ARCHES).find((name) => isDeepStrictEqual(built, [ARCHES[name]]))
  if (!arch) throw new Error(`the app is built for ${built.join(' and ')}, not one architecture`)
  const required = requiredParts(arch)
  for (const part of required.programs) {
    if (
      !programs.has(part) ||
      !(await architecturesOf(path.join(app, part))).includes(ARCHES[arch])
    )
      throw new Error(`the app has no ${part} for ${arch}`)
  }
  for (const part of required.files) {
    const entry = await stat(path.join(app, part)).catch(() => null)
    if (!entry?.isFile() || entry.size === 0) throw new Error(`the app has no ${part}`)
  }
  return { arch, programs }
}

// ---- Signing ----

/** @returns {Promise<string>} the keychains' signing identities, as macOS lists them */
async function listIdentities() {
  return (await run('security', ['find-identity', '-v', '-p', 'codesigning'])).stdout
}

/**
 * The identity CSC_NAME names: exactly the Developer ID Application certificate with that SHA-1, or
 * none for -. electron-builder's own search takes a name that merely contains what it is given, so
 * for - it would take any certificate with a hyphen in its name.
 * @param {string} qualifier
 * @param {() => Promise<string>} [list]
 * @returns {Promise<Identity>}
 */
export async function identityFor(qualifier, list = listIdentities) {
  if (qualifier === '-') return { name: '-' }
  const hash = qualifier.toUpperCase()
  for (const line of (await list()).split('\n')) {
    const match =
      /^\s*\d+\) ([0-9A-F]{40}) "(Developer ID Application: (.+?)(?: \((\w+)\))?)"$/.exec(line)
    if (match?.[1] !== hash) continue
    for (const name of [match[3], match[4]]) if (name) privateNames.add(name)
    return { name: match[2], hash }
  }
  throw new Error('the keychains have no valid Developer ID Application identity with that SHA-1')
}

/**
 * Electron-builder's macOS signing helper, given the little of a packager it reads when the config
 * names no extra binaries or requirements.
 * @param {any} config the configuration electron-builder reads
 */
function signingHelper(config) {
  const mac = config.mac
  if (mac.binaries || mac.requirements)
    throw new Error('mac.binaries and mac.requirements are not handled here')
  const buildResourcesDir = path.resolve(ROOT, config.directories?.buildResources ?? 'build')
  const packager = {
    forceCodeSigning: mac.forceCodeSigning ?? config.forceCodeSigning ?? false,
    config: {
      electronVersion: config.electronVersion ?? rootRequire('electron/package.json').version,
    },
    info: { buildResourcesDir },
    resourceList: readdir(buildResourcesDir),
    platformSpecificBuildOptions: mac,
  }
  return new MacTargetHelper(packager)
}

/**
 * Signs the app inside out as electron-builder does: its sign options, given to the config's sign
 * hook.
 * @param {string} app
 * @param {any} config
 * @param {Identity} identity
 */
async function signApp(app, config, identity) {
  const options = await signingHelper(config).buildSignOptions(
    app,
    identity,
    'distribution',
    false,
    config.mac,
    null,
  )
  if (options.identity !== (identity.hash ?? '-')) throw new Error('not the identity asked for')
  if (typeof config.mac.sign !== 'string') throw new Error('mac.sign must name the sign hook')
  const hook = await import(pathToFileURL(path.resolve(ROOT, config.mac.sign)).href)
  await (hook.default ?? hook.sign)(options)
}

/**
 * Checks the signature of the app and of each program in it, those --deep takes for plain files
 * included: made ad hoc, or with the identity's certificate and the hardened runtime. Under that
 * runtime an app without its entitlements passes Gatekeeper and then does not run, so they are
 * those of build/entitlements.mac.plist in every app, and those or none, as a library has, elsewhere.
 * @param {string} app
 * @param {Set<string>} programs
 * @param {Identity} identity
 */
export async function checkSignatures(app, programs, { hash }) {
  const entitlements = plist.parse(await readFile(path.join(ROOT, ENTITLEMENTS), 'utf8'))
  await run('codesign', ['--verify', '--deep', '--strict', app])
  for (const part of ['', ...programs]) {
    const file = path.join(app, part)
    const shown = part || path.basename(app)
    const requirement = hash ? ['-R', `=certificate leaf = H"${hash}"`] : []
    await run('codesign', ['--verify', '--strict', ...requirement, file]).catch(() => {
      throw new Error(`${shown} is not signed with the identity asked for`)
    })
    const { stderr } = await run('codesign', ['--display', '--verbose=2', file])
    if (!hash && !/^Signature=adhoc$/m.test(stderr))
      throw new Error(`${shown} is not signed ad hoc`)
    if (hash && !/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(stderr))
      throw new Error(`${shown} is signed without the hardened runtime`)
    const { stdout } = await run('codesign', ['-d', '--entitlements', '-', '--xml', file])
    const isApp = part === '' || /(^|\.app\/)Contents\/MacOS\//.test(part)
    if (stdout ? !isDeepStrictEqual(plist.parse(stdout), entitlements) : isApp)
      throw new Error(`${shown} is not signed with the entitlements in ${ENTITLEMENTS}`)
  }
}

/**
 * Refuses credentials beside the keychain profile: electron-builder would notarize with an Apple ID
 * or an API key left in the environment before it looks at the profile.
 * @param {NodeJS.ProcessEnv} env
 */
export function checkCredentials(env) {
  if (!env.APPLE_KEYCHAIN_PROFILE?.trim()) {
    throw new Error('set APPLE_KEYCHAIN_PROFILE to the notarytool profile that notarizes the app')
  }
  const others = [...SECRETS, 'APPLE_KEYCHAIN'].filter((name) => env[name])
  if (others.length > 0) {
    throw new Error(`unset ${others.join(', ')}: only APPLE_KEYCHAIN_PROFILE notarizes here`)
  }
}

/** Checks that macOS opens the app without asking: notarized and stapled. */
export async function checkNotarized(/** @type {string} */ app) {
  await validateTicket(app)
  const { stderr } = await run('spctl', ['--assess', '--type', 'execute', '--verbose=2', app])
  if (!/source=Notarized Developer ID/.test(stderr))
    throw new Error(`Gatekeeper does not take the app as notarized: ${stderr.trim()}`)
}

// ---- The release's files ----

/**
 * Makes the dmg, the zip and their latest-mac.yml from the signed app, with the signed config's
 * targets and names; electron-builder signs and notarizes nothing of a prepackaged app. The dmg's
 * volume icon is the app's own icon file: electron-builder would compile it again from
 * build/icon.icon with Xcode 26's actool, into the same bytes, so the Mac that signs needs no
 * Xcode 26.
 * @param {string} app
 * @param {string} arch
 * @param {string} out
 * @param {string} version
 */
async function packageApp(app, arch, out, version) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CSC_|APPLE_)/.test(name)),
  )
  await runLong(
    process.execPath,
    [
      rootRequire.resolve('electron-builder/cli.js'),
      '--mac',
      `--${arch}`,
      '--prepackaged',
      app,
      '--config',
      SIGNED_CONFIG,
      '--publish',
      'never',
      `-c.directories.output=${out}`,
      // main keeps 0.0.0 in package.json, so the files take the version from the app's build.
      `-c.extraMetadata.version=${version}`,
      `-c.dmg.icon=${path.join(app, ICON)}`,
    ],
    { env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } },
  )
}

/**
 * What latest-mac.yml must say of a folder's installers, read from the files themselves. Both
 * architectures read the one file and pick theirs by name; the zips come first, and the first is
 * also the top-level one for old updaters, as electron-builder writes a build of both.
 * @param {string} folder
 * @param {string} version
 * @param {string[]} arches
 */
async function manifestFor(folder, version, arches) {
  const ordered = Object.keys(ARCHES).filter((arch) => arches.includes(arch))
  const names = [zipName, dmgName].flatMap((name) => ordered.map((arch) => name(version, arch)))
  /** @type {ManifestFile[]} */
  const files = []
  for (const url of names) {
    const file = path.join(folder, url)
    const sha512 = await hashOf(file, 'sha512', 'base64')
    files.push({ url, sha512, size: (await stat(file)).size })
  }
  return { version, files, path: files[0].url, sha512: files[0].sha512 }
}

/**
 * Checks that a folder's latest-mac.yml says exactly what its installers are, field by field.
 * @param {string} folder
 * @param {string} version
 * @param {string[]} arches
 */
export async function checkManifest(folder, version, arches) {
  const { releaseDate, ...said } = parse(await readFile(path.join(folder, MANIFEST), 'utf8')) ?? {}
  if (typeof releaseDate !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(releaseDate))
    throw new Error(`${MANIFEST} has no release date`)
  if (!isDeepStrictEqual(said, await manifestFor(folder, version, arches)))
    throw new Error(`${MANIFEST} does not say what the installers are`)
}

/**
 * Gathers the installers of each architecture, one folder each, into `release`, with SHA256SUMS
 * and, unless `updates` is false, one latest-mac.yml in place of theirs.
 * @param {Record<string, string>} folders by architecture
 * @param {string} release
 * @param {string} version
 * @param {boolean} [updates]
 */
export async function gatherRelease(folders, release, version, updates = true) {
  const arches = Object.keys(folders)
  let sums = ''
  for (const [arch, folder] of Object.entries(folders)) {
    await checkManifest(folder, version, [arch])
    for (const name of [dmgName(version, arch), zipName(version, arch)]) {
      await copyFile(path.join(folder, name), path.join(release, name))
      sums += `${await hashOf(path.join(release, name), 'sha256', 'hex')}  ${name}\n`
      // The updater downloads only the blocks that changed when the block map is there.
      const map = `${name}.blockmap`
      if (updates && (await readdir(folder)).includes(map))
        await copyFile(path.join(folder, map), path.join(release, map))
    }
  }
  if (updates) {
    const manifest = await manifestFor(release, version, arches)
    await writeFile(
      path.join(release, MANIFEST),
      stringify({ ...manifest, releaseDate: new Date().toISOString() }, { lineWidth: 0 }),
    )
    await checkManifest(release, version, arches)
  }
  await writeFile(path.join(release, 'SHA256SUMS'), sums)
  return sums
}

/** @param {string} folder */
async function checkNewFolder(folder) {
  const names = await readdir(folder).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (names.length > 0) throw new Error(`${folder} is not empty`)
}

// ---- The steps ----

/** @typedef {{ config: any, version: string, identity: Identity }} Signing */

/**
 * The config electron-builder signs with: the Developer ID one, or the ad hoc one of a rehearsal.
 * It reads the config's relative paths, such as the entitlements, from the current folder.
 * @param {boolean} signed
 */
export async function signingConfig(signed) {
  process.chdir(ROOT)
  return getConfig(ROOT, path.join(ROOT, signed ? SIGNED_CONFIG : BASE_CONFIG), null)
}

/**
 * Checks an app and every signature in it.
 * @param {string} app
 * @param {string} arch
 * @param {Signing} signing
 */
async function checkSigned(app, arch, { config, version, identity }) {
  const found = await checkApp(app, config, version)
  if (found.arch !== arch) throw new Error(`the app came out for ${found.arch}, not ${arch}`)
  await checkSignatures(app, found.programs, identity)
}

/**
 * Takes the app out of a build's dmg into `folder` and checks it is the one to release.
 * @param {string} dmg
 * @param {string} folder
 * @param {{ config: any, version: string }} build
 */
export async function takeApp(dmg, folder, { config, version }) {
  const app = path.join(folder, `${config.productName}.app`)
  await withDmg(dmg, path.join(folder, 'build'), (mount) =>
    run('ditto', [path.join(mount, path.basename(app)), app]),
  )
  const { arch } = await checkApp(app, config, version)
  // A dmg a browser downloaded passes its quarantine on to what is copied from it.
  await run('xattr', ['-cr', app])
  return { app, arch }
}

/**
 * Signs one app and checks it.
 * @param {string} app
 * @param {string} arch
 * @param {Signing} signing
 */
export async function signBuild(app, arch, signing) {
  const { config, version, identity } = signing
  console.log(`Signing ${version} for ${arch}${identity.hash ? '' : ' ad hoc'}`)
  await signApp(app, config, identity)
  await checkSigned(app, arch, signing)
}

/**
 * Makes the installers of a signed and notarized app and checks it again as it comes out of both.
 * @param {string} app
 * @param {string} arch
 * @param {string} work
 * @param {Signing} signing
 * @returns {Promise<string>} the folder with the installers
 */
export async function packageBuild(app, arch, work, signing) {
  const { version, identity } = signing
  const out = path.join(work, 'installers')
  await packageApp(app, arch, out, version)
  const name = path.basename(app)
  const checkPackaged = async (/** @type {string} */ packaged) => {
    await checkSigned(packaged, arch, signing)
    if (identity.hash) await checkNotarized(packaged)
  }
  await withDmg(path.join(out, dmgName(version, arch)), path.join(work, 'dmg'), (mount) =>
    checkPackaged(path.join(mount, name)),
  )
  const unzipped = path.join(work, 'zip')
  await run('ditto', ['-x', '-k', path.join(out, zipName(version, arch)), unzipped])
  await checkPackaged(path.join(unzipped, name))
  return out
}

const USAGE = `usage: node tools/yuyu/mac-sign.mjs <mac-arm64 run id> <mac-x64 run id> <new folder>
   or: node tools/yuyu/mac-sign.mjs --private <run id>... <new folder>   (updates off, not for everybody)
   or: CSC_NAME=- node tools/yuyu/mac-sign.mjs [--private] <run id or dmg>...   (keeps no files)`

const isRun = (/** @type {string} */ build) => /^\d+$/.test(build)

/** What to do, refused before anything is downloaded or signed when it cannot end well. */
async function readRequest() {
  const { values, positionals: builds } = parseArgs({
    allowPositionals: true,
    options: { private: { type: 'boolean', default: false } },
  })
  const qualifier = process.env.CSC_NAME?.trim() ?? ''
  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const request = { builds, qualifier, version, updates: !values.private }
  if (qualifier === '-') {
    if (builds.length === 0 || !builds.every((build) => isRun(build) || build.endsWith('.dmg')))
      throw new Error(USAGE)
    return { ...request, out: null }
  }
  const out = path.resolve(builds.pop() ?? '')
  if (!builds.every(isRun) || builds.length > 2 || builds.length < (values.private ? 1 : 2)) {
    throw new Error(`${USAGE}\nA release signs only what the Package workflow's runs built.`)
  }
  if (!/^[0-9A-F]{40}$/i.test(qualifier)) {
    throw new Error(
      'set CSC_NAME to the SHA-1 of the Developer ID Application identity that `security find-identity -v -p codesigning` lists, or to - to rehearse',
    )
  }
  if (request.updates && version === '0.0.0') {
    throw new Error('package.json still says 0.0.0: set the version in the commit that is built')
  }
  checkCredentials(process.env)
  await checkNewFolder(out)
  // A profile that does not sign in would otherwise show only once the app is signed.
  const profile = `${process.env.APPLE_KEYCHAIN_PROFILE}`
  await run('xcrun', ['notarytool', 'history', '--keychain-profile', profile])
  return { ...request, out }
}

async function main() {
  const { builds, qualifier, version, updates, out } = await readRequest()
  const identity = await identityFor(qualifier)
  if (builds.some(isRun) && (await git('status', '--porcelain', '--untracked-files=no'))) {
    throw new Error('this checkout has changes: sign from the commit as it was built')
  }
  const commit = await git('rev-parse', 'HEAD')
  const sources = builds.map((build) => (isRun(build) ? build : path.resolve(build)))
  const config = await signingConfig(out !== null)

  const work = temporaryFolder(path.join(os.tmpdir(), 'yuyu-mac-sign-'))
  // Every build is taken and checked before the first is signed.
  /** @type {Record<string, { app: string, folder: string }>} */
  const apps = {}
  for (const [index, source] of sources.entries()) {
    const folder = path.join(work, `${index}`)
    await mkdir(folder)
    const dmg = isRun(source)
      ? await downloadBuild(source, { commit, version, folder: path.join(folder, 'download') })
      : source
    const { app, arch } = await takeApp(dmg, folder, { config, version })
    if (apps[arch]) throw new Error(`both builds are for ${arch}`)
    const updateMode = updates ? 'install' : 'off'
    const differences = await buildDifferences(app, { version, commit, updateMode })
    if (differences.length > 0) {
      const text = `the ${arch} build is not one to release: ${differences.join('; ')}`
      if (out) throw new Error(text)
      console.log(`Only a rehearsal goes on: ${text}`)
    }
    apps[arch] = { app, folder }
  }
  /** @type {Record<string, string>} */
  const folders = {}
  for (const [arch, { app, folder }] of Object.entries(apps)) {
    const signing = { config, version, identity }
    await signBuild(app, arch, signing)
    if (identity.hash) {
      await signingHelper(config).notarizeIfProvided(app)
      await checkNotarized(app)
    }
    folders[arch] = await packageBuild(app, arch, folder, signing)
  }

  // Beside the new folder, so that it appears whole, by a rename, or not at all.
  const release = temporaryFolder(out ? `${out}.partial-` : path.join(work, 'release-'))
  const sums = await gatherRelease(folders, release, version, updates)
  if (out) {
    await rename(release, out)
    console.log(`\n${out}:\n${sums}`)
  } else {
    console.log(`\nThe rehearsal passed, and its files are removed:\n${sums}`)
  }
}

/**
 * Runs a script that holds the certificate: what it prints leaves out names, and what it mounted
 * or left is undone however it ends.
 * @param {() => Promise<void>} script
 */
export function runSigning(script) {
  redactStream(process.stdout)
  redactStream(process.stderr)
  const finish = (/** @type {number} */ code) => {
    stop.abort()
    while (undos.length > 0) undoLast()
    process.exit(code)
  }
  const fail = (/** @type {unknown} */ error) => {
    console.error(error instanceof Error ? error.message : error)
    finish(1)
  }
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, () => finish(128 + os.constants.signals[signal]))
  }
  process.on('uncaughtException', fail)
  script().then(() => finish(0), fail)
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) runSigning(main)
