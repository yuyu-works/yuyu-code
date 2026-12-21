// Linux kernel namespace sandbox launcher and capability probe for isolated team executions.
//
// Enforces kernel-level isolation via Linux namespaces (`mount`, `pid`, `net`, `ipc`, `uts`, plus
// `user` when unprivileged):
// - Allowlisted minimal root filesystem via `pivot_root` (or `bwrap` when unprivileged userns is
//   restricted by AppArmor and bubblewrap is installed).
// - Host `$HOME`, personal memory, personal skills, other worktrees, and host sockets do not exist
//   inside the sandbox mount namespace.
// - Isolated worktree mounted at `/workspace` (read-only when `workspaceAccess === 'read_only'`,
//   read-write when `workspaceAccess === 'isolated_worktree_rw'`).
// - Approved plain-text team skills mounted read-only at `/team-skills`.
// - Private network namespace (`--net`) with zero external/LAN/host-loopback routes; optional
//   in-sandbox loopback-to-UDS shim forwards strictly to `/run/yuyu-egress/api.sock`.
// - Privilege drop (`setpriv --no-new-privs` + zero capabilities + unprivileged uid/gid when root).
// - Atomic process-tree termination: killing PID 1 of the PID namespace triggers the kernel's
//   `zap_pid_ns_processes`, immediately killing every descendant including detached `setsid` orphans.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { TeamSandboxBackend } from '@shared/team-isolation'
import { killSurvivors, processControl, terminateTrees, type ProcessControl } from '../process-tree'
import {
  assertSanitizedTeamEnv,
  SANDBOX_EGRESS_DIR,
  SANDBOX_EGRESS_SOCK,
  SANDBOX_HOME_DIR,
  SANDBOX_RUNTIME_DIR,
  SANDBOX_SKILLS_DIR,
  SANDBOX_WORKSPACE_DIR,
  type VerifyTeamEnvContext,
} from './env-sanitizer'

export const EGRESS_PORT_PLACEHOLDER = '__YUYU_EGRESS_PORT__'
const SANDBOX_ENTRY_FILENAME = 'sandbox-entry.mjs'
const NOBODY_UID = 65534
const NOBODY_GID = 65534
const PROBE_TIMEOUT_MS = 10_000

export interface LinuxSandboxProbeResult {
  available: boolean
  backend: TeamSandboxBackend
  reason: string | null
  unsharePath: string | null
  bwrapPath: string | null
  setprivPath: string | null
  ipPath: string | null
  runningAsRoot: boolean
}

/**
 * In-sandbox PID-1 entrypoint script (mounted read-only at `/sandbox-runtime/sandbox-entry.mjs`).
 *
 * When `YUYU_TEAM_EGRESS_SOCK` is set, starts a local TCP forwarder inside the sandbox's private
 * network namespace (`127.0.0.1:0` -> `/run/yuyu-egress/api.sock`) and substitutes the bound port
 * into `KETTU_MODEL_PROVIDERS` / `YUYU_TEAM_PROVIDER_BASE_URL` before spawning the adapter.
 * Holds zero host credentials; all auth and allowlisting remain on the host bridge.
 */
