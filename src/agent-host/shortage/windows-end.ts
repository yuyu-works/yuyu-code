// Ends processes on Windows. The listing a row came from can be half a minute old there, so each
// process is looked up by pid and start time once more in the same run that ends it, and its handle
// stays open meanwhile, which keeps Windows from giving its pid to another process.

import path from 'node:path'
import { START_SLACK_MS, runTool, type ProcessId } from '../process-tree'
import { FILETIME_EPOCH_MS } from './usage'

/** PowerShell's start alone takes many seconds on a loaded machine. */
const TIMEOUT_MS = 90_000

/**
 * Ends the processes that still run: with `force` together with everything they started, else by
 * asking their windows to close.
 */
export async function endOnWindows(
  processes: readonly ProcessId[],
  { force }: { force: boolean },
  run: typeof runTool = runTool,
): Promise<void> {
  if (processes.length === 0) return
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  await run(
    path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(endScript(processes, force), 'utf16le').toString('base64'),
    ],
    TIMEOUT_MS,
  )
}

export function endScript(processes: readonly ProcessId[], force: boolean): string {
  const wanted = processes.map(({ pid, startedAt }) => {
    const ticks = BigInt(Math.round(startedAt) + FILETIME_EPOCH_MS) * 10_000n
    return `'${Math.trunc(pid)}:${ticks}'`
  })
  return `
$ProgressPreference = 'SilentlyContinue'
$held = @{}
function Hold([int]$id, [long]$start) {
  if ($held.ContainsKey($id)) { return $false }
  try {
    $process = Get-Process -Id $id -ErrorAction Stop
    $null = $process.Handle
    $at = $process.StartTime.ToFileTimeUtc()
  } catch { return $false }
  if ([Math]::Abs($at - $start) -gt ${START_SLACK_MS * 10_000}) { return $false }
  $held[$id] = @{ Process = $process; Start = $at }
  return $true
}
foreach ($item in @(${wanted.join(', ')})) {
  $id, $start = $item -split ':'
  $null = Hold ([int]$id) ([long]$start)
}
${
  force
    ? `# What they started since, a child being younger than its parent.
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)
do {
  $more = $false
  foreach ($one in $all) {
    $parent = $held[[int]$one.ParentProcessId]
    if (-not $parent -or -not $one.CreationDate) { continue }
    $start = $one.CreationDate.ToFileTimeUtc()
    if ($start -ge $parent.Start -and (Hold ([int]$one.ProcessId) $start)) { $more = $true }
  }
} while ($more)
foreach ($one in @($held.Values | Sort-Object { $_.Start })) {
  try { $one.Process.Kill() } catch {}
}`
    : `foreach ($id in @($held.Keys)) {
  & "$env:SystemRoot\\System32\\taskkill.exe" /PID $id 2>&1 | Out-Null
}`
}
exit 0`
}
