import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { Logger } from '../log'
import { createStorageCleanupService } from '../storage-cleanup'
import { cleanupStaleUpdateCache, readPendingUpdateVersion } from '../update-cache'
import { isSafeWindowsExecutableName } from '../update-handoff'

// Our product name has a space, Kettu's has none, and the update code reads versions from
// installer names and checks the Windows installer's name before it looks for it running.

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-installer-names-'))
  dirs.push(dir)
  return dir
}

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

const log: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

function artifactNames(config: string): string[] {
  const file = fileURLToPath(new URL(`../../../${config}`, import.meta.url))
  return [...readFileSync(file, 'utf8').matchAll(/^\s*artifactName:\s*(\S+)\s*$/gm)].map(
    (match) => match[1]!,
  )
}

describe("our installers' names", () => {
  it('are set for every installer, without the space in the product name', () => {
    const names = [
      ...artifactNames('electron-builder.yml'),
      ...artifactNames('electron-builder.mac-signed.yml'),
    ]
    expect(names).toEqual([
      'Yuyu-Code-${version}-${arch}.${ext}',
      'Yuyu-Code-${version}-${arch}-setup.${ext}',
      'Yuyu-Code-${arch}.${ext}',
      'Yuyu-Code-${version}-${arch}-mac.${ext}',
    ])
  })

  it('give the version of a downloaded update', async () => {
    for (const [fileName, version] of [
      ['Yuyu-Code-0.2.0-x64-setup.exe', '0.2.0'],
      ['Yuyu-Code-0.2.0-beta.1-arm64-mac.zip', '0.2.0-beta.1'],
    ] as const) {
      const cacheDir = tempDir()
      write(path.join(cacheDir, 'pending', 'update-info.json'), JSON.stringify({ fileName }))
      expect(await readPendingUpdateVersion(cacheDir)).toBe(version)
    }
  })

  it('let installed updates be cleaned up, and keep newer ones', async () => {
    const cacheDir = tempDir()
    const dmgFolder = tempDir()
    write(
      path.join(cacheDir, 'pending', 'update-info.json'),
      JSON.stringify({ fileName: 'Yuyu-Code-0.1.0-arm64-mac.zip' }),
    )
    write(path.join(dmgFolder, 'Yuyu-Code-0.1.0-arm64.dmg'), 'old')
    write(path.join(dmgFolder, 'Yuyu-Code-0.3.0-arm64.dmg'), 'newer')

    const userDataPath = tempDir()
    const scan = await createStorageCleanupService({
      userDataPath,
      logsDir: () => null,
      platform: 'darwin',
      currentVersion: '0.2.0',
      updaterCacheDir: cacheDir,
      dmgFolder,
      now: () => 1_700_000_000_000,
    }).scan()
    expect(scan.categories.find((item) => item.id === 'staleUpdates')?.fileCount).toBe(2)

    await cleanupStaleUpdateCache({
      platform: 'darwin',
      currentVersion: '0.2.0',
      cacheDir,
      dmgFolder,
      log,
    })
    expect(() => readFileSync(path.join(cacheDir, 'pending', 'update-info.json'))).toThrow()
    expect(() => readFileSync(path.join(dmgFolder, 'Yuyu-Code-0.1.0-arm64.dmg'))).toThrow()
    expect(readFileSync(path.join(dmgFolder, 'Yuyu-Code-0.3.0-arm64.dmg'), 'utf8')).toBe('newer')
  })

  it('let the Windows installer be looked for while it runs', () => {
    expect(isSafeWindowsExecutableName('Yuyu-Code-0.2.0-x64-setup.exe')).toBe(true)
    expect(isSafeWindowsExecutableName('Yuyu Code-0.2.0-x64-setup.exe')).toBe(false)
  })
})