const SANDBOX_ENTRY_SCRIPT = `import { spawn } from 'node:child_process'
import net from 'node:net'

const placeholder = ${JSON.stringify(EGRESS_PORT_PLACEHOLDER)}
const argv = process.argv.slice(2)
if (argv.length === 0) {
  process.stderr.write('sandbox-entry: missing command\\n')
  process.exit(2)
}

const command = argv[0]
const args = argv.slice(1)
const sockPath = process.env.YUYU_TEAM_EGRESS_SOCK || ''

async function startLoopbackForwarder(targetSock) {
  const sockets = new Set()
  const server = net.createServer((client) => {
    sockets.add(client)
    const upstream = net.createConnection({ path: targetSock })
    sockets.add(upstream)
    client.pipe(upstream)
    upstream.pipe(client)
    const teardown = () => {
      sockets.delete(client)
      sockets.delete(upstream)
      if (!client.destroyed) client.destroy()
      if (!upstream.destroyed) upstream.destroy()
    }
    client.on('error', teardown)
    upstream.on('error', teardown)
    client.on('close', teardown)
    upstream.on('close', teardown)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    port,
    close() {
      for (const s of sockets) s.destroy()
      sockets.clear()
      try {
        server.close()
      } catch {}
    },
  }
}

let forwarder = null
try {
  const childEnv = { ...process.env }
  delete childEnv.YUYU_TEAM_EGRESS_SOCK
  if (sockPath) {
    forwarder = await startLoopbackForwarder(sockPath)
    const portStr = String(forwarder.port)
    if (typeof childEnv.KETTU_MODEL_PROVIDERS === 'string') {
      childEnv.KETTU_MODEL_PROVIDERS = childEnv.KETTU_MODEL_PROVIDERS.replaceAll(
        placeholder,
        portStr,
      )
    }
  }

  const child = spawn(command, args, {
    cwd: process.cwd(),
    env: childEnv,
    stdio: 'inherit',
  })

  const forwardSignal = (sig) => {
    try {
      child.kill(sig)
    } catch {}
  }
  process.on('SIGTERM', () => forwardSignal('SIGTERM'))
  process.on('SIGINT', () => forwardSignal('SIGINT'))

  child.on('error', (error) => {
    process.stderr.write('sandbox-entry spawn error: ' + error.message + '\\n')
    forwarder?.close()
    process.exit(127)
  })
  child.on('exit', (code, signal) => {
    forwarder?.close()
    if (signal) process.exit(128)
    process.exit(code ?? 0)
  })
} catch (error) {
  process.stderr.write(
    'sandbox-entry failed: ' + (error instanceof Error ? error.message : String(error)) + '\\n',
  )
  forwarder?.close()
  process.exit(1)
}
`

/**
 * POSIX sh bootstrap executed inside the fresh Linux mount+pid+net+ipc+uts namespace created by
 * `unshare`. All host paths arrive via positional arguments (never interpolated into shell code).
 *
 * Positional arguments:
 * $1  newroot tmpfs mountpoint
 * $2  workspace host path
 * $3  workspaceMode ('ro' | 'rw')
 * $4  skills host path
 * $5  sandboxHome host path
 * $6  sandboxTmp host path
 * $7  runtime host path (mounted ro at /sandbox-runtime)
 * $8  egress host dir (empty string if network disabled)
 * $9  ip binary path (empty string if unavailable)
 * $10 setpriv binary path
 * $11 dropToNobody ('1' when host is root, '0' inside unprivileged userns)
 * $12 node binary path inside pivoted root
 * $13.. command and args executed by sandbox-entry.mjs
 */
