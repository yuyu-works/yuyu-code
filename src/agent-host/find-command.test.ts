import { mkdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { findCommand, isExecutableFile } from './find-command'
import { tempFolder } from './testing/temp'

describe('WinGet on Windows (#818)', () => {
  // Windows alone makes its links, which nobody may follow; one whose target is gone stands in.
  it.skipIf(process.platform === 'win32').each([
    { file: 'winget.exe', platform: 'win32', runs: true },
    { file: 'codex.exe', platform: 'win32', runs: false },
    { file: 'python.exe', platform: 'win32', runs: false },
    { file: 'winget.exe', platform: 'linux', runs: false },
  ] as const)('takes the link $file on $platform for a program: $runs', async (link) => {
    const folder = path.join(await tempFolder('yuyu-aliases-'), 'Microsoft', 'WindowsApps')
    await mkdir(folder, { recursive: true })
    const file = path.join(folder, link.file)
    expect(await isExecutableFile(file, link.platform)).toBe(false)
    await symlink(path.join(folder, 'Microsoft.DesktopAppInstaller', link.file), file)
    expect(await isExecutableFile(file, link.platform)).toBe(link.runs)
  })

  it('finds it though PATH lacks its folder, and none where there is none', async () => {
    const winget = 'C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe'
    const find = (there: string | null): Promise<string | null> =>
      findCommand('winget', {
        platform: 'win32',
        env: { Path: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
        isExecutable: async (file) => file === there,
      })
    expect(await find(winget)).toBe(winget)
    expect(await find(null)).toBeNull()
  })
})
