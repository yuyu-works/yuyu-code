import { execFile } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import satisfies from 'semver/functions/satisfies'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PRIVACY_SCREEN } from '@shared/yuyu/features'

const execFileAsync = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../../../tools/install/remote-desktop.mjs', import.meta.url))
const DOWNLOAD = join(dirname(SCRIPT), 'download.mjs')

async function runInstallScript(args: string[], scriptPath = SCRIPT) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args])
    return { code: 0, stdout, stderr }
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string }
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
  }
}

describe('tools/install/remote-desktop.mjs', () => {
  let outDir: string

  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), 'yuyu-rd-install-test-'))
  })

  afterEach(() => {
    rmSync(outDir, { recursive: true, force: true })
  })

  it('pins release 1.1.8 with URL-encoded tag, sha256 checksums, and THIRD_PARTY_NOTICES.md', () => {
    const script = readFileSync(SCRIPT, 'utf8')
    expect(script).toContain("const VERSION = '1.1.8'")
    expect(script).toContain('remote-desktop-v${encodeURIComponent(VERSION)}')
    expect(script).toContain('18b35d52bf701de4b8ad3df21fabacf7769e81ae377f3d9a8eb1257619c1a947')
    expect(script).toContain('224f7ad0ba6352df0d963737071f86671ee96671b8e0a14ab099e729cdcd276f')
    expect(script).toContain('6b4e7bba5c91d90c9f94098e3713a6df316795c4078093085fa92456338f4c2f')
    expect(script).toMatch(/url:\s*`[^`]*\/THIRD_PARTY_NOTICES\.md`/)
    expect(script).toMatch(/file:\s*'THIRD_PARTY_NOTICES\.txt'/)
  })

  it.runIf(PRIVACY_SCREEN)('requires capture program 1.1.6 or newer for the privacy screen', () => {
    const version = readFileSync(SCRIPT, 'utf8').match(/^const VERSION = '([^']+)'$/m)?.[1]
    expect(satisfies(version ?? '', '>=1.1.6'), version).toBe(true)
  })

  it('ships no Windows arm64 binary and clears stale output for win32-arm64', async () => {
    const targetDir = join(outDir, 'remote-desktop')
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'stale'), 'old')

    const result = await runInstallScript([
      '--platform',
      'win32',
      '--arch',
      'arm64',
      '--out-dir',
      targetDir,
    ])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Remote Desktop has no program for win32-arm64')
    expect(existsSync(targetDir)).toBe(false)
  })

  it('reuses an already-fetched binary when its version stamp matches', async () => {
    const macDir = join(outDir, 'rd-mac')
    mkdirSync(macDir, { recursive: true })
    writeFileSync(join(macDir, 'yuyu-remote-desktop'), 'stub')
    writeFileSync(join(macDir, 'version'), '1.1.8 darwin-arm64\n')
    const mac = await runInstallScript([
      '--platform',
      'darwin',
      '--arch',
      'arm64',
      '--out-dir',
      macDir,
    ])
    expect(mac.code).toBe(0)
    expect(mac.stdout).toContain("Remote Desktop's program 1.1.8 for darwin-arm64 is already in")

    const winDir = join(outDir, 'rd-win')
    mkdirSync(winDir, { recursive: true })
    writeFileSync(join(winDir, 'yuyu-remote-desktop.exe'), 'stub')
    writeFileSync(join(winDir, 'version'), '1.1.8 win32-x64\n')
    const win = await runInstallScript([
      '--platform',
      'win32',
      '--arch',
      'x64',
      '--out-dir',
      winDir,
    ])
    expect(win.code).toBe(0)
    expect(win.stdout).toContain("Remote Desktop's program 1.1.8 for win32-x64 is already in")
  })

  it('still fails closed when VERSION or checksums are cleared unless --allow-unconfigured is set', async () => {
    const scriptDir = join(outDir, 'script')
    mkdirSync(scriptDir, { recursive: true })
    copyFileSync(DOWNLOAD, join(scriptDir, 'download.mjs'))
    const unconfiguredScript = join(scriptDir, 'remote-desktop.mjs')
    const patched = readFileSync(SCRIPT, 'utf8').replace(
      "const VERSION = '1.1.8'",
      "const VERSION = ''",
    )
    writeFileSync(unconfiguredScript, patched)

    const targetDir = join(outDir, 'remote-desktop')
    const strict = await runInstallScript(
      ['--platform', 'win32', '--arch', 'x64', '--out-dir', targetDir],
      unconfiguredScript,
    )
    expect(strict.code).not.toBe(0)
    expect(strict.stderr).toContain('Remote Desktop release is not configured for win32-x64')
    expect(existsSync(targetDir)).toBe(false)

    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'stale'), 'old')
    const allowed = await runInstallScript(
      ['--platform', 'win32', '--arch', 'x64', '--out-dir', targetDir, '--allow-unconfigured'],
      unconfiguredScript,
    )
    expect(allowed.code).toBe(0)
    expect(allowed.stdout).toContain("Skipping Remote Desktop's program for win32-x64")
    expect(existsSync(targetDir)).toBe(false)
  })
})