const UNSHARE_BOOTSTRAP_SH = `set -eu
umask 022
ORIG_PATH="$PATH"
PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PATH
NEWROOT="$1"
WORK="$2"
WORK_MODE="$3"
SKILLS="$4"
SB_HOME="$5"
SB_TMP="$6"
RUNTIME="$7"
EGRESS="$8"
IP_BIN="$9"
shift 9
SETPRIV_BIN="$1"
DROP_NOBODY="$2"
NODE_BIN="$3"
shift 3

remount_ro() {
  mount -o remount,ro,bind "$1" 2>/dev/null || mount -o remount,ro,bind,nosuid,nodev "$1"
}

mount --make-rprivate /
mount -t tmpfs -o mode=755,nosuid,nodev tmpfs "$NEWROOT"
mkdir -p "$NEWROOT/usr" "$NEWROOT/etc" "$NEWROOT/dev" "$NEWROOT/proc" "$NEWROOT/tmp" \
  "$NEWROOT${SANDBOX_WORKSPACE_DIR}" "$NEWROOT${SANDBOX_SKILLS_DIR}" \
  "$NEWROOT${SANDBOX_HOME_DIR}" "$NEWROOT${SANDBOX_RUNTIME_DIR}" "$NEWROOT/oldroot"
chmod 0755 "$NEWROOT/usr" "$NEWROOT/etc" "$NEWROOT/dev" "$NEWROOT/proc" \
  "$NEWROOT${SANDBOX_WORKSPACE_DIR}" "$NEWROOT${SANDBOX_SKILLS_DIR}" \
  "$NEWROOT${SANDBOX_HOME_DIR}" "$NEWROOT${SANDBOX_RUNTIME_DIR}"

mount --rbind /usr "$NEWROOT/usr"
remount_ro "$NEWROOT/usr"

for d in bin sbin lib lib64; do
  if [ -L "/$d" ]; then
    ln -s "$(readlink "/$d")" "$NEWROOT/$d"
  elif [ -d "/$d" ]; then
    mkdir -p "$NEWROOT/$d"
    mount --rbind "/$d" "$NEWROOT/$d"
    remount_ro "$NEWROOT/$d"
  fi
done

for f in ld.so.cache ld.so.conf nsswitch.conf; do
  if [ -e "/etc/$f" ]; then
    touch "$NEWROOT/etc/$f"
    mount --bind "/etc/$f" "$NEWROOT/etc/$f"
    remount_ro "$NEWROOT/etc/$f"
  fi
done

printf '127.0.0.1 localhost\n::1 localhost\n' > "$NEWROOT/etc/hosts"
printf 'root:x:0:0::/:/sbin/nologin\nnobody:x:${NOBODY_UID}:${NOBODY_GID}::${SANDBOX_HOME_DIR}:/bin/sh\n' > "$NEWROOT/etc/passwd"
printf 'root:x:0:\nnogroup:x:${NOBODY_GID}:\n' > "$NEWROOT/etc/group"
chmod 0444 "$NEWROOT/etc/hosts" "$NEWROOT/etc/passwd" "$NEWROOT/etc/group"

if [ -d /etc/ssl ]; then
  mkdir -p "$NEWROOT/etc/ssl"
  mount --rbind /etc/ssl "$NEWROOT/etc/ssl"
  remount_ro "$NEWROOT/etc/ssl"
fi

for dev in null zero random urandom full tty; do
  if [ -e "/dev/$dev" ]; then
    touch "$NEWROOT/dev/$dev"
    mount --bind "/dev/$dev" "$NEWROOT/dev/$dev"
  fi
done
ln -s /proc/self/fd "$NEWROOT/dev/fd"
ln -s /proc/self/fd/0 "$NEWROOT/dev/stdin"
ln -s /proc/self/fd/1 "$NEWROOT/dev/stdout"
ln -s /proc/self/fd/2 "$NEWROOT/dev/stderr"

mount --bind "$WORK" "$NEWROOT${SANDBOX_WORKSPACE_DIR}"
if [ "$WORK_MODE" = "ro" ]; then
  remount_ro "$NEWROOT${SANDBOX_WORKSPACE_DIR}"
fi

mount --bind "$SKILLS" "$NEWROOT${SANDBOX_SKILLS_DIR}"
remount_ro "$NEWROOT${SANDBOX_SKILLS_DIR}"

mount --bind "$SB_HOME" "$NEWROOT${SANDBOX_HOME_DIR}"
mount --bind "$SB_TMP" "$NEWROOT/tmp"

mount --bind "$RUNTIME" "$NEWROOT${SANDBOX_RUNTIME_DIR}"
remount_ro "$NEWROOT${SANDBOX_RUNTIME_DIR}"

if [ -n "$EGRESS" ]; then
  mkdir -p "$NEWROOT${SANDBOX_EGRESS_DIR}"
  chmod 0755 "$NEWROOT/run" "$NEWROOT${SANDBOX_EGRESS_DIR}"
  mount --bind "$EGRESS" "$NEWROOT${SANDBOX_EGRESS_DIR}"
fi

cd "$NEWROOT"
pivot_root . oldroot
mount -t proc -o nosuid,nodev,noexec proc /proc
umount -l /oldroot
rmdir /oldroot

if [ -n "$EGRESS" ] && [ -n "$IP_BIN" ] && [ -x "$IP_BIN" ]; then
  "$IP_BIN" link set lo up
fi

PATH="$ORIG_PATH"
export PATH
cd "${SANDBOX_WORKSPACE_DIR}"
if [ "$DROP_NOBODY" = "1" ]; then
  exec "$SETPRIV_BIN" --reuid=${NOBODY_UID} --regid=${NOBODY_GID} --clear-groups \
    --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
    "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
else
  exec "$SETPRIV_BIN" --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
    "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
fi
`

