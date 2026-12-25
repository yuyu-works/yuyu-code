// @ts-check
// Goes through a whole release on any Mac, with nothing real in it:
//
//   node tools/yuyu/release-rehearsal.mjs
//
// It makes a checkout of its own with throwaway update keys, builds that do nothing in place of a
// workflow run's, and stand-ins for GitHub and Apple, then runs tools/yuyu/release.mjs there: once
// until the upload breaks, again to the end, the publishing and the promoting. Then it goes through
// the jobs of the Sign release workflow, with the keys in a checkout that has no node_modules, and compares what
// both made. Apps and programs are signed ad hoc, so nothing it makes can be released, and all of it is removed. It reaches no network, no
// keychain and no key of ours.

import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { chmod, cp, mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parse, stringify } from 'yaml'
import { INSTALL_NODE, withKey } from './node-key.mjs'
import { RELEASE_WORKFLOW, REPO, requiredParts } from './mac-sign.mjs'
import {
  artifactName,
  buildParts,
  checkNames,
  FEEDS,
  hashOf,
  HIGHLIGHTS,
  highlightsFolder,
  joinParts,
  RECORD,
  releaseFiles,
  SUMS,
  sumsOf,
  versionsOf,
} from './release-files.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CONFIG = { appId: 'com.anzhiyu.yuyucode', productName: 'Yuyu Code' }
export const RUN = '4242'

const builderRequire = createRequire(
  createRequire(import.meta.url).resolve('electron-builder/package.json'),
)
/** @type {{ createPackage: (from: string, to: string) => Promise<void> }} */
const asar = createRequire(builderRequire.resolve('app-builder-lib/package.json'))('@electron/asar')
/** @type {{ buildBlockMap: (file: string, format: 'gzip', to: string) => Promise<unknown> }} */
const { buildBlockMap } = builderRequire('app-builder-lib/out/targets/blockmap/blockmap')

/** The block map electron-builder leaves beside an installer. @param {string} installer */
export const makeBlockMap = (installer) => buildBlockMap(installer, 'gzip', `${installer}.blockmap`)

/** @param {string} file @param {string | Buffer} content @param {number} [mode] */
async function write(file, content, mode = 0o644) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, { mode })
}

/** @param {string} command @param {string[]} args */
const quiet = (command, ...args) => execFileSync(command, args, { stdio: 'pipe' })

/**
 * Three pairs of throwaway keys, as the app holds their public halves, the one that signs, and the
 * one that signs for the nodes' install script.
 */
export function throwawayKeys() {
  const make = () => generateKeyPairSync('ed25519')
  const raw = (/** @type {ReturnType<typeof make>} */ pair) =>
    Buffer.from(`${pair.publicKey.export({ format: 'jwk' }).x}`, 'base64url').toString('base64')
  const release = make()
  const pem = `${release.privateKey.export({ type: 'pkcs8', format: 'pem' })}`
  const keys = {
    release: { current: raw(release), next: raw(make()) },
    sources: { current: raw(make()), next: raw(make()) },
    harnesses: { current: raw(make()), next: raw(make()) },
  }
  const node = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const nodePem = `${node.privateKey.export({ type: 'pkcs8', format: 'pem' })}`
  const marketKey = raw(make())
  return { pem, nodePem, keys, marketKey }
}

/**
 * A checkout that says it is the commit a release was built from, with these keys in the app.
 * @param {string} folder
 * @param {object} keys
 * @param {string} nodePem
 * @param {string} marketKey
 * @param {string} version
 */
async function makeCheckout(folder, keys, nodePem, marketKey, version) {
  const checkout = path.join(folder, 'checkout')
  await mkdir(checkout)
  for (const name of [
    'build',
    'node_modules',
    'electron-builder.yml',
    'electron-builder.mac-signed.yml',
  ])
    await symlink(path.join(ROOT, name), path.join(checkout, name))
  for (const name of [
    'package.json',
    'tools',
    'native/bridge/version.json',
    'apps/browser-extension/package.json',
    'src/agent-host/plugins/market-key.ts',
    'src/agent-host/plugins/fixtures/plugin-review-v1.json',
  ])
    await cp(path.join(ROOT, name), path.join(checkout, name), { recursive: true })
  await write(path.join(checkout, 'src/main/update-keys.json'), JSON.stringify(keys))
  await write(
    path.join(checkout, 'src/agent-host/plugins/market-key.json'),
    JSON.stringify({ publicKey: marketKey }),
  )
  await write(
    path.join(checkout, path.relative(ROOT, INSTALL_NODE)),
    withKey(readFileSync(INSTALL_NODE, 'utf8'), nodePem),
  )
  for (const name of HIGHLIGHTS) {
    const picture = Buffer.from(`\x89PNG\r\n\x1a\n${name}`, 'latin1')
    await write(path.join(highlightsFolder(version, checkout), name), picture)
  }
  const git = (/** @type {string[]} */ ...args) =>
    `${quiet('git', '-C', checkout, '-c', 'user.name=Rehearsal', '-c', 'user.email=rehearsal@example.com', '-c', 'commit.gpgsign=false', ...args)}`.trim()
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'Rehearse a release')
  return { checkout, commit: git('rev-parse', 'HEAD') }
}

