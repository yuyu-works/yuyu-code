import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const KEY = 'MAIN_VITE_UPDATE_MODE'

// Check raw files before Vite can ignore a BOM, trim whitespace or expand a reference.
export function desktopUpdateOverride(): 'install' | 'link' | 'off' | undefined {
  for (const name of readdirSync('.')) {
    if (!name.toLowerCase().startsWith('.env') || !statSync(name).isFile()) continue
    // The ASCII key is also visible in UTF-16 after dropping the zero bytes.
    if (readFileSync(name, 'utf8').replaceAll('\0', '').includes(KEY)) {
      throw new Error(`Remove ${KEY} from ${name}. Set it only in the build process environment.`)
    }
  }
  const value = process.env[KEY]
  if (
    value === undefined ||
    value === 'install' ||
    value === 'link' ||
    (value === 'off' && process.platform === 'darwin')
  )
    return value
  throw new Error(
    `${KEY}=${JSON.stringify(value)} is invalid. Use install, link or off (Mac only), or leave it unset.`,
  )
}

function checkoutCommit(root: string): string | null {
  if (!existsSync(join(root, '.git'))) return null
  try {
    return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

export function buildInfo(configured: ReturnType<typeof desktopUpdateOverride>): Plugin {
  const updateMode = configured ?? (process.platform === 'darwin' ? 'link' : 'install')
  const root = process.cwd()
  return {
    name: 'yuyu:desktop-updates',
    configResolved(config) {
      if (config.env[KEY] !== configured) {
        throw new Error(`${KEY} changed during compilation. Restart the build.`)
      }
    },
    // Electron Vite also runs main plugins for in-memory utility builds. Only the main
    // output writes the metadata included by the Mac app's out/**/* file pattern.
    async writeBundle(options) {
      const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      const info = { version, commit: checkoutCommit(root), updateMode }
      await writeFile(join(options.dir!, 'build-info.json'), JSON.stringify(info) + '\n')
    },
  }
}
