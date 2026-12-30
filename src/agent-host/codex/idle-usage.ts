import type { Platform } from '@shared/platform'
import { descendantsOf, isProcess, type ProcessId } from '../process-tree'
import { listUsage, type UsageRow } from '../shortage/usage'

const SERVER_LIMIT_BYTES = 600 * 1024 * 1024

// Several accounts can become idle together. Share the in-flight listing (especially Windows
// CIM), but never keep a snapshot of command lines once the check has finished.
let listing: Promise<UsageRow[]> | undefined

function snapshot(platform: Platform): Promise<UsageRow[]> {
  listing ??= listUsage(platform).finally(() => {
    listing = undefined
  })
  return listing
}

function program(file: string, platform: Platform): string {
  const name = file.replace(/^.*[\\/]/, '')
  return platform === 'win32' ? name.toLowerCase().replace(/\.(exe|cmd|bat)$/, '') : name
}

function matchesServer(row: UsageRow, commands: ReadonlySet<string>, platform: Platform): boolean {
  const [first = '', second = ''] = row.argv
  const name = program(first, platform)
  if (commands.has(name) || (row.exe && commands.has(program(row.exe, platform)))) return true
  if (!commands.has('npx')) return false
  // npm can change its process title to "npm exec …". On Windows the batch file runs
  // node.exe with npx-cli.js, which remains below cmd.exe in the same process tree.
  return (
    (name === 'node' && program(second, platform) === 'npx-cli.js') ||
    (name === 'npm' && second === 'exec') ||
    /^npm exec(?: |$)/.test(first)
  )
}

/** Called only after the account has passed the host and thread idle checks. */
export async function hasIdleResources(
  platform: Platform,
  run: ProcessId,
  commands: ReadonlySet<string>,
  list = snapshot,
): Promise<boolean> {
  const rows = await list(platform).catch(() => null)
  // Without a process listing rely on the idle checks alone. A known reused pid is different.
  const root = rows?.find((row) => row.pid === run.pid)
  if (!rows || !root || !root.startedAt) return true
  if (!isProcess(root, run)) return false

  // The npm distribution launches the native app-server via Node and sometimes cmd.exe.
  // Neither launcher is a leftover, even when a configured MCP also runs through Node.
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const children = (parent: UsageRow) =>
    descendantsOf(rows, parent.pid).map((child) => byPid.get(child.pid)!)
  const native = (row: UsageRow) =>
    program(row.exe ?? row.argv[0] ?? '', platform) === 'codex' && row.argv.includes('app-server')
  const server = native(root) ? root : (children(root).find(native) ?? root)
  if (server.memory > SERVER_LIMIT_BYTES) return true
  if (commands.size === 0) return false
  const names = new Set([...commands].map((command) => program(command, platform)))
  return children(server).some((row) => matchesServer(row, names, platform))
}