/** Programs that end at once, for each architecture. @param {string} folder */
async function makePrograms(folder) {
  const source = path.join(folder, 'nothing.c')
  await write(source, 'int main(void) { return 0; }\n')
  for (const [arch, name] of [
    ['arm64', 'arm64'],
    ['x86_64', 'x64'],
  ]) {
    quiet('clang', '-arch', arch, '-o', path.join(folder, name), source)
    quiet('clang', '-arch', arch, '-bundle', '-o', path.join(folder, `${name}-bundle`), source)
  }
  return folder
}

/** @param {Record<string, string>} values */
const plist = (values) =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(values)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
    .join('')}</dict></plist>`

/**
 * The dmg of an app with every part a package ships, each a program that does nothing.
 * @param {string} dmg
 * @param {string} arch
 * @param {{ version: string, commit: string, publicKey: string, programs: string, folder: string }} build
 */
async function makeDmg(dmg, arch, { version, commit, publicKey, programs, folder }) {
  const source = path.join(folder, `app-${arch}`)
  const app = path.join(source, `${CONFIG.productName}.app`)
  const parts = requiredParts(arch)
  for (const part of [`Contents/MacOS/${CONFIG.productName}`, ...parts.programs]) {
    const kind = part.endsWith('/YuyuDockTile') ? `${arch}-bundle` : arch
    await cp(path.join(programs, kind), path.join(app, part))
  }
  for (const part of parts.files) {
    if (part.endsWith('.node')) await cp(path.join(programs, arch), path.join(app, part))
    else if (!part.endsWith('/app.asar')) await write(path.join(app, part), 'data')
  }
  const code = path.join(folder, `asar-${arch}`)
  const info = { version, commit, updateMode: 'install' }
  await write(path.join(code, 'package.json'), '{}')
  await write(path.join(code, 'out/main/build-info.json'), JSON.stringify(info))
  await write(path.join(code, 'out/main/index.js'), `const keys = ['${publicKey}']`)
  await asar.createPackage(code, path.join(app, 'Contents/Resources/app.asar'))
  await write(
    path.join(app, 'Contents/PlugIns/YuyuDockTile.docktileplugin/Contents/Info.plist'),
    plist({
      CFBundleExecutable: 'YuyuDockTile',
      CFBundleIdentifier: `${CONFIG.appId}.dock-tile-plugin`,
      CFBundlePackageType: 'BNDL',
    }),
  )
  await write(
    path.join(app, 'Contents/Info.plist'),
    plist({
      CFBundleExecutable: CONFIG.productName,
      CFBundleIconFile: 'icon.icns',
      CFBundleIdentifier: CONFIG.appId,
      CFBundlePackageType: 'APPL',
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
    }),
  )
  quiet('hdiutil', 'create', '-quiet', '-srcfolder', source, dmg)
}

/** @param {string} archive @param {string} name @param {string} folder */
async function makeDaemon(
  archive,
  name,
  folder,
  /** @type {string} */ version,
  /** @type {string | null} */ node,
) {
  const root = path.join(folder, 'daemons', name)
  await write(path.join(root, 'bin/yuyu'), `#!/bin/sh\necho ${version}\n`, 0o755)
  if (node) await cp(node, path.join(root, 'node/bin/node'), { recursive: true })
  quiet('tar', '-czf', archive, '-C', path.dirname(root), name)
}

/**
 * The folder of every part as a run's jobs leave it, and the run's record of them. Without
 * `programs`, the Mac's builds are no programs either, for what only looks at files.
 * @param {string} folder a new one
 * @param {{ version: string, commit: string, publicKey?: string, programs?: string }} build
 */
