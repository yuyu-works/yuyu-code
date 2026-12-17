// Yuyu Code's daemon installs and uninstalls beside Kettu's on one machine and leaves Kettu's as it
// is: its command, versions and data folders are its own (~/.local/bin/yuyu, yuyu-code).

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const os = process.platform === 'darwin' ? 'darwin' : 'linux'
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const supported =
  (process.platform === 'linux' || process.platform === 'darwin') &&
  (process.arch === 'arm64' || process.arch === 'x64') &&
  // The install script refuses Intel Macs.
  !(os === 'darwin' && arch === 'x64')
const name = `yuyu-daemon-${os}-${arch}`

const INSTALL = path.resolve('tools/daemon/install.sh')
const UNINSTALL = path.resolve('tools/daemon/uninstall.sh')

// A daemon that is not running, and whose service commands succeed.
const DAEMON = [
  '#!/bin/sh',
  'case "$1" in',
  '  --version) echo 0.2.0 ;;',
  "  status) echo 'Yuyu Code daemon is not running'; exit 3 ;;",
  'esac',
  '',
].join('\n')

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A HOME where Kettu's daemon is installed, with its link, versions and data folders. */
function withKettu() {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-beside-kettu-'))
  folders.push(root)
  const home = path.join(root, 'home')
  const kettu = path.join(home, '.local', 'share', 'kettu')
  const exe = path.join(kettu, 'versions', '0.1.47', 'bin', 'kettu')
  mkdirSync(path.dirname(exe), { recursive: true })
  writeFileSync(exe, '#!/bin/sh\necho 0.1.47\n', { mode: 0o755 })
  writeFileSync(path.join(kettu, 'settings.json'), '{}')
  mkdirSync(path.join(home, '.local', 'bin'), { recursive: true })
  symlinkSync(exe, path.join(home, '.local', 'bin', 'kettu'))
  const state = path.join(home, '.local', 'state', 'kettu', 'logs')
  mkdirSync(state, { recursive: true })
  const support = path.join(home, 'Library', 'Application Support', 'Kettu Daemon')
  const logs = path.join(home, 'Library', 'Logs', 'Kettu Daemon')
  for (const folder of [support, logs]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(support, 'settings.json'), '{}')
  const untouched = () => {
    expect(readlinkSync(path.join(home, '.local', 'bin', 'kettu'))).toBe(exe)
    expect(readFileSync(exe, 'utf8')).toContain('0.1.47')
    for (const file of [path.join(kettu, 'settings.json'), path.join(support, 'settings.json')]) {
      expect(existsSync(file)).toBe(true)
    }
    for (const folder of [state, logs]) expect(existsSync(folder)).toBe(true)
  }
  return { root, home, untouched }
}

/** Installs our package into `home` from a local archive, as the app does over SSH. */
function install(root: string, home: string) {
  const bin = path.join(root, 'package', name, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(path.join(bin, 'yuyu'), DAEMON, { mode: 0o755 })
  const archive = path.join(root, `${name}.tar.gz`)
  const tar = spawnSync('tar', ['-czf', archive, '-C', path.join(root, 'package'), name])
  expect(tar.status).toBe(0)
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
  return run([INSTALL, '--no-service', '--local-archive', archive], home, {
    KETTU_CHECKSUMS: `${hash}  ${name}.tar.gz\n`,
  })
}

const run = (args: string[], home: string, env: Record<string, string> = {}) =>
  spawnSync('sh', args, {
    cwd: home,
    env: { HOME: home, PATH: '/usr/bin:/bin', ...env },
    encoding: 'utf8',
  })

describe.skipIf(!supported)("Yuyu Code's daemon beside Kettu's", () => {
  it('installs its own command and versions, leaving Kettu installed', () => {
    const { root, home, untouched } = withKettu()
    const installed = install(root, home)
    expect(installed.stderr).toBe('')
    expect(installed.status).toBe(0)
    expect(installed.stdout).toContain('Installed the Yuyu Code daemon 0.2.0')
    const versions = path.join(home, '.local', 'share', 'yuyu-code', 'versions')
    expect(readlinkSync(path.join(home, '.local', 'bin', 'yuyu'))).toBe(
      path.join(versions, '0.2.0', 'bin', 'yuyu'),
    )
    untouched()
  })

  it('uninstalls, with its data, only its own', () => {
    const { root, home, untouched } = withKettu()
    expect(install(root, home).status).toBe(0)
    const uninstalled = run([UNINSTALL, '--data'], home)
    expect(uninstalled.stderr).toBe('')
    expect(uninstalled.status).toBe(0)
    expect(existsSync(path.join(home, '.local', 'bin', 'yuyu'))).toBe(false)
    expect(existsSync(path.join(home, '.local', 'share', 'yuyu-code', 'versions'))).toBe(false)
    untouched()
  })

  it("takes none of Kettu's for its own when only Kettu's is installed", () => {
    const { home, untouched } = withKettu()
    const uninstalled = run([UNINSTALL, '--data'], home)
    expect(uninstalled.status).toBe(0)
    expect(uninstalled.stdout).not.toContain('kettu-uninstall foreign')
    untouched()
  })
})
