import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rmdir, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { INSTALL_FOLDER, ownsInstallRoot, ROOT_MARKER } from '../agent-host/agent-install-roots'
import { t } from './i18n'
import { resolveWindowsPowerShellPath } from './windows-locked-files'

const run = promisify(execFile)

export function pathIssue(folder: string, platform = process.platform) {
  if (/^[\\/]{2}/.test(folder)) return 'network'
  const windows = platform === 'win32'
  if (windows ? !/^[a-z]:[\\/]/i.test(folder) : !folder.startsWith('/')) return 'invalid'
  const tail = windows ? folder.slice(3) : folder
  if (Array.from(folder).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    return 'characters'
  if (windows) {
    if (
      /[<>:"|?*;%!&^]/.test(tail) ||
      tail
        .split(/[\\/]/)
        .some(
          (part) => /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part),
        )
    )
      return 'characters'
  } else if (tail.includes(':')) return 'characters'
  return null
}

export function isAgentInstallLocation(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !pathIssue(value) &&
    path.basename(value) === INSTALL_FOLDER &&
    path.resolve(value) === value
  )
}

async function localVolume(folder: string): Promise<boolean> {
  if (process.platform === 'win32') {
    // The drive letter alone reaches PowerShell. UNC paths were rejected before this point.
    const { stdout } = await run(
      resolveWindowsPowerShellPath(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[IO.DriveInfo]::new('" + folder[0] + ":\\').DriveType.ToString()",
      ],
      { windowsHide: true, timeout: 8000 },
    )
    const type = stdout.trim()
    if (type === 'Network') return false
    if (!['Fixed', 'Removable', 'Ram'].includes(type)) throw new Error('Unknown drive')
    return true
  }
  if (process.platform === 'darwin') {
    const { stdout } = await run('/sbin/mount', [], { timeout: 5000 })
    const mount = stdout
      .split('\n')
      .map((line) => / on (\/.*) \((.*)\)$/.exec(line))
      .filter((m) => m && (m[1] === '/' || folder === m[1] || folder.startsWith(m[1] + '/')))
      .sort((a, b) => b![1].length - a![1].length)[0]
    if (!mount) throw new Error('Unknown volume')
    return mount[2].split(', ').includes('local')
  }
  // Linux NFS, SMB, CIFS, SMB2, 9P, AFS, Ceph and FUSE (including SSHFS).
  const { type } = await statfs(folder)
  return ![
    0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x01021997, 0x5346414f, 0xc36400, 0x65735546,
  ].includes(type >>> 0)
}

function checkPath(folder: string): void {
  const issue = pathIssue(folder)
  if (issue) throw new Error(t(`settings.agentInstall.${issue}`))
}

async function checkVolume(folder: string, check: typeof localVolume): Promise<void> {
  const local = await check(folder).catch(() => null)
  if (local === null) throw new Error(t('settings.agentInstall.unknown'))
  if (!local) throw new Error(t('settings.agentInstall.network'))
}

/** Use a dedicated subfolder. Cleanup and uninstall must never adopt an existing user directory. */
export async function prepareInstallLocation(
  selected: string,
  check = localVolume,
): Promise<string> {
  checkPath(selected)
  if (process.platform === 'win32') await checkVolume(selected, check)
  try {
    let parent = path.resolve(selected)
    while (
      !(await stat(parent).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' || parent === path.dirname(parent)) throw error
        return null
      }))
    )
      parent = path.dirname(parent)
    const resolved = await realpath(parent)
    checkPath(resolved)
    if (process.platform !== 'win32' || path.parse(selected).root !== path.parse(resolved).root) {
      await checkVolume(resolved, check)
    }
    const folder = path.join(resolved, path.relative(parent, selected))
    const root =
      path.basename(folder) === INSTALL_FOLDER ? folder : path.join(folder, INSTALL_FOLDER)
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (path.relative(root, await realpath(root)) !== '')
      throw new Error(t('settings.agentInstall.occupied'))
    if (!(await ownsInstallRoot(root))) {
      if ((await readdir(root)).length) throw new Error(t('settings.agentInstall.occupied'))
      await writeFile(path.join(root, ROOT_MARKER), INSTALL_FOLDER, { flag: 'wx' })
    }
    const probe = await mkdtemp(path.join(root, '.write-'))
    await rmdir(probe)
    return root
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code)
      throw new Error(t('settings.agentInstall.write'), { cause: error })
    throw error
  }
}