export async function makeBuild(folder, { version, commit, publicKey = '', programs }) {
  const parts = path.join(folder, 'parts')
  for (const [part, names] of Object.entries(buildParts(versionsOf(version)))) {
    const out = path.join(parts, artifactName(part))
    await mkdir(out, { recursive: true })
    for (const name of names) {
      const file = path.join(out, name)
      const arch = name.includes('arm64') ? 'arm64' : 'x64'
      if (programs && name.endsWith('.dmg'))
        await makeDmg(file, arch, { version, commit, publicKey, programs, folder })
      else if (programs && name.startsWith('yuyu-daemon-')) {
        const node = name.includes('darwin') ? path.join(programs, 'arm64') : null
        await makeDaemon(file, name.replace('.tar.gz', ''), folder, version, node)
      } else if (programs && name.includes('-darwin-') && part === 'protocol-bridge')
        await cp(path.join(programs, arch), file)
      else if (name.endsWith('.blockmap')) await makeBlockMap(file.replace(/\.blockmap$/, ''))
      else if (!name.endsWith('.yml')) await write(file, `${name} of ${version}`)
    }
    for (const name of names.filter((one) => one.endsWith('.yml'))) {
      const url = names[0]
      if (!FEEDS(version)[name].includes(url)) throw new Error(`${name} does not list ${url}`)
      const sha512 = await hashOf(path.join(out, url), 'sha512', 'base64')
      const files = [{ url, sha512, size: (await stat(path.join(out, url))).size }]
      const releaseDate = '2026-12-17T00:00:00.000Z'
      await write(
        path.join(out, name),
        stringify({ version, files, path: url, sha512, releaseDate }),
      )
    }
    await write(path.join(out, SUMS), await sumsOf(out, names))
  }
  return { parts, record: await joinParts(version, commit, parts) }
}

/**
 * GitHub with one finished run and its artifacts, and Apple, which accepts what it is sent. Their
 * state is open, so a test can change what they say.
 * @param {{ commit: string, version: string, zips: Record<string, string> }} run
 */
export function makeStandIns({ commit, version, zips }) {
  const repository = { full_name: REPO }
  const names = Object.keys(zips)
  const sha256 = (/** @type {string} */ file) =>
    `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`
  const state = {
    run: {
      repository,
      head_repository: repository,
      path: RELEASE_WORKFLOW,
      event: 'workflow_dispatch',
      head_branch: 'main',
      conclusion: 'success',
      head_sha: commit,
      run_attempt: 1,
      display_title: `Release ${version}`,
    },
    artifacts: names.map((name, id) => ({ id, name, expired: false, digest: sha256(zips[name]) })),
    /** How main stands to the commit. */
    compare: 'ahead',
    /** @type {{ ref: string, object: { sha: string } }[]} */
    tags: [],
    /** @type {any[]} */
    releases: [],
    /** @type {Record<number, any[]>} */
    assets: {},
    /** How many files an upload takes before it breaks. */
    uploads: Infinity,
    /** @type {string[]} */
    submissions: [],
  }
  const base = `repos/${REPO}/`
  const outside = {
    async api(/** @type {string} */ route, /** @type {string | undefined} */ file) {
      const asked = route.replace(base, '').replace('?per_page=100', '')
      const artifact = /^actions\/artifacts\/(\d+)\/zip$/.exec(asked)
      if (artifact && file) return cp(zips[names[Number(artifact[1])]], file)
      const assets = /^releases\/(\d+)\/assets$/.exec(asked)
      if (assets) return state.assets[Number(assets[1])]
      const tag = /^git\/ref\/tags\/(.+)$/.exec(asked)
      if (tag) return state.tags.find((one) => one.ref === `refs/tags/${tag[1]}`)
      if (asked.startsWith('git/matching-refs/tags/')) return state.tags
      if (asked === `actions/runs/${RUN}`) return state.run
      if (asked === `actions/runs/${RUN}/artifacts`) return { artifacts: state.artifacts }
      if (asked === `compare/${commit}...main`) return { status: state.compare }
      if (asked === 'releases') return state.releases
      if (asked === 'releases/latest') {
        const latest = state.releases.find((release) => release.latest)
        if (!latest) throw new Error('gh: Not Found (HTTP 404)')
        return latest
      }
      throw new Error(`the rehearsal's GitHub does not know ${route}`)
    },
    async send(/** @type {string} */ method, /** @type {string} */ route, /** @type {any} */ body) {
      const id = Number(route.split('/').at(-1))
      if (method === 'POST') {
        const release = { id: state.releases.length + 1, ...body }
        state.releases.push(release)
        state.assets[release.id] = []
        return release
      }
      if (method === 'DELETE') {
        for (const key of Object.keys(state.assets).map(Number))
          state.assets[key] = state.assets[key].filter((asset) => asset.id !== id)
        return null
      }
      const release = state.releases.find((one) => one.id === id)
      Object.assign(release, body)
      // As on GitHub, where a prerelease is never the latest release.
      if (body.make_latest === 'true' && !release.prerelease) {
        for (const one of state.releases) one.latest = one === release
      }
      if (body.draft === false) {
        const ref = `refs/tags/${release.tag_name}`
        const object = { sha: release.target_commitish }
        if (!state.tags.some((tag) => tag.ref === ref)) state.tags.push({ ref, object })
      }
      return release
    },
    async upload(/** @type {string} */ tag, /** @type {string[]} */ files) {
      const { id } = state.releases.find((release) => release.tag_name === tag)
      for (const file of files) {
        if (state.uploads-- <= 0) throw new Error('the upload broke off')
        const name = path.basename(file)
        const { size } = await stat(file)
        const asset = { id: Math.random(), name, size, state: 'uploaded', digest: sha256(file) }
        state.assets[id] = [...state.assets[id].filter((one) => one.name !== name), asset]
      }
    },
    async submit(/** @type {string} */ zip) {
      state.submissions.push(path.basename(zip))
      return `submission-${state.submissions.length}`
    },
    async notarized() {
      return { status: 'Accepted', log: '' }
    },
  }
  return { state, outside }
}