function execCheck(
  file: string,
  args: readonly string[],
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, [...args], { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' })
      } else {
        resolve({ ok: false, stdout: stdout ?? '', stderr: stderr ?? error.message })
      }
    })
  })
}

async function whichBinary(names: readonly string[]): Promise<string | null> {
  for (const name of names) {
    const res = await execCheck('/usr/bin/env', ['which', name], 3_000)
    const found = res.stdout.trim().split(/\r?\n/)[0]?.trim()
    if (res.ok && found && found.startsWith('/')) return found
  }
  return null
}

let cachedProbe: LinuxSandboxProbeResult | null = null

/**
 * Probes the current host to verify whether kernel-enforced Linux namespace isolation is usable.
 * Never assumes availability without actually testing namespace creation.
 */
export async function probeLinuxSandbox(options?: {
  platform?: Platform
  bypassCache?: boolean
}): Promise<LinuxSandboxProbeResult> {
  const platform = options?.platform ?? (process.platform as Platform)
  if (platform !== 'linux') {
    return {
      available: false,
      backend: 'none',
      reason: `Linux namespace sandbox is unavailable on platform "${platform}".`,
      unsharePath: null,
      bwrapPath: null,
      setprivPath: null,
      ipPath: null,
      runningAsRoot: false,
    }
  }
  if (cachedProbe && !options?.bypassCache) return cachedProbe

  const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const [unsharePath, bwrapPath, setprivPath, ipPath] = await Promise.all([
    whichBinary(['unshare']),
    whichBinary(['bwrap']),
    whichBinary(['setpriv']),
    whichBinary(['ip']),
  ])

  // Prefer unshare when running as root (or when unprivileged userns is permitted), and check
  // bwrap first for non-root Ubuntu 24.04 desktops where AppArmor allows bwrap's userns profile.
  const tryBwrap = async (): Promise<LinuxSandboxProbeResult | null> => {
    if (!bwrapPath) return null
    const test = await execCheck(bwrapPath, [
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--ro-bind',
      '/usr',
      '/usr',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '/bin/sh',
      '-c',
      'echo bwrap-probe-ok',
    ])
    if (!test.ok || !test.stdout.includes('bwrap-probe-ok')) return null
    return {
      available: true,
      backend: 'linux-bwrap',
      reason: null,
      unsharePath,
      bwrapPath,
      setprivPath,
      ipPath,
      runningAsRoot,
    }
  }

  const tryUnshare = async (): Promise<LinuxSandboxProbeResult | null> => {
    if (!unsharePath || !setprivPath) return null
    const args = runningAsRoot
      ? ['--mount', '--pid', '--fork', '--net', '--ipc', '--uts', '--kill-child=SIGKILL']
      : [
          '--user',
          '--map-root-user',
          '--mount',
          '--pid',
          '--fork',
          '--net',
          '--ipc',
          '--uts',
          '--kill-child=SIGKILL',
        ]
    const test = await execCheck(unsharePath, [...args, '/bin/sh', '-c', 'echo unshare-probe-ok'])
    if (!test.ok || !test.stdout.includes('unshare-probe-ok')) return null
    return {
      available: true,
      backend: 'linux-unshare',
      reason: null,
      unsharePath,
      bwrapPath,
      setprivPath,
      ipPath,
      runningAsRoot,
    }
  }

  const found = runningAsRoot
    ? ((await tryUnshare()) ?? (await tryBwrap()))
    : ((await tryBwrap()) ?? (await tryUnshare()))

  const result: LinuxSandboxProbeResult = found ?? {
    available: false,
    backend: 'none',
    reason: runningAsRoot
      ? 'Neither unshare+setpriv nor bwrap succeeded on this Linux host.'
      : 'Unprivileged Linux namespaces are restricted (e.g. AppArmor) and bwrap is not installed.',
    unsharePath,
    bwrapPath,
    setprivPath,
    ipPath,
    runningAsRoot,
  }
  if (!options?.bypassCache) cachedProbe = result
  return result
}

