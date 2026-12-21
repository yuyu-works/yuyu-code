// Build unsigned artifacts from committed sources. Never import local signing settings.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

function verifiedBytes(hap, checksum) {
  const bytes = readFileSync(hap)
  const digest = sha256(bytes)
  const matches = /^[a-f0-9]{64}$/i.test(checksum)
    ? digest === checksum.toLowerCase()
    : readFileSync(checksum, 'utf8').split(/\r?\n/).includes(digest + '  ' + basename(hap))
  if (!matches || !bytes.length) throw new Error('Checksum mismatch or missing filename')
  return bytes
}

function verify(hap, checksum) {
  verifiedBytes(hap, checksum)
  console.log('Checksum matches ' + basename(hap))
}

function checkTarget(target) {
  if (!target || /^-|\s|^any$|\*/i.test(target)) throw new Error('Specify one device from hdc list targets')
}

function install(target, hap) {
  checkTarget(target)
  if (!hap.endsWith('-signed.hap')) throw new Error('Specify a local *-signed.hap')
  execFileSync('hdc', ['-t', target, 'install', resolve(hap)], { stdio: 'inherit' })
}

const signingOptions = ['tool', 'keystore', 'alias', 'cert', 'profile']
const usage = 'Use sideload <target> <unsigned.hap> <SHA256-or-file> --tool <hap-sign-tool.jar> ' +
  '--keystore <store> --alias <alias> --cert <debug.cer> --profile <debug.p7b>'

export function sideload(args, run = execFileSync, interactive = process.stdin.isTTY && process.stdout.isTTY) {
  const [target, hap, checksum, ...flags] = args
  if (!hap?.endsWith('.hap') || !checksum || flags.length !== signingOptions.length * 2) throw new Error(usage)
  checkTarget(target)
  const options = new Map()
  for (let i = 0; i < flags.length; i += 2) {
    const name = flags[i].slice(2)
    const value = flags[i + 1]
    if (!flags[i].startsWith('--') || !signingOptions.includes(name) || options.has(name) ||
        !value.trim() || /^-|[\r\n]/.test(value)) throw new Error(usage)
    options.set(name, name === 'alias' ? value : resolve(value))
  }
  if (!interactive) throw new Error('Run sideload in an interactive terminal for the signing prompts')
  const bytes = verifiedBytes(hap, checksum)
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-hap-'))
  try {
    // Sign the same bytes we checked, even if the original download changes.
    const input = join(dir, 'entry-unsigned.hap')
    const signed = join(dir, 'entry-signed.hap')
    writeFileSync(input, bytes, { mode: 0o600 })
    const { app } = JSON.parse(run('unzip', ['-p', input, 'module.json'], { encoding: 'utf8' }))
    if (app?.bundleName !== 'com.anzhiyu.yuyucode.harmonyos' ||
        !Number.isSafeInteger(app.minAPIVersion) || app.minAPIVersion <= 0) {
      throw new Error('Unexpected HarmonyOS bundle or minimum API version')
    }
    // Leave both passwords to Huawei's console prompts. Never collect them in Node.
    run('java', [
      '-jar', options.get('tool'), 'sign-app', '-mode', 'localSign', '-pwdInputMode', '1',
      '-keystoreFile', options.get('keystore'), '-keyAlias', options.get('alias'),
      '-appCertFile', options.get('cert'), '-profileFile', options.get('profile'),
      '-signAlg', 'SHA256withECDSA', '-compatibleVersion', String(app.minAPIVersion),
      '-signCode', '1', '-inFile', input, '-outFile', signed,
    ], { stdio: 'inherit', cwd: dir })
    if (!statSync(signed).size) throw new Error('Missing signed HAP')
    const result = run('hdc', ['-t', target, 'install', '-r', signed], { encoding: 'utf8', timeout: 120000 })
    if (!/(?:^|msg:\s*)install bundle successfully\.?\s*$/im.test(result) || /\[Fail(?:ure)?\]/i.test(result)) {
      throw new Error('hdc did not confirm the installation')
    }
    console.log('Installed Yuyu Code on ' + target)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2)
  const commands = new Map([['build', build], ['verify', verify], ['install', install]])
  if (command === 'sideload') {
    sideload(args)
  } else if (commands.has(command) && args.length === 2 && args.every(Boolean)) {
    commands.get(command)(...args)
  } else {
    throw new Error('Use build <version> <notes.md>, verify <hap> <SHA256-or-file> or install <target> <signed.hap>. ' + usage)
  }
}