/** Everything a release is made from, in `folder`. @param {string} folder @param {string} version */
async function prepare(folder, version) {
  const { pem, nodePem, keys, marketKey } = throwawayKeys()
  const { checkout, commit } = await makeCheckout(folder, keys, nodePem, marketKey, version)
  const programs = await makePrograms(path.join(folder, 'programs'))
  const publicKey = keys.release.current
  const { parts, record } = await makeBuild(folder, { version, commit, publicKey, programs })
  await write(path.join(parts, artifactName('build'), RECORD), JSON.stringify(record))
  /** @type {Record<string, string>} */
  const zips = {}
  for (const name of [...Object.keys(buildParts(versionsOf(version))), 'build'].map(artifactName)) {
    zips[name] = path.join(folder, `${name}.zip`)
    quiet('ditto', '-c', '-k', path.join(parts, name), zips[name])
  }
  return { checkout, commit, parts, pem, nodePem, ...makeStandIns({ commit, version, zips }) }
}

/**
 * Checks what a signed release has for GitHub and for the download service.
 * @param {string} folder
 * @param {string} version
 * @param {string[]} pictures
 */
async function checkFiles(folder, version, pictures) {
  const wanted = [...releaseFiles(versionsOf(version)), ...pictures, SUMS]
  await checkNames(path.join(folder, 'release'), wanted)
  await checkNames(path.join(folder, 'site/download', `v${version}`), wanted)
}

/**
 * The Sign release workflow's jobs, each given only what it has there.
 * @param {string} folder
 * @param {Awaited<ReturnType<typeof prepare>> & { version: string, notes: string, byHand: string }} release
 */
