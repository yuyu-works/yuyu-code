// Every process with what it uses: its memory, what it has written to disk, whose it is and its
// program. `ps` and libproc on macOS, `/proc` on Linux, CIM on Windows. Nothing here needs rights
// the user does not have, so the figures of other users' processes are left at zero.

import { readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { mapLimit } from '../map-limit'
import { parsePsWithCommand, runTool, type ProcessRow } from '../process-tree'

export interface UsageRow extends ProcessRow {
  /** The user this host runs as owns it; null when that could not be told. */
  own: boolean | null
  /** Bytes the computer gets back once it ends, as near as the system tells. */
  memory: number
  /** Bytes it has written since it started; null when not told. */
  written: number | null
  /** Its program's file; null when not told. */
  exe: string | null
  argv: string[]
  /** A part of the system, which nobody should stop from here. */
  system: boolean
  /** macOS: the process of the app the system holds responsible for it. */
  responsible?: number
  /** Windows: the program's own description, such as "Google Chrome". */
  label?: string
}

const LIST_TIMEOUT_MS = 10_000
/** A CIM query took 22 to 34 s on a loaded Windows machine. */
const WINDOWS_LIST_TIMEOUT_MS = 90_000

export function listUsage(platform: Platform, run: typeof runTool = runTool): Promise<UsageRow[]> {
  if (platform === 'win32') return listWindows(run)
  return platform === 'linux' ? listLinux() : listMac(run)
}

// macOS

// `ps` counts only the memory in place, which under pressure leaves out what was compressed or
// swapped: a virtual machine of 6.4 GB shows as 0.7 GB. The footprint Activity Monitor shows comes
// from libproc, as do the bytes written, the program's path and the app held responsible.
const MAC_USAGE_SCRIPT = `function run(argv) {
  ObjC.import('Foundation')
  ObjC.bindFunction('proc_pid_rusage', ['int', ['int', 'int', 'void *']])
  ObjC.bindFunction('proc_pidpath', ['int', ['int', 'void *', 'uint32_t']])
  let responsible = null
  try {
    ObjC.bindFunction('responsibility_get_pid_responsible_for_pid', ['int', ['int']])
    responsible = $.responsibility_get_pid_responsible_for_pid
  } catch (error) {}
  const usage = $.NSMutableData.dataWithLength(256)
  const name = $.NSMutableData.dataWithLength(4096)
  const out = []
  for (const arg of argv) {
    const pid = Number(arg)
    if ($.proc_pid_rusage(pid, 2, usage.mutableBytes) !== 0) continue
    const length = $.proc_pidpath(pid, name.mutableBytes, 4096)
    const bytes = name.subdataWithRange($.NSMakeRange(0, Math.max(0, length)))
    const file = length > 0 ? ObjC.unwrap($.NSString.alloc.initWithDataEncoding(bytes, 4)) : ''
    out.push([
      pid,
      ObjC.unwrap(usage.base64EncodedStringWithOptions(0)).slice(0, 216),
      responsible ? responsible(pid) : 0,
      file || '',
    ].join('\\t'))
  }
  return out.join('\\n')
}`

// Where `rusage_info_v2` holds the two figures.
const FOOTPRINT_AT = 72
const WRITTEN_AT = 152

export interface MacUsage {
  memory: number
  written: number
  responsible: number | null
  exe: string | null
}

/** The script's lines: pid, the start of `rusage_info_v2` in base64, responsible pid and path. */
export function parseMacUsage(text: string): Map<number, MacUsage> {
  const found = new Map<number, MacUsage>()
  for (const line of text.split('\n')) {
    const [pid, figures, responsible, ...file] = line.split('\t')
    const bytes = Buffer.from(figures ?? '', 'base64')
    if (!pid || bytes.length < WRITTEN_AT + 8) continue
    found.set(Number(pid), {
      memory: Number(bytes.readBigUInt64LE(FOOTPRINT_AT)),
      written: Number(bytes.readBigUInt64LE(WRITTEN_AT)),
      responsible: Number(responsible) > 0 ? Number(responsible) : null,
      exe: file.join('\t') || null,
    })
  }
  return found
}

/** `ps -Aww -o pid=,ppid=,pgid=,etime=,uid=,rss=,args=`. */
export function parseMacPs(
  text: string,
  now: number,
): (ProcessRow & { uid: number; rss: number; args: string })[] {
  return parsePsWithCommand(text, now).flatMap((row) => {
    const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(row.command ?? '')
    if (!match) return []
    const { pid, ppid, pgid, startedAt } = row
    return [
      {
        pid,
        ppid,
        pgid,
        startedAt,
        uid: Number(match[1]),
        rss: Number(match[2]) * 1024,
        args: match[3]!,
      },
    ]
  })
}

const MAC_APPS = /^\/System\/(?:Cryptexes\/App\/System\/)?Applications\//
const MAC_SYSTEM = /^\/(?:System|usr\/libexec|usr\/sbin|sbin|Library\/Apple)\//

/** A part of macOS, its own apps such as Safari and Mail apart. */
export const isMacSystem = (exe: string): boolean => MAC_SYSTEM.test(exe) && !MAC_APPS.test(exe)

// Chromium browsers run a copy of their program kept outside the app, so an update can replace the
// app meanwhile; their command still names the app.
const MAC_CLONE = /\/code_sign_clone\.[^/]+\//

/** The program's file: what libproc says, or what its command begins with. */
export function macProgram(file: string | null, args: string): string | null {
  const named = args.startsWith('/') ? args : null
  return file !== null && !(named && MAC_CLONE.test(file)) ? file : named
}

async function listMac(run: typeof runTool): Promise<UsageRow[]> {
  const text = await run(
    '/bin/ps',
    ['-Aww', '-o', 'pid=,ppid=,pgid=,etime=,uid=,rss=,args='],
    LIST_TIMEOUT_MS,
    { ...process.env, LC_ALL: 'C' },
  )
  const rows = parseMacPs(text, Date.now())
  const uid = process.getuid?.()
  const own = rows.filter((row) => row.uid === uid).map((row) => String(row.pid))
  // Without libproc's figures `ps`'s still tell which process is large.
  const usage = await run(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', MAC_USAGE_SCRIPT, ...own],
    LIST_TIMEOUT_MS,
  ).then(parseMacUsage, () => new Map<number, MacUsage>())
  return rows.map(({ uid: owner, rss, args, ...row }) => {
    const figures = usage.get(row.pid)
    const argv = args.split(/\s+/).filter(Boolean)
    const exe = macProgram(figures?.exe ?? null, args)
    return {
      ...row,
      own: owner === uid,
      memory: figures?.memory ?? rss,
      written: figures?.written ?? null,
      exe,
      argv,
      system: exe !== null && isMacSystem(exe),
      ...(figures?.responsible ? { responsible: figures.responsible } : {}),
    }
  })
}

// Linux

/** `/proc/<pid>/stat`: the fields after the program's name, which may hold spaces and brackets. */
export function parseProcStat(
  text: string,
): { ppid: number; pgid: number; startTicks: number } | null {
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ')
  const [ppid, pgid, startTicks] = [Number(fields[1]), Number(fields[2]), Number(fields[19])]
  if (![ppid, pgid, startTicks].every(Number.isFinite)) return null
  return { ppid, pgid, startTicks }
}

/**
 * `/proc/<pid>/status`: its user, and its own memory with what was swapped out. The files it maps
 * are left out, since the processes of one app share them.
 */
export function parseProcStatus(text: string): { uid: number; memory: number } | null {
  const field = (name: string): number =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
  const uid = /^Uid:\s+(\d+)/m.exec(text)
  if (!uid) return null
  const kilobytes = field('RssAnon') + field('RssShmem') + field('VmSwap')
  return { uid: Number(uid[1]), memory: kilobytes * 1024 }
}

/** Services, and what draws the desktop, by the slice systemd runs them in. */
export function isLinuxSystem(cgroup: string): boolean {
  return /\/(?:system\.slice|session\.slice|init\.scope)(?:\/|$)/m.test(cgroup)
}

/** The same without systemd, by name. */
const LINUX_DESKTOP =
  /^(?:systemd|dbus-.*|gnome-shell|gnome-session.*|plasmashell|kwin.*|startplasma.*|xfce4-session|cinnamon|mutter|sway|hyprland|i3|Xorg|Xwayland|pipewire.*|wireplumber|pulseaudio|dockerd|containerd.*)$/i

/** What opens the apps on a desktop, also when a person restarted it by hand. */
export const isDesktopShell = (exe: string | null): boolean =>
  /(?:^|[\\/])(?:explorer\.exe|gnome-shell|plasmashell|cinnamon|xfce4-session|mutter|sway|hyprland|i3)$/i.test(
    exe ?? '',
  )

/** Whether a Linux computer shows a desktop, whose apps may hold unsaved work. */
export async function hasLinuxDesktop(): Promise<boolean> {
  const names = (folder: string): Promise<string[]> => readdir(folder).catch(() => [])
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`
  const [x11, wayland] = await Promise.all([names('/tmp/.X11-unix'), names(runtime)])
  return x11.length > 0 || wayland.some((name) => name.startsWith('wayland-'))
}

/** Every Linux Node.js runs on counts process times in hundredths of a second. */
const TICKS_PER_SECOND = 100
const READS_AT_ONCE = 32

async function listLinux(): Promise<UsageRow[]> {
  const uid = process.getuid?.()
  const boot = /^btime (\d+)/m.exec(await readFile('/proc/stat', 'utf8'))
  if (!boot) throw new Error('/proc/stat has no btime')
  // What runs in the host's own service was started by it, also where that is a service of the system.
  const ownCgroup = await readFile('/proc/self/cgroup', 'utf8').catch(() => null)
  const bootAt = Number(boot[1]) * 1000
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name))
  const rows = await mapLimit(pids, READS_AT_ONCE, async (pid): Promise<UsageRow | null> => {
    const read = (name: string): Promise<string | null> =>
      readFile(`/proc/${pid}/${name}`, 'utf8').catch(() => null)
    const [stat, status] = await Promise.all([read('stat'), read('status')])
    const process = stat ? parseProcStat(stat) : null
    const usage = status ? parseProcStatus(status) : null
    if (!process || !usage) return null
    const row = {
      pid: Number(pid),
      ppid: process.ppid,
      pgid: process.pgid,
      startedAt: bootAt + (process.startTicks / TICKS_PER_SECOND) * 1000,
    }
    const none = { memory: 0, written: null, exe: null, argv: [], system: true }
    if (usage.uid !== uid) return { ...row, own: false, ...none }
    const [command, io, cgroup, exe] = await Promise.all([
      read('cmdline'),
      read('io'),
      read('cgroup'),
      readlink(`/proc/${pid}/exe`).catch(() => null),
    ])
    const written = /^write_bytes: (\d+)/m.exec(io ?? '')
    return {
      ...row,
      own: true,
      memory: usage.memory,
      written: written ? Number(written[1]) : null,
      exe,
      argv: (command ?? '').split('\0').filter(Boolean),
      system:
        (cgroup !== null && cgroup !== ownCgroup && isLinuxSystem(cgroup)) ||
        LINUX_DESKTOP.test(path.posix.basename(exe ?? '')),
    }
  })
  return rows.filter((row) => row !== null)
}

// Windows

// Whose a process is takes a call of its own each, so only the largest are asked about; the others
// stay unknown, which never counts as the user's. Private bytes are what ending it gives back.
const WINDOWS_OWNERS = 60
const WINDOWS_USAGE_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = (Get-Process -Id $PID).SessionId
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,SessionId,Name,PrivatePageCount,WriteTransferCount,ExecutablePath,CommandLine)
$owners = @{}; $labels = @{}
$all | Where-Object { $_.SessionId -eq $session } | Sort-Object PrivatePageCount -Descending | Select-Object -First ${WINDOWS_OWNERS} | ForEach-Object {
  $sid = (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid
  if ($sid) { $owners[$_.ProcessId] = if ($sid -eq $me) { '1' } else { '0' } }
  if ($_.ExecutablePath) { $labels[$_.ProcessId] = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($_.ExecutablePath).FileDescription }
}
$all | ForEach-Object {
  $start = if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }
  $fields = $_.ProcessId, $_.ParentProcessId, $start, $owners[$_.ProcessId], $_.PrivatePageCount, $_.WriteTransferCount, $_.ExecutablePath, $labels[$_.ProcessId], $_.Name, $_.CommandLine
  ($fields | ForEach-Object { "$_" -replace '[\\r\\n\\t]+', ' ' }) -join "\`t"
}`

// Windows file times count 100 ns intervals from 1601.
export const FILETIME_EPOCH_MS = 11_644_473_600_000

/** Splits a Windows command line at its spaces, those inside double quotes apart. */
function windowsArgv(command: string): string[] {
  return (command.match(/(?:"[^"]*"|[^\s"])+/g) ?? []).map((word) => word.replaceAll('"', ''))
}

