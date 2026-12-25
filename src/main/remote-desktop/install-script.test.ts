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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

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

  it('pins release 1.1.2+2 with URL-encoded tag, sha256 checksums, and THIRD_PARTY_NOTICES.md', () => {
    const script = readFileSync(SCRIPT, 'utf8')
    expect(script).toContain("const VERSION = '1.1.2+2'")
    expect(script).toContain('remote-desktop-v${encodeURIComponent(VERSION)}')
    expect(script).toContain('883e7fadbf6b5a8c43eef500945a82afd0071dd2b17f51e86e7fa56c1915469e')
    expect(script).toContain('047a51d9078b1f9ec0f610f64817c7e9e423868d563884a295d33117b412df80')
    expect(script).toContain('73e1ed6c58f9adad03a05d52521333a7b98439c3ae67a37bde8522d4c1a62afe')
    expect(script).toMatch(/url:\s*`[^`]*\/THIRD_PARTY_NOTICES\.md`/)
    expect(script).toMatch(/file:\s*'THIRD_PARTY_NOTICES\.txt'/)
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
    writeFileSync(join(macDir, 'version'), '1.1.2+2 darwin-arm64\n')
    const mac = await runInstallScript([
      '--platform',
      'darwin',
      '--arch',
      'arm64',
      '--out-dir',
      macDir,
    ])
    expect(mac.code).toBe(0)
    expect(mac.stdout).toContain("Remote Desktop's program 1.1.2+2 for darwin-arm64 is already in")

    const winDir = join(outDir, 'rd-win')
    mkdirSync(winDir, { recursive: true })
    writeFileSync(join(winDir, 'yuyu-remote-desktop.exe'), 'stub')
    writeFileSync(join(winDir, 'version'), '1.1.2+2 win32-x64\n')
    const win = await runInstallScript([
      '--platform',
      'win32',
      '--arch',
      'x64',
      '--out-dir',
      winDir,
    ])
    expect(win.code).toBe(0)
    expect(win.stdout).toContain("Remote Desktop's program 1.1.2+2 for win32-x64 is already in")
  })

  it('still fails closed when VERSION or checksums are cleared unless --allow-unconfigured is set', async () => {
    const scriptDir = join(outDir, 'script')
    mkdirSync(scriptDir, { recursive: true })
    copyFileSync(DOWNLOAD, join(scriptDir, 'download.mjs'))
    const unconfiguredScript = join(scriptDir, 'remote-desktop.mjs')
    const patched = readFileSync(SCRIPT, 'utf8').replace(
      "const VERSION = '1.1.2+2'",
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