async function rehearseJobs(
  folder,
  { checkout, commit, parts, pem, nodePem, outside, ...release },
) {
  const { version, notes, byHand } = release
  const load = (/** @type {string} */ name) =>
    import(pathToFileURL(path.join(checkout, 'tools/yuyu', name)).href)
  /** @type {typeof import('./release.mjs')} */
  const { signForApple, checkSigned } = await load('release.mjs')
  const apple = path.join(folder, 'job-apple')
  await signForApple({ run: RUN, folder: apple, identity: { name: '-' } }, outside)

  const checked = path.join(folder, 'job-check')
  const hand = async (
    /** @type {string} */ from,
    /** @type {string} */ to,
    /** @type {string[]} */ ...names
  ) => {
    for (const name of names)
      await cp(path.join(from, name), path.join(to, name), { recursive: true })
  }
  await hand(apple, checked, 'apple', 'apple.json')
  await checkSigned({ run: RUN, folder: checked }, outside)

  const signed = path.join(folder, 'job-keys')
  await hand(apple, signed, 'apple', 'apple.json')
  await hand(checked, signed, 'feeds.json')
  await cp(parts, path.join(signed, 'build'), { recursive: true })
  await rename(path.join(signed, 'build', artifactName('build')), path.join(signed, 'record'))
  await write(path.join(signed, 'source.json'), JSON.stringify({ run: RUN, commit, version }))
  await write(path.join(signed, 'notes.md'), notes)
  const bare = path.join(folder, 'bare')
  quiet('git', 'clone', '-q', checkout, bare)
  await rm(path.join(bare, 'node_modules'))
  const sign = () =>
    quiet(
      'env',
      '-i',
      `PATH=${process.env.PATH}`,
      `TMPDIR=${process.env.TMPDIR}`,
      `UPDATE_KEY=${pem}`,
      `NODE_KEY=${nodePem}`,
      process.execPath,
      path.join(bare, 'tools/yuyu/release-sign.mjs'),
      signed,
    )
  const changed = path.join(signed, 'build', artifactName('relay'), SUMS)
  const sums = readFileSync(changed)
  await write(changed, 'changed')
  try {
    sign()
    throw new Error('a changed file was signed')
  } catch (error) {
    if (!`${/** @type {any} */ (error).stderr}`.includes('are not the ones its')) throw error
  }
  await write(changed, sums)
  sign()

  /** @type {typeof import('./release-draft.mjs')} */
  const { checkRelease, draftRelease } = await load('release-draft.mjs')
  const files = await checkRelease(signed, version)
  await draftRelease({ version, commit }, files, notes, outside)
  // What Apple has no part in is the same to the byte, and the update files say the same.
  for (const file of files) {
    const name = path.basename(file)
    const other = path.join(byHand, 'release', name)
    if (/mac|darwin-(arm64|x64)(\.tar\.gz)?$|\.dmg$|\.sig$|sums|SUMS|manifest/i.test(name)) continue
    const same = name.endsWith('.yml')
      ? isDeepStrictEqual(parse(readFileSync(file, 'utf8')), parse(readFileSync(other, 'utf8')))
      : readFileSync(file).equals(readFileSync(other))
    if (!same) throw new Error(`the workflow's ${name} is not the one made by hand`)
  }
  const { releaseDate, releaseNotes, ...mac } = parse(
    readFileSync(path.join(signed, 'release/latest-mac.yml'), 'utf8'),
  )
  if (releaseNotes !== notes || !releaseDate || mac.files.length !== 4) {
    throw new Error("the workflow's latest-mac.yml does not read back")
  }
  await checkFiles(signed, version, HIGHLIGHTS)
  // The same release without pictures.
  await rm(path.dirname(highlightsFolder(version, bare)), { recursive: true })
  await rm(path.join(signed, 'release'), { recursive: true })
  sign()
  await checkFiles(signed, version, [])
  await checkRelease(signed, version)
}