export function resetLinuxSandboxProbeCache(): void {
  cachedProbe = null
}

/** Recursively chowns a newly created isolated directory to nobody (65534:65534) when host is root. */
async function chownTreeToNobody(targetPath: string): Promise<void> {
  const res = await execCheck('chown', ['-R', `${NOBODY_UID}:${NOBODY_GID}`, targetPath], 30_000)
  if (!res.ok) {
    throw new Error(`Failed to drop directory ownership to unprivileged uid: ${res.stderr.trim()}`)
  }
}

export interface LinuxSandboxSpawnParams {
  probe: LinuxSandboxProbeResult
  /** Per-run host directory (`mode 0700`) holding ephemeral sandbox mountpoints. */
  runDir: string
  /** Isolated worktree directory mounted at `/workspace`. */
  workspacePath: string
  workspaceReadOnly: boolean
  /** Read-only staged approved team skills directory mounted at `/team-skills`. */
  skillsPath: string
  /** Read-only runtime directory mounted at `/sandbox-runtime`. */
  runtimeDir: string
  /** Host directory holding `api.sock` when allowlisted egress is enabled; null when offline. */
  egressDir: string | null
  /** Absolute path to the Node.js binary accessible inside the pivoted `/usr` root. */
  nodeBinaryPath?: string
  /** Command and arguments to execute inside the sandbox (must live under `/usr` or `/sandbox-runtime`). */
  command: string
  args: readonly string[]
  /** Already-sanitized allowlisted environment (re-verified right before spawn). */
  env: Record<string, string>
  /** Host paths and secrets that must never appear in the final sandbox environment. */
  verifyEnvContext?: VerifyTeamEnvContext
  onStderr?: (chunk: string) => void
}

export interface LinuxSandboxProcess {
  readonly backend: Exclude<TeamSandboxBackend, 'none'>
  readonly child: ChildProcess
  readonly pid: number
  readonly startedAt: number
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  readonly hasExited: boolean
  /**
   * Immediately terminates the entire PID namespace process tree (including detached `setsid`
   * orphans) and verifies no recorded processes survive.
   */
  killTree(): Promise<{ verifiedDead: boolean; survivingPids: number[] }>
}

/**
 * Spawns a process inside a verified Linux namespace sandbox (`unshare` + `pivot_root` or `bwrap`).
 * Re-verifies the final sanitized environment right before spawning and never falls back to an
 * unisolated process.
 */