export function parseWindowsUsage(text: string, systemRoot: string): UsageRow[] {
  const root = `${path.win32.resolve(systemRoot).toLowerCase()}\\`
  return text.split(/\r?\n/).flatMap((line): UsageRow[] => {
    const fields = line.split('\t')
    if (fields.length < 10) return []
    const [pid, ppid, start, owner, memory, written, exe, label, name, ...command] = fields
    if (!/^\d+$/.test(pid!) || !/^\d+$/.test(ppid!)) return []
    const fileTime = Number(start)
    const argv = windowsArgv(command.join(' '))
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        pgid: Number(pid),
        startedAt: fileTime > 0 ? Math.round(fileTime / 10_000) - FILETIME_EPOCH_MS : 0,
        own: owner === '1' ? true : owner === '0' ? false : null,
        memory: Number(memory) || 0,
        written: written ? Number(written) : null,
        exe: exe || null,
        argv: argv.length > 0 || !name ? argv : [name],
        // Windows hides the path of a protected process, so one without a path is the system's.
        system: !exe || path.win32.normalize(exe).toLowerCase().startsWith(root),
        ...(label?.trim() ? { label: label.trim() } : {}),
      },
    ]
  })
}

async function listWindows(run: typeof runTool): Promise<UsageRow[]> {
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const text = await run(
    path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(WINDOWS_USAGE_SCRIPT, 'utf16le').toString('base64'),
    ],
    WINDOWS_LIST_TIMEOUT_MS,
  )
  return parseWindowsUsage(text, root)
}
