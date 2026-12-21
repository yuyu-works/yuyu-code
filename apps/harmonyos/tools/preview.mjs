// Build unsigned artifacts from committed sources. Never import local signing settings.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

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

async function build(version, notesFile) {
  const code = versionCode(version)
  const notes = readFileSync(notesFile, 'utf8')
  const out = join(root, 'out', 'harmonyos')
  mkdirSync(out, { recursive: true })
  await withWorkspace(join(out, 'source-'), async (cwd, run) => {
    const archive = join(cwd, 'source.tar')
    await run('git', ['archive', '--output', archive, 'HEAD:apps/harmonyos'], { cwd: root, stdio: 'inherit' })
    await run('tar', ['-xf', archive], { cwd, stdio: 'inherit' })
    await unlink(archive)
    const profile = JSON.parse(readFileSync(join(cwd, 'build-profile.json5'), 'utf8'))
    if (profile.app.signingConfigs.length) throw new Error('Expected an unsigned project')
    const appPath = join(cwd, 'AppScope/app.json5')
    const scope = JSON.parse(readFileSync(appPath, 'utf8'))
    scope.app.versionName = version
    scope.app.versionCode = code
    await writeFile(appPath, JSON.stringify(scope, null, 2))
    await run('ohpm', ['install', '--all'], { cwd, stdio: 'inherit' })
    await run('hvigorw', [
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
  })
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

const capture = promisify(execFile)
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']

// Own the signals for the lifetime of the directory, including gaps between tools.
// Wait for the child to exit before cleanup. A second interrupt forces it to stop.
async function withWorkspace(prefix, task) {
  let child
  let interrupted
  function interrupt(signal) {
    if (interrupted) {
      child?.kill('SIGKILL')
      return
    }
    interrupted = signal
    process.exitCode = 128 + constants.signals[signal]
    child?.kill(signal)
  }

  function checkInterrupted() {
    if (interrupted) throw new Error('Interrupted')
  }

  async function run(command, args, options) {
    checkInterrupted()
    const result = options.stdio === 'inherit' ? null : capture(command, args, options)
    child = result ? result.child : spawn(command, args, options)
    try {
      if (result) {
        const { stdout, stderr } = await result
        checkInterrupted()
        return command === 'hdc' ? [stdout, stderr].filter(Boolean).join('\n') : stdout
      }
      const [code, signal] = await once(child, 'close')
      checkInterrupted()
      if (code !== 0) throw new Error(command + ' stopped: ' + (signal ?? code))
    } finally {
      child = undefined
    }
  }

  for (const signal of signals) process.on(signal, interrupt)
  try {
    const dir = mkdtempSync(prefix)
    try {
      await task(dir, run)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    for (const signal of signals) process.off(signal, interrupt)
  }
}

async function installSigned(run, target, signed) {
  const timeout = 120_000
  let result
  try {
    result = await run('hdc', ['-t', target, 'install', '-r', signed], {
      encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    })
  } catch (error) {
    const message = error.killed && error.signal === 'SIGKILL'
      ? 'hdc timed out after ' + timeout / 1000 + ' seconds'
      : 'hdc installation failed'
    const reason = [error.stdout, error.stderr].filter(Boolean).join('\n').trim()
    throw new Error(message + '\n' + (reason || error.message), { cause: error })
  }
  if (!/(?:^|msg:\s*)install bundle successfully\.?\s*$/im.test(result) || /\[Fail(?:ure)?\]/i.test(result)) {
    const reason = result.trim()
    throw new Error('hdc did not confirm the installation' + (reason ? '\n' + reason : ''))
  }
}

export async function sideload(args, tool, interactive = process.stdin.isTTY && process.stdout.isTTY) {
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
  await withWorkspace(join(tmpdir(), 'yuyu-hap-'), async (dir, runTool) => {
    const run = tool ?? runTool
    // Sign the same bytes we checked, even if the original download changes.
    const input = join(dir, 'entry-unsigned.hap')
    const signed = join(dir, 'entry-signed.hap')
    await writeFile(input, bytes, { mode: 0o600 })
    const { app } = JSON.parse(await run('unzip', ['-p', input, 'module.json'], { encoding: 'utf8' }))
    if (app?.bundleName !== 'com.anzhiyu.yuyucode.harmonyos' ||
        !Number.isSafeInteger(app.minAPIVersion) || app.minAPIVersion <= 0) {
      throw new Error('Unexpected HarmonyOS bundle or minimum API version')
    }
    // Leave both passwords to Huawei's console prompts. Never collect them in Node.
    await run('java', [
      '-jar', options.get('tool'), 'sign-app', '-mode', 'localSign', '-pwdInputMode', '1',
      '-keystoreFile', options.get('keystore'), '-keyAlias', options.get('alias'),
      '-appCertFile', options.get('cert'), '-profileFile', options.get('profile'),
      '-signAlg', 'SHA256withECDSA', '-compatibleVersion', String(app.minAPIVersion),
      '-signCode', '1', '-inFile', input, '-outFile', signed,
    ], { stdio: 'inherit', cwd: dir })
    if (!statSync(signed).size) throw new Error('Missing signed HAP')
    await installSigned(run, target, signed)
    console.log('Installed Yuyu Code on ' + target)
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2)
  const commands = new Map([['build', build], ['verify', verify], ['install', install]])
  try {
    if (command === 'sideload') {
      await sideload(args)
    } else if (commands.has(command) && args.length === 2 && args.every(Boolean)) {
      await commands.get(command)(...args)
    } else {
      throw new Error('Use build <version> <notes.md>, verify <hap> <SHA256-or-file> or install <target> <signed.hap>. ' + usage)
    }
  } catch (error) {
    process.exitCode ||= 1
    console.error(process.exitCode === 1 ? error.message : command + ' interrupted')
  }
}
