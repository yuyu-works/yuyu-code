// Build unsigned artifacts from committed sources. Never import local signing settings.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const releases = 'https://github.com/yuyu-works/yuyu-code/releases'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function versionCode(version) {
  const parts = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.exec(version)
  if (!parts) throw new Error('Expected X.Y.Z with minor and patch below 100')
  return Number(parts[1]) * 10000 + Number(parts[2]) * 100 + Number(parts[3])
}

export function previewFiles(version, bytes, notes, publishedAt = Date.now()) {
  if (!versionCode(version) || !bytes.length || !notes.trim()) throw new Error('Empty preview input')
  const tag = 'v' + version
  const name = 'Yuyu-Code-' + version + '-harmonyos-unsigned.hap'
  const hash = sha256(bytes)
  const manifest = {
    version, tag, publishedAt,
    url: releases + '/download/' + tag + '/' + name,
    releaseUrl: releases + '/tag/' + tag,
    size: bytes.length, sha256: hash, notes: notes.trim(),
  }
  return { name, sums: hash + '  ' + name + '\n', manifest }
}

function build(version, notesFile) {
  const code = versionCode(version)
  const notes = readFileSync(notesFile, 'utf8')
  const out = join(root, 'out', 'harmonyos')
  mkdirSync(out, { recursive: true })
  const cwd = mkdtempSync(join(out, 'source-'))
  try {
    const input = execFileSync('git', ['archive', 'HEAD:apps/harmonyos'], {
      cwd: root, maxBuffer: 128 * 1024 * 1024,
    })
    execFileSync('tar', ['-xf', '-'], { cwd, input })
    const profile = JSON.parse(readFileSync(join(cwd, 'build-profile.json5'), 'utf8'))
    if (profile.app.signingConfigs.length) throw new Error('Expected an unsigned project')
    const appPath = join(cwd, 'AppScope/app.json5')
    const scope = JSON.parse(readFileSync(appPath, 'utf8'))
    scope.app.versionName = version
    scope.app.versionCode = code
    writeFileSync(appPath, JSON.stringify(scope, null, 2))
    execFileSync('ohpm', ['install', '--all'], { cwd, stdio: 'inherit' })
    execFileSync('hvigorw', [
      'assembleHap', '--mode', 'module', '-p', 'module=entry@default',
      '-p', 'product=default', '-p', 'buildMode=release', '--no-daemon',
    ], { cwd, stdio: 'inherit' })
    const bytes = readFileSync(join(cwd, 'entry/build/default/outputs/default/entry-default-unsigned.hap'))
    const { name, sums, manifest } = previewFiles(version, bytes, notes)
    const dir = join(out, version)
    mkdirSync(join(dir, 'harmonyos'), { recursive: true })
    writeFileSync(join(dir, name), bytes)
    writeFileSync(join(dir, 'SHA256SUMS'), sums)
    writeFileSync(join(dir, 'harmonyos/latest.json'), JSON.stringify(manifest, null, 2) + '\n')
    console.log(dir)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function verify(hap, checksumFile) {
  const expected = sha256(readFileSync(hap)) + '  ' + basename(hap)
  if (!readFileSync(checksumFile, 'utf8').split(/\r?\n/).includes(expected)) {
    throw new Error('Checksum mismatch or missing filename')
  }
  console.log('Checksum matches ' + basename(hap))
}

function install(target, hap) {
  if (!target.trim() || target.startsWith('-') || !hap.endsWith('-signed.hap')) {
    throw new Error('Specify a device from hdc list targets and a local *-signed.hap')
  }
  execFileSync('hdc', ['-t', target, 'install', resolve(hap)], { stdio: 'inherit' })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, a, b, ...extra] = process.argv.slice(2)
  const commands = new Map([['build', build], ['verify', verify], ['install', install]])
  if (!commands.has(command) || !a || !b || extra.length) {
    throw new Error('Use build <version> <notes.md>, verify <hap> <SHA256SUMS> or install <target> <signed.hap>')
  }
  commands.get(command)(a, b)
}
