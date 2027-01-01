// @ts-check
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { appCode } from '../yuyu/app-code.mjs'
import namePrograms from './win-program-info.mjs'

const ROOTS = ['web', 'viewers']
const INDEX = 'desktop-assets.json'

/** @param {string} root */
async function* files(root) {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    yield { name: path.relative(root, file).split(path.sep).join('/'), bytes: await readFile(file) }
  }
}

/** @param {string} out */
export async function stageAssets(out) {
  // Only electron-builder gets this tree. The daemon and standalone builds keep the originals.
  const stage = path.join(out, 'desktop-assets')
  await rm(stage, { recursive: true, force: true })
  const seen = new Map()
  for (const root of ['renderer', ...ROOTS]) {
    const index = new Map()
    for await (const { name, bytes } of files(path.join(out, root))) {
      const hash = createHash('sha256').update(bytes).digest('hex')
      const target = root + '/' + name
      if (root === 'renderer') {
        seen.set(hash, target)
        continue
      }
      if (name === INDEX) throw new Error(`Reserved asset name: ${target}`)
      // The publisher also reads parts.json directly.
      const shared = name !== 'parts.json' && seen.get(hash)
      if (shared) {
        index.set(name, shared)
      } else {
        const file = path.join(stage, target)
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, bytes)
        seen.set(hash, target)
        index.set(name, target)
      }
    }
    if (root !== 'renderer') {
      await mkdir(path.join(stage, root), { recursive: true })
      await writeFile(path.join(stage, root, INDEX), JSON.stringify(Object.fromEntries(index)))
    }
  }
}

/**
 * Read back every logical file, including those electron-builder might have filtered out.
 * @param {string} out
 * @param {(file: string) => Buffer} extract
 */
export async function verifyAssets(out, extract) {
  /** @type {{ parseBuiltAssetIndex: (text: string) => Map<string, string> }} */
  const { parseBuiltAssetIndex } = await appCode('src/shared/built-assets.ts')
  for (const root of ROOTS) {
    const index = parseBuiltAssetIndex(extract(path.join('out', root, INDEX)).toString('utf8'))
    let count = 0
    for await (const { name, bytes } of files(path.join(out, root))) {
      const target = index.get(name)
      if (!target || !extract(path.join('out', target)).equals(bytes)) {
        throw new Error(`Missing or changed desktop asset: ${root}/${name}`)
      }
      count++
    }
    if (!count || count !== index.size) {
      throw new Error(`Invalid ${root} asset index`)
    }
    console.log(`  • verified ${count} ${root} files in app.asar`)
  }
}

/** @param {{ packager: { info: { appDir: string } } }} context */
export async function beforePack({ packager }) {
  await stageAssets(path.join(packager.info.appDir, 'out'))
}

/**
 * @param {Parameters<typeof namePrograms>[0] & {
 *   packager: { info: { appDir: string }, getResourcesDir: (dir: string) => string }
 * }} context
 */
export async function afterPack(context) {
  const { appOutDir, packager } = context
  const archive = path.join(packager.getResourcesDir(appOutDir), 'app.asar')
  const builder = createRequire(createRequire(import.meta.url).resolve('electron-builder'))
  const asar = createRequire(builder.resolve('app-builder-lib'))('@electron/asar')
  const out = path.join(packager.info.appDir, 'out')
  await verifyAssets(out, (file) => asar.extractFile(archive, file))
  await namePrograms(context)
}