export async function spawnInLinuxSandbox(
  params: LinuxSandboxSpawnParams,
): Promise<LinuxSandboxProcess> {
  if (!params.probe.available || params.probe.backend === 'none') {
    throw new Error(params.probe.reason ?? 'Linux sandbox backend is unavailable.')
  }

  const nodeBin = params.nodeBinaryPath ?? process.execPath
  if (!nodeBin.startsWith('/usr/') && !nodeBin.startsWith('/bin/')) {
    throw new Error(
      `Node runtime "${nodeBin}" is outside read-only system roots (/usr, /bin) and cannot be mounted safely into the team sandbox.`,
    )
  }

  const finalEnv: Record<string, string> = {
    ...params.env,
    ...(params.egressDir ? { YUYU_TEAM_EGRESS_SOCK: SANDBOX_EGRESS_SOCK } : {}),
  }
  assertSanitizedTeamEnv(finalEnv, params.verifyEnvContext)

  const newRootDir = path.join(params.runDir, 'newroot')
  const sandboxHomeDir = path.join(params.runDir, 'sandbox-home')
  const sandboxPiDir = path.join(sandboxHomeDir, '.pi', 'agent')
  const sandboxTmpDir = path.join(params.runDir, 'sandbox-tmp')

  await Promise.all([
    mkdir(newRootDir, { recursive: true, mode: 0o755 }),
    mkdir(sandboxPiDir, { recursive: true, mode: 0o755 }),
    mkdir(sandboxTmpDir, { recursive: true, mode: 0o755 }),
    mkdir(params.runtimeDir, { recursive: true, mode: 0o755 }),
  ])

  const entryFile = path.join(params.runtimeDir, SANDBOX_ENTRY_FILENAME)
  await writeFile(entryFile, SANDBOX_ENTRY_SCRIPT, { encoding: 'utf8', mode: 0o444 })
  await chmod(entryFile, 0o444)

  if (params.probe.runningAsRoot && params.probe.backend === 'linux-unshare') {
    await chownTreeToNobody(sandboxHomeDir)
    await chownTreeToNobody(sandboxTmpDir)
    if (!params.workspaceReadOnly) {
      await chownTreeToNobody(params.workspacePath)
    }
  }

  let spawnFile: string
  let spawnArgs: string[]

  if (params.probe.backend === 'linux-unshare') {
    if (!params.probe.unsharePath || !params.probe.setprivPath) {
      throw new Error('Linux unshare backend requires unshare and setpriv binaries.')
    }
    spawnFile = params.probe.unsharePath
    const nsFlags = params.probe.runningAsRoot
      ? ['--mount', '--pid', '--fork', '--net', '--ipc', '--uts', '--kill-child=SIGKILL']
      : [
          '--user',
          '--map-root-user',
          '--mount',
          '--pid',
          '--fork',
          '--net',
          '--ipc',
          '--uts',
          '--kill-child=SIGKILL',
        ]
    spawnArgs = [
      ...nsFlags,
      '/bin/sh',
      '-c',
      UNSHARE_BOOTSTRAP_SH,
      'yuyu-team-sandbox',
      newRootDir,
      params.workspacePath,
      params.workspaceReadOnly ? 'ro' : 'rw',
      params.skillsPath,
      sandboxHomeDir,
      sandboxTmpDir,
      params.runtimeDir,
      params.egressDir ?? '',
      params.probe.ipPath ?? '',
      params.probe.setprivPath,
      params.probe.runningAsRoot ? '1' : '0',
      nodeBin,
      params.command,
      ...params.args,
    ]
  } else {
    if (!params.probe.bwrapPath) {
      throw new Error('Linux bwrap backend requires bwrap binary.')
    }
    spawnFile = params.probe.bwrapPath
    spawnArgs = [
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--clearenv',
      '--ro-bind',
      '/usr',
      '/usr',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/sbin',
      '/sbin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--ro-bind-try',
      '/etc/ld.so.cache',
      '/etc/ld.so.cache',
      '--ro-bind-try',
      '/etc/ld.so.conf',
      '/etc/ld.so.conf',
      '--ro-bind-try',
      '/etc/nsswitch.conf',
      '/etc/nsswitch.conf',
      '--ro-bind-try',
      '/etc/ssl',
      '/etc/ssl',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      params.workspaceReadOnly ? '--ro-bind' : '--bind',
      params.workspacePath,
      SANDBOX_WORKSPACE_DIR,
      '--ro-bind',
      params.skillsPath,
      SANDBOX_SKILLS_DIR,
      '--bind',
      sandboxHomeDir,
      SANDBOX_HOME_DIR,
      '--bind',
      sandboxTmpDir,
      '/tmp',
      '--ro-bind',
      params.runtimeDir,
      SANDBOX_RUNTIME_DIR,
      ...(params.egressDir ? ['--bind', params.egressDir, SANDBOX_EGRESS_DIR] : []),
      ...Object.entries(finalEnv).flatMap(([k, v]) => ['--setenv', k, v]),
      '--chdir',
      SANDBOX_WORKSPACE_DIR,
      '--',
      nodeBin,
      `${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}`,
      params.command,
      ...params.args,
    ]
  }

  const child = spawn(spawnFile, spawnArgs, {
    cwd: params.runDir,
    env: finalEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Own process group so SIGKILL reaches the wrapper and any group members atomically.
    detached: true,
    windowsHide: true,
  })
  const startedAt = Date.now()

  if (!child.pid) {
    throw new Error('Failed to spawn Linux sandbox process (no PID assigned).')
  }
  const rootPid = child.pid

  let hasExited = false
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('error', () => {
      hasExited = true
      resolve({ code: null, signal: null })
    })
    child.once('exit', (code, signal) => {
      hasExited = true
      resolve({ code, signal })
    })
  })

  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    params.onStderr?.(chunk)
  })
  child.stdin?.on('error', () => {})

  const control: ProcessControl = processControl('linux')

  const killTree = async (): Promise<{ verifiedDead: boolean; survivingPids: number[] }> => {
    // Capture host-visible descendants BEFORE killing PID 1 so we can verify every single one dies.
    const terminated = await terminateTrees(control, [{ pid: rootPid, startedAt }]).catch(
      () => null,
    )
    const trackedPids = new Set<number>([rootPid])
    if (terminated) {
      for (const member of terminated.members) trackedPids.add(member.pid)
    }

    // Immediate SIGKILL to every tracked member, the process group, and the unshare/bwrap root.
    // Killing PID 1 of the PID namespace atomically triggers kernel zap_pid_ns_processes() for
    // every process inside the namespace, including double-forked setsid orphans.
    try {
      child.stdin?.end()
    } catch {
      // Stdin may already be closed.
    }
    if (terminated) {
      killSurvivors(control, terminated)
    }
    try {
      control.kill(-rootPid, 'SIGKILL')
    } catch {
      // Process group already gone.
    }
    try {
      control.kill(rootPid, 'SIGKILL')
    } catch {
      // Root process already gone.
    }

    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 3_000))])

    // Re-check all tracked PIDs with brief polling so kernel reap finishes before verification.
    let survivingPids: number[] = []
    for (let attempt = 0; attempt < 20; attempt++) {
      survivingPids = []
      for (const pid of trackedPids) {
        try {
          control.kill(pid, 0)
          // Still exists; try SIGKILL once more in case of race.
          try {
            control.kill(pid, 'SIGKILL')
          } catch {
            // Exited between liveness probe and SIGKILL.
          }
          survivingPids.push(pid)
        } catch {
          // ESRCH: dead.
        }
      }
      if (survivingPids.length === 0) break
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }

    // Clean up temporary mountpoint dir (never touching workspace!).
    await rm(newRootDir, { recursive: true, force: true }).catch(() => {})

    return {
      verifiedDead: survivingPids.length === 0,
      survivingPids,
    }
  }

  return {
    backend: params.probe.backend,
    child,
    pid: rootPid,
    startedAt,
    exited,
    get hasExited() {
      return hasExited
    },
    killTree,
  }
}
