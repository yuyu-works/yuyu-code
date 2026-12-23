import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import valid from 'semver/functions/valid'
import { PLUGIN_SCRIPT_LIMIT_BYTES } from '@shared/plugin-host'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import { HostError } from '../errors'
import { MANIFEST_SURFACE } from '../plugins/manifest'
import { readPackage, type PackageFile } from '../plugins/package'
import { compile, KitError } from './compiler'

const SCRIPT = 'sh.kettu/main.js'

export async function readInput(dir: string, name: string, max = 256 * 1024) {
  const path = join(dir, name)
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || info.size > max)
    throw new KitError(name + ': use a regular file within the size limit, without links.')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const now = await file.stat()
    if (info.dev !== now.dev || info.ino !== now.ino || info.size !== now.size || now.nlink !== 1)
      throw new KitError(name + ': file changed, retry.')
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== info.size) throw new KitError(name + ': file changed, retry.')
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

// Installer messages may contain arbitrary manifest values. Only report known field names.
function parse(files: PackageFile[], app: string) {
  try {
    return readPackage(files, { kettu: KETTU_VERSION, app, profiles: true })
  } catch (error) {
    if (!(error instanceof HostError)) throw error
    const fields = Object.values(MANIFEST_SURFACE.fields).flatMap((keys) => [...keys])
    const field = fields.find((key) => error.message.includes('.' + key))
    if (field)
      throw new KitError(
        'plugin.json: check ' + field + '. Use the bundled schema and declarations.',
      )
    if (error.message.includes('script'))
      throw new KitError('plugin.json: set script to ./sh.kettu/main.js.')
    if (error.message.includes('Requires '))
      throw new KitError('plugin.json: check platform and requires against contract.json.')
    throw new KitError('plugin.json: check the schema, permissions, app and API version ranges.')
  }
}

export async function prepare(dir: string, api: string, app = '0.0.0') {
  if (!valid(app)) throw new KitError('Use --app with an exact app version.')
  const manifest = await readInput(dir, 'plugin.json')
  if (manifest.includes('MIN_APP'))
    throw new KitError('plugin.json: replace MIN_APP with the first compatible release.')
  const names = (await readdir(dir)).filter((name) => name === 'main.js' || name === 'main.ts')
  if (names.length !== 1) throw new KitError('Provide exactly one main.js or main.ts.')
  const input = await readInput(dir, names[0]!, PLUGIN_SCRIPT_LIMIT_BYTES)
  const source = compile(api, names[0]!, input.toString('utf8'))
  const files: PackageFile[] = [
    { path: 'plugin.json', data: manifest, mode: 0o644 },
    { path: SCRIPT, data: Buffer.from(source), mode: 0o644 },
    { path: 'LICENSE', data: await readInput(dir, 'LICENSE'), mode: 0o644 },
  ]
  const pkg = parse(files, app)
  if (pkg.manifest.kettu?.script !== SCRIPT || pkg.contents.native)
    throw new KitError('plugin.json: set script to ./sh.kettu/main.js and remove native code.')
  if (!valid(pkg.manifest.version)) throw new KitError('plugin.json: set a semantic version.')
  if (pkg.contents.warnings.length)
    throw new KitError('plugin.json: remove unknown fields and check view icons.')
  return { ...pkg, source }
}

export async function writeBundle(dir: string, files: readonly PackageFile[]) {
  await mkdir(dir)
  const bundle = join(dir, 'bundle')
  await mkdir(bundle)
  await mkdir(join(bundle, 'sh.kettu'))
  for (const file of files) await writeFile(join(bundle, file.path), file.data, { flag: 'wx' })
}
