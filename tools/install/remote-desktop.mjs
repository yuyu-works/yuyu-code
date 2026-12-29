// @ts-check
// Fetches the program that captures the screen and sends input for Remote Desktop into
// resources/remote-desktop/. The download is pinned to its release and checked against its SHA-256,
// and is not run. The release run calls it before the build; in a checkout,
// `pnpm fetch:remote-desktop`. A platform without a program has no Remote Desktop to offer, only
// other computers' screens to show.
//
// Usage: node tools/install/remote-desktop.mjs [--platform darwin|win32|linux] [--arch arm64|x64] [--allow-unconfigured]

import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { download } from './download.mjs'

const VERSION = '1.1.5'
const RELEASE = `https://github.com/yuyu-works/native-plugins/releases/download/remote-desktop-v${encodeURIComponent(VERSION)}`

// One universal program for both Mac architectures.
const MAC = {
  asset: 'yuyu-remote-desktop-darwin-universal',
  sha256: '7d04f087b0b701bee9793e6287893a01dccf45caffc6196b3e77a3b188237be7',
}
/** @type {Record<string, { asset: string, sha256: string }>} */
const PROGRAMS = {
  'darwin-arm64': MAC,
  'darwin-x64': MAC,
  'win32-x64': {
    asset: 'yuyu-remote-desktop-win32-x64.exe',
    sha256: 'ad6e65d68770077945e7c74ac1e1b552c8b05ddc21b7796d55ef463656581e01',
  },
}

// The licenses of the packages the program is built from. The app's third-party notices carry them.
const NOTICES = {
  url: `${RELEASE}/THIRD_PARTY_NOTICES.md`,
  file: 'THIRD_PARTY_NOTICES.txt',
  sha256: '7a1281228c6605ff47c419265609004a9c20d55529c4b6baeb1933cf5193a94c',
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    arch: { type: 'string' },
    'out-dir': { type: 'string' },
    'allow-unconfigured': { type: 'boolean', default: false },
  },
})
const out = values['out-dir'] ?? join(root, 'resources', 'remote-desktop')
const platform = values.platform ?? process.platform
const key = `${platform}-${values.arch ?? process.arch}`
const program = PROGRAMS[key]
const target = join(out, `yuyu-remote-desktop${platform === 'win32' ? '.exe' : ''}`)
const stamp = `${VERSION} ${key}\n`
const stampFile = join(out, 'version')

const there = await stat(target).then(
  () => true,
  () => false,
)
if (!program) {
  // Whatever another target left there must not ship with this one.
  await rm(out, { recursive: true, force: true })
  console.log(`Remote Desktop has no program for ${key}`)
} else if (!VERSION || !program.sha256 || !NOTICES.sha256) {
  if (values['allow-unconfigured']) {
    await rm(out, { recursive: true, force: true })
    console.log(
      `Skipping Remote Desktop's program for ${key}: VERSION/sha256 is not configured yet in tools/install/remote-desktop.mjs.`,
    )
  } else {
    throw new Error(
      `Remote Desktop release is not configured for ${key}: publish yuyu-works/native-plugins remote-desktop release and fill VERSION/sha256 in tools/install/remote-desktop.mjs.`,
    )
  }
} else if (there && (await readFile(stampFile, 'utf8').catch(() => '')) === stamp) {
  console.log(`Remote Desktop's program ${VERSION} for ${key} is already in ${out}`)
} else {
  const { asset, sha256 } = program
  const [bytes, notices] = await Promise.all([
    download(`${RELEASE}/${asset}`, { sha256 }),
    download(NOTICES.url, { sha256: NOTICES.sha256 }),
  ])
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  await writeFile(target, bytes)
  await writeFile(join(out, NOTICES.file), notices)
  await chmod(target, 0o755)
  await writeFile(stampFile, stamp)
  console.log(`Fetched Remote Desktop's program ${VERSION} for ${key} into ${out}`)
}