async function rehearse() {
  if (process.platform !== 'darwin') throw new Error('a rehearsal signs apps, which needs a Mac')
  const version = '0.1.0'
  const folder = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'yuyu-release-rehearsal-')))
  const here = process.cwd()
  // The checkout has its own copy of the code that tidies up, which no one calls at the end.
  process.env.TMPDIR = path.join(folder, 'tmp')
  try {
    await mkdir(process.env.TMPDIR)
    console.log('Making a checkout, throwaway keys and builds that do nothing')
    const prepared = await prepare(folder, version)
    const { checkout, pem, nodePem, state, outside } = prepared
    const script = pathToFileURL(path.join(checkout, 'tools/yuyu/release.mjs')).href
    /** @type {typeof import('./release.mjs')} */
    const { makeRelease, publishRelease, promoteRelease } = await import(script)
    const request = {
      run: RUN,
      folder: path.join(folder, 'release-0.1.0'),
      pem,
      nodePem,
      notes: `${'# Rehearsal'}\n\nNothing of this is released.\n`,
      identity: { name: '-' },
    }
    console.log('\n== With a picture that is not committed ==')
    const stray = path.join(highlightsFolder('0.1.1', checkout), HIGHLIGHTS[0])
    await write(stray, 'stray')
    const unclean = await makeRelease(request, outside).then(
      () => null,
      (error) => error,
    )
    if (!unclean?.message.includes('this checkout has changes')) {
      throw unclean ?? new Error('a release was made with a picture that is not committed')
    }
    console.log(`Stopped: ${unclean.message}`)
    await rm(path.dirname(stray), { recursive: true })
    console.log('\n== The first run, whose upload breaks off ==')
    state.uploads = 5
    const broken = await makeRelease(request, outside).then(
      () => null,
      (error) => error,
    )
    if (broken?.message !== 'the upload broke off') throw broken ?? new Error('nothing broke off')
    console.log(`Stopped: ${broken.message}`)
    console.log('\n== The same command again ==')
    state.uploads = Infinity
    await makeRelease(request, outside)
    if (state.submissions.length !== 3) {
      throw new Error(`Apple was sent ${state.submissions.length} zips over the two runs, not 3`)
    }
    if (state.tags.length > 0) throw new Error('a draft was published')
    await checkFiles(request.folder, version, HIGHLIGHTS)
    // As install-node.sh checks it.
    const latest = path.join(request.folder, 'site/relay/latest/download', SUMS)
    const nodeKey = path.join(folder, 'node-key.pem')
    await write(nodeKey, `${createPublicKey(nodePem).export({ type: 'spki', format: 'pem' })}`)
    quiet('openssl', 'dgst', '-sha256', '-verify', nodeKey, '-signature', `${latest}.sig`, latest)
    console.log('\n== Publishing, with the tag on another commit ==')
    state.tags = [{ ref: `refs/tags/v${version}`, object: { sha: 'f'.repeat(40) } }]
    const refused = await publishRelease(request.folder, outside).then(
      () => null,
      (error) => error,
    )
    if (!refused?.message.includes('nothing was published')) {
      throw refused ?? new Error('a release was published under a tag of another commit')
    }
    if (!state.releases[0].draft) throw new Error('the draft was published before the tag check')
    console.log(`Stopped: ${refused.message}`)
    state.tags = []
    console.log('\n== Publishing ==')
    await publishRelease(request.folder, outside)
    const [published] = state.releases
    if (published.draft || !published.prerelease || published.latest) {
      throw new Error('the release was not published as a prerelease')
    }
    console.log('\n== Promoting, when reading the latest release fails ==')
    let patched = false
    const failing = {
      ...outside,
      async api(/** @type {string} */ route, /** @type {string | undefined} */ file) {
        if (route === `repos/${REPO}/releases/latest`) {
          throw new Error('gh: Bad Gateway (HTTP 502)')
        }
        return outside.api(route, file)
      },
      async send(
        /** @type {string} */ method,
        /** @type {string} */ route,
        /** @type {any} */ body,
      ) {
        patched = true
        return outside.send(method, route, body)
      },
    }
    const failedLatest = await promoteRelease(request.folder, failing).then(
      () => null,
      (error) => error,
    )
    if (!failedLatest?.message.includes('HTTP 502') || patched) {
      throw failedLatest ?? new Error('promoteRelease treated a non-404 error as no latest release')
    }
    console.log(`Stopped: ${failedLatest.message}`)
    console.log('\n== Promoting, twice ==')
    for (let time = 0; time < 2; time++) await promoteRelease(request.folder, outside)
    if (published.prerelease || !published.latest) throw new Error('the release is not the latest')
    console.log('\n== Publishing again on a full release ==')
    /** @type {string[]} */
    const logs = []
    /** @type {string[]} */
    const warns = []
    const realLog = console.log
    const realWarn = console.warn
    console.log = (...args) => logs.push(args.join(' '))
    console.warn = (...args) => warns.push(args.join(' '))
    try {
      await publishRelease(request.folder, outside)
    } finally {
      console.log = realLog
      console.warn = realWarn
    }
    if (
      logs.some((line) => line.includes('as a prerelease')) ||
      !warns.some((line) => line.includes('full release, not a prerelease'))
    ) {
      throw new Error(
        `publishRelease misreported an already-published full release: ${JSON.stringify({ logs, warns })}`,
      )
    }
    console.log("\n== The Sign release workflow's jobs ==")
    Object.assign(state, { tags: [], releases: [], assets: {} })
    await rehearseJobs(folder, {
      ...prepared,
      version,
      notes: request.notes,
      byHand: request.folder,
    })
    if (state.tags.length > 0 || !state.releases[0].draft) throw new Error('a draft was published')
    console.log('\nThe rehearsal passed, and its files are removed.')
  } finally {
    process.chdir(here)
    await chmod(folder, 0o755)
    await rm(folder, { recursive: true, force: true })
  }
}

// Before Node.js 22.18 and 24.2, the entry point is identified by its real path.
const isMain =
  import.meta.main ?? realpathSync(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)

if (isMain) {
  const { runSigning } = await import('./mac-sign.mjs')
  runSigning(rehearse)
}
