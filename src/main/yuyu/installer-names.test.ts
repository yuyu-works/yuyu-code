import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { UPDATER_CACHE_FOLDER } from '@shared/yuyu/brand'
import { PRODUCT_NAME, PRODUCT_NAME_ZH } from '@shared/yuyu/brand-text'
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

function read(file: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), 'utf8')
}

function artifactNames(config: string): string[] {
  return [...read(config).matchAll(/^\s*artifactName:\s*(\S+)\s*$/gm)].map((match) => match[1]!)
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

  it('let an installed Windows update be cleaned up, but not the installer it leaves', async () => {
    const cacheDir = tempDir()
    // The installer keeps itself here, and the next update downloads only what differs from it.
    write(path.join(cacheDir, 'installer.exe'), 'installed')
    write(
      path.join(cacheDir, 'pending', 'update-info.json'),
      JSON.stringify({ fileName: 'Yuyu-Code-0.1.0-x64-setup.exe' }),
    )
    write(path.join(cacheDir, 'pending', 'Yuyu-Code-0.1.0-x64-setup.exe'), 'old')

    await cleanupStaleUpdateCache({ platform: 'win32', currentVersion: '0.2.0', cacheDir, log })
    expect(readdirSync(cacheDir)).toEqual(['installer.exe'])
  })

  it('leave nothing of the updater behind once the app is uninstalled from Windows', () => {
    const script = read('build/installer.nsh')
    const uninstall = script.split('!macro customUnInstall\n')[1]!.split('!macroend')[0]!
    expect(uninstall).toContain(`RMDir /r "$LOCALAPPDATA\\${UPDATER_CACHE_FOLDER}"`)
    // An installer that replaces the app runs its uninstaller too, and not always with --updated.
    expect(uninstall).toContain('${GetOptions} $R0 "/KEEP_APP_DATA" $R1\n  ${if} ${Errors}\n')
    const replacing = script.split('\n').filter((line) => /ExecWait .* _\?=/.test(line))
    expect(replacing.length).toBeGreaterThan(0)
    for (const line of replacing) expect(line).toContain(' /KEEP_APP_DATA ')
  })

  it('let the Windows installer be looked for while it runs', () => {
    expect(isSafeWindowsExecutableName('Yuyu-Code-0.2.0-x64-setup.exe')).toBe(true)
    expect(isSafeWindowsExecutableName('Yuyu Code-0.2.0-x64-setup.exe')).toBe(false)
  })
})

describe('the license', () => {
  it('ships beside the app with the notice that it is modified and since when', () => {
    const { extraResources } = parse(read('electron-builder.yml')) as {
      extraResources: { from: string; to: string }[]
    }
    expect(extraResources).toContainEqual({ from: 'LICENSE', to: 'LICENSE.txt' })
    expect(extraResources).toContainEqual({
      from: 'LICENSE-EXCEPTION',
      to: 'LICENSE-EXCEPTION.txt',
    })
    expect(read('LICENSE-EXCEPTION')).toMatch(
      /modified version of Kettu\.\nModifications began on December 15, 2026\./,
    )
  })
})

describe("the Mac app's name", () => {
  const config = parse(read('electron-builder.yml')) as {
    productName: string
    mac: {
      extendInfo: Record<string, unknown>
      extraResources: { from: string; to: string }[]
    }
  }

  it('stays the same on disk, where updates and installed copies look for it', () => {
    expect(config.productName).toBe(PRODUCT_NAME)
    expect(config.mac.extendInfo).not.toHaveProperty('CFBundleName')
    expect(config.mac.extendInfo).not.toHaveProperty('CFBundleDisplayName')
  })

  it('is Chinese on a Chinese system, and found by that name on any', () => {
    expect(config.mac.extendInfo).toMatchObject({
      LSHasLocalizedDisplayName: true,
      CFBundleAlternateNames: [PRODUCT_NAME_ZH],
    })
    const strings = config.mac.extraResources.filter(({ to }) => to.endsWith('/InfoPlist.strings'))
    expect(strings.map(({ to }) => to.split('/')[0])).toEqual([
      'en.lproj',
      'zh-Hans.lproj',
      'zh_CN.lproj',
      'zh_TW.lproj',
    ])
    for (const { from, to } of strings) {
      if (to.startsWith('en.')) {
        expect(read(from)).not.toContain(PRODUCT_NAME_ZH)
        continue
      }
      expect(read(from)).toMatch(new RegExp(`"?CFBundleDisplayName"? = "${PRODUCT_NAME_ZH}";`))
    }
  })
})

describe("the Windows and Linux app's name", () => {
  const config = parse(read('electron-builder.yml')) as {
    nsis: { include: string; shortcutName: string; uninstallDisplayName: string }
    linux: { desktop: { entry: Record<string, string> } }
  }

  it('is Chinese on a Chinese Windows, in the shortcuts and Installed apps', () => {
    // The template keeps naming everything after the product name; the include renames the
    // shortcuts through the hook the patch adds to setLinkVars.
    expect(config.nsis.shortcutName).toBe('${productName}')
    expect(config.nsis.uninstallDisplayName).toBe('${productName}')
    expect(read('patches/app-builder-lib@26.18.0.patch')).toMatch(
      /\+ {4}!insertmacro customLinkVars\n/,
    )
    const include = read(config.nsis.include)
    expect(include).toContain(`!define YUYU_NAME_ZH "${PRODUCT_NAME_ZH}"`)
    expect(include).toMatch(/^!macro customLinkVars$/m)
  })

  it('is Chinese in a launcher on a Chinese desktop', () => {
    expect(config.linux.desktop.entry['Name[zh]']).toBe(PRODUCT_NAME_ZH)
  })
})
