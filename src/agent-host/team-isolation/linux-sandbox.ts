// Linux kernel namespace sandbox launcher and capability probe for isolated team executions.
//
// Enforces kernel-level isolation via Linux namespaces (`mount`, `pid`, `net`, `ipc`, `uts`, plus
// `user` when unprivileged):
// - Allowlisted minimal root filesystem via `pivot_root` (or `bwrap` when unprivileged userns is
//   restricted by AppArmor and bubblewrap is installed).
// - Host `$HOME`, personal memory, personal skills, other worktrees, and host sockets do not exist
//   inside the sandbox mount namespace.
// - Isolated worktree mounted at `/workspace` (read-only when `workspaceAccess === 'read_only'`,
//   read-write when `workspaceAccess === 'isolated_worktree_rw'`), while `/workspace/.git` (and
//   `.git/config`, `.git/hooks`, `.git/info`) are ALWAYS mounted read-only and never chowned to
//   the sandbox user.
// - Approved plain-text team skills mounted read-only at `/team-skills`.
// - Private network namespace (`--net`) with zero external/LAN/host-loopback routes; optional
//   in-sandbox loopback-to-UDS shim forwards strictly to read-only `/run/yuyu-egress/api.sock`.
// - One-shot anonymous pipe on fd 3 delivers bootstrap credentials (`bridgeToken`,
//   `permissionNonce`) and is immediately closed; zero secrets enter `process.env` or `argv`.
// - Privilege drop (`setpriv --no-new-privs` / `bwrap --cap-drop ALL` + unprivileged uid/gid when
//   root), bounded `tmpfs` mounts with `nosuid,nodev`, `RLIMIT_NPROC`/`RLIMIT_FSIZE`/`RLIMIT_CORE`,
//   `/proc` with `hidepid=2` when supported, and seccomp-bpf syscall filtering.
// - Atomic process-tree termination: killing PID 1 of the PID namespace triggers the kernel's
//   `zap_pid_ns_processes`, immediately killing every descendant including detached `setsid` orphans.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { constants as fsConstants, lstatSync, readlinkSync } from 'node:fs'
import {
  access,
  chmod,
  lchown,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Writable } from 'node:stream'
import type { Platform } from '@shared/platform'
import type { TeamIsolationRemedy, TeamSandboxBackend } from '@shared/team-isolation'
import { killSurvivors, processControl, terminateTrees, type ProcessControl } from '../process-tree'
import {
  assertSanitizedTeamEnv,
  SANDBOX_EGRESS_DIR,
  SANDBOX_EGRESS_SOCK,
  SANDBOX_HOME_DIR,
  SANDBOX_PI_AGENT_DIR,
  SANDBOX_RUNTIME_DIR,
  SANDBOX_SKILLS_DIR,
  SANDBOX_WORKSPACE_DIR,
  type VerifyTeamEnvContext,
} from './env-sanitizer'
import { TEAM_BOOTSTRAP_FD } from './team-pi-extension'

export const EGRESS_PORT_PLACEHOLDER = '__YUYU_EGRESS_PORT__'
const SANDBOX_ENTRY_FILENAME = 'sandbox-entry.mjs'
const SECCOMP_WRAPPER_FILENAME = 'seccomp-exec.py'
const NOBODY_UID = 65534
const NOBODY_GID = 65534
const PROBE_TIMEOUT_MS = 10_000
const PROBE_TTL_MS = 60_000
const DEFAULT_ROOT_MAX_NPROC = 128
const DEFAULT_USER_MAX_NPROC = 1024
const DEFAULT_MAX_FSIZE_BYTES = 64 * 1024 * 1024
const SANDBOX_HOME_TMPFS_BYTES = 64 * 1024 * 1024
const SANDBOX_TMP_TMPFS_BYTES = 256 * 1024 * 1024

/**
 * `setpriv` options that end a process with the one that started it, as `--die-with-parent` does for
 * bwrap. The sandbox's first process needs them again after it changed its user, which clears them.
 */
const DIE_WITH_PARENT = ['--pdeathsig', 'KILL'] as const

const SYSTEM_BIN_DIRS = [
  '/usr/local/sbin',
  '/usr/local/bin',
  '/usr/sbin',
  '/usr/bin',
  '/sbin',
  '/bin',
]
const SYSTEM_NODE_DIRS = ['/usr/local/bin', '/usr/bin', '/bin']

export interface LinuxSandboxProbeResult {
  available: boolean
  backend: TeamSandboxBackend
  reason: string | null
  remedy?: TeamIsolationRemedy
  unsharePath: string | null
  bwrapPath: string | null
  setprivPath: string | null
  ipPath: string | null
  findmntPath: string | null
  pythonPath: string | null
  systemNodePath: string | null
  hasLoopbackTool: boolean
  hasSeccomp: boolean
  runningAsRoot: boolean
}

/**
 * In-sandbox PID-1 entrypoint script (mounted read-only at `/sandbox-runtime/sandbox-entry.mjs`).
 *
 * Reads bootstrap JSON (`{ providers, permissionGate, permissionNonce }`) ONCE from anonymous pipe
 * fd 3, immediately closes fd 3, optionally starts a local TCP forwarder inside the sandbox's
 * private network namespace (`127.0.0.1:0` -> `/run/yuyu-egress/api.sock`), substitutes the bound
 * port into `providers` in memory, passes the resolved JSON to the adapter via a fresh one-shot
 * anonymous pipe on fd 3, and immediately drops local references.
 * Zero secrets ever enter `process.env` (`/proc/<pid>/environ`) or `argv`.
 */
const SANDBOX_ENTRY_SCRIPT = `import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'

const placeholder = ${JSON.stringify(EGRESS_PORT_PLACEHOLDER)}
const bootstrapFd = ${TEAM_BOOTSTRAP_FD}
const argv = process.argv.slice(2)
if (argv.length === 0) {
  process.stderr.write('sandbox-entry: missing command\\n')
  process.exit(2)
}

const command = argv[0]
const args = argv.slice(1)
const sockPath = process.env.YUYU_TEAM_EGRESS_SOCK || ''

function readBootstrapFromFd() {
  let raw = ''
  try {
    raw = fs.readFileSync(bootstrapFd, 'utf8')
  } catch {
    raw = ''
  } finally {
    try {
      fs.closeSync(bootstrapFd)
    } catch {}
  }
  return raw
}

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
  let bootstrapRaw = readBootstrapFromFd()
  const childEnv = { ...process.env }
  delete childEnv.YUYU_TEAM_EGRESS_SOCK

  if (sockPath) {
    forwarder = await startLoopbackForwarder(sockPath)
    const portStr = String(forwarder.port)
    if (bootstrapRaw) {
      bootstrapRaw = bootstrapRaw.replaceAll(placeholder, portStr)
    }
  }

  const child = spawn(command, args, {
    cwd: process.cwd(),
    env: childEnv,
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
  })

  const childBootstrapStream = child.stdio[bootstrapFd]
  if (childBootstrapStream && typeof childBootstrapStream.end === 'function') {
    childBootstrapStream.on('error', () => {})
    childBootstrapStream.end(bootstrapRaw || '{}', 'utf8')
  }
  bootstrapRaw = ''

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
 * Minimal read-only Python launcher installed at `/sandbox-runtime/seccomp-exec.py`.
 * Applies RLIMIT_CORE=0, bounded RLIMIT_FSIZE and RLIMIT_NPROC, enforces PR_SET_NO_NEW_PRIVS,
 * installs a seccomp-bpf filter blocking dangerous cross-process / namespace / kernel syscalls
 * (ptrace, process_vm_readv/writev, kcmp, userfaultfd, bpf, keyctl, mount, unshare, setns,
 * pivot_root, chroot, io_uring_*, perf_event_open, module/kexec/reboot/swap/personality) with
 * EPERM, preserves fd 3 across execv, and execs the Node sandbox entrypoint.
 */
const SECCOMP_WRAPPER_SCRIPT = `import ctypes
import os
import platform
import resource
import struct
import sys

PR_SET_NO_NEW_PRIVS = 38
PR_SET_SECCOMP = 22
SECCOMP_MODE_FILTER = 2

BPF_LD = 0x00
BPF_W = 0x00
BPF_ABS = 0x20
BPF_JMP = 0x05
BPF_JEQ = 0x10
BPF_K = 0x00
BPF_RET = 0x06

SECCOMP_RET_ALLOW = 0x7FFF0000
SECCOMP_RET_ERRNO = 0x00050000
EPERM = 1
RET_EPERM = SECCOMP_RET_ERRNO | EPERM

AUDIT_ARCH_X86_64 = 0xC000003E
AUDIT_ARCH_AARCH64 = 0xC00000B7

BLOCKED_X86_64 = (
    101,  # ptrace
    135,  # personality
    155,  # pivot_root
    161,  # chroot
    165,  # mount
    166,  # umount2
    167,  # swapon
    168,  # swapoff
    169,  # reboot
    175,  # init_module
    176,  # delete_module
    246,  # kexec_load
    248,  # add_key
    249,  # request_key
    250,  # keyctl
    272,  # unshare
    298,  # perf_event_open
    308,  # setns
    310,  # process_vm_readv
    311,  # process_vm_writev
    312,  # kcmp
    313,  # finit_module
    320,  # kexec_file_load
    321,  # bpf
    323,  # userfaultfd
    425,  # io_uring_setup
    426,  # io_uring_enter
    427,  # io_uring_register
)

BLOCKED_AARCH64 = (
    39,   # umount2
    40,   # mount
    41,   # pivot_root
    51,   # chroot
    92,   # personality
    97,   # unshare
    104,  # kexec_load
    105,  # init_module
    106,  # delete_module
    117,  # ptrace
    142,  # reboot
    217,  # add_key
    218,  # request_key
    219,  # keyctl
    224,  # swapon
    225,  # swapoff
    241,  # perf_event_open
    268,  # setns
    270,  # process_vm_readv
    271,  # process_vm_writev
    272,  # kcmp
    273,  # finit_module
    280,  # bpf
    282,  # userfaultfd
    294,  # kexec_file_load
    425,  # io_uring_setup
    426,  # io_uring_enter
    427,  # io_uring_register
)


def clamp_rlimit(res_id, cap):
    if cap < 0:
        return
    try:
        soft, hard = resource.getrlimit(res_id)
        if hard == resource.RLIM_INFINITY or hard > cap:
            new_hard = cap
        else:
            new_hard = hard
        if soft == resource.RLIM_INFINITY or soft > new_hard:
            new_soft = new_hard
        else:
            new_soft = min(soft, new_hard)
        resource.setrlimit(res_id, (new_soft, new_hard))
    except OSError:
        pass


class SockFprog(ctypes.Structure):
    _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_void_p)]


def bpf_stmt(code, k):
    return struct.pack("HBBI", code, 0, 0, k)


def bpf_jump(code, k, jt, jf):
    return struct.pack("HBBI", code, jt, jf, k)


def install_seccomp():
    machine = platform.machine().lower()
    if machine in ("x86_64", "amd64"):
        expected_arch = AUDIT_ARCH_X86_64
        blocked = BLOCKED_X86_64
    elif machine in ("aarch64", "arm64"):
        expected_arch = AUDIT_ARCH_AARCH64
        blocked = BLOCKED_AARCH64
    else:
        return

    libc = ctypes.CDLL("libc.so.6", use_errno=True)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_NO_NEW_PRIVS) failed")

    # Program layout:
    #   [0] LD arch (offset 4)
    #   [1] JEQ expected_arch -> jt=1 (skip deny), jf=0 (next is deny)
    #   [2] RET EPERM (reject foreign compat arch)
    #   [3] LD syscall nr (offset 0)
    #   [4 .. 4+N-1] JEQ blocked[i] -> jump to deny at index 4+N+1
    #   [4+N] RET ALLOW
    #   [4+N+1] RET EPERM
    insns = [
        bpf_stmt(BPF_LD | BPF_W | BPF_ABS, 4),
        bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, expected_arch, 1, 0),
        bpf_stmt(BPF_RET | BPF_K, RET_EPERM),
        bpf_stmt(BPF_LD | BPF_W | BPF_ABS, 0),
    ]
    n = len(blocked)
    for idx, nr in enumerate(blocked):
        # Distance from instruction (4 + idx + 1) to deny instruction (4 + n + 1) is (n - idx).
        insns.append(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, nr, n - idx, 0))
    insns.append(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW))
    insns.append(bpf_stmt(BPF_RET | BPF_K, RET_EPERM))

    buf = ctypes.create_string_buffer(b"".join(insns))
    prog = SockFprog(len(insns), ctypes.addressof(buf))
    if libc.prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, ctypes.byref(prog), 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_SECCOMP) failed")


def main():
    if len(sys.argv) < 4:
        sys.stderr.write("seccomp-exec: missing arguments\\n")
        sys.exit(2)
    max_nproc = int(sys.argv[1])
    max_fsize = int(sys.argv[2])
    cmd = sys.argv[3:]

    clamp_rlimit(resource.RLIMIT_CORE, 0)
    clamp_rlimit(resource.RLIMIT_FSIZE, max_fsize)
    clamp_rlimit(resource.RLIMIT_NPROC, max_nproc)

    try:
        os.set_inheritable(${TEAM_BOOTSTRAP_FD}, True)
    except OSError:
        pass

    install_seccomp()
    os.execv(cmd[0], cmd)


if __name__ == "__main__":
    main()
`

const SYNTHETIC_HOSTS_CONTENT = '127.0.0.1 localhost\n::1 localhost\n'
const SYNTHETIC_PASSWD_CONTENT = `root:x:0:0::/:/sbin/nologin\nnobody:x:${NOBODY_UID}:${NOBODY_GID}::${SANDBOX_HOME_DIR}:/bin/sh\n`
const SYNTHETIC_GROUP_CONTENT = `root:x:0:\nnogroup:x:${NOBODY_GID}:\n`

/**
 * POSIX sh bootstrap executed inside the fresh Linux mount+pid+net+ipc+uts namespace created by
 * `unshare`. All host paths arrive via positional arguments (never interpolated into shell code).
 *
 * Positional arguments:
 * $1  newroot tmpfs mountpoint
 * $2  workspace host path
 * $3  workspaceMode ('ro' | 'rw')
 * $4  skills host path
 * $5  runtime host path (mounted ro at /sandbox-runtime)
 * $6  egress host dir (empty string if network disabled)
 * $7  ip binary path (empty string if unavailable)
 * $8  findmnt binary path (empty string if unavailable)
 * $9  setpriv binary path
 * $10 dropToNobody ('1' when host is root, '0' inside unprivileged userns)
 * $11 python binary path inside pivoted root (empty string if unavailable)
 * $12 maxNproc numeric string
 * $13 maxFsize numeric string
 * $14 node binary path inside pivoted root
 * $15.. command and args executed by sandbox-entry.mjs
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
RUNTIME="$5"
EGRESS="$6"
IP_BIN="$7"
FINDMNT_BIN="$8"
SETPRIV_BIN="$9"
shift 9
DROP_NOBODY="$1"
PYTHON_BIN="$2"
MAX_NPROC="$3"
MAX_FSIZE="$4"
NODE_BIN="$5"
shift 5

remount_ro() {
  TARGET="$1"
  if [ -n "$FINDMNT_BIN" ] && [ -x "$FINDMNT_BIN" ]; then
    "$FINDMNT_BIN" -rn -o TARGET -R "$TARGET" 2>/dev/null | while IFS= read -r MP; do
      [ -n "$MP" ] || continue
      mount -o remount,ro,bind,nosuid,nodev "$MP" 2>/dev/null || mount -o remount,ro,bind "$MP"
    done
  else
    mount -o remount,ro,bind,nosuid,nodev "$TARGET" 2>/dev/null || mount -o remount,ro,bind "$TARGET"
  fi
}

mount --make-rprivate /
mount -t tmpfs -o size=64m,mode=755,nosuid,nodev tmpfs "$NEWROOT"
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

# Always protect .git, .git/config, .git/hooks, and .git/info read-only (prevents both mutation
# and directory rename/replacement via EBUSY + EROFS even in rw/commands mode).
if [ -d "$WORK/.git" ]; then
  mount --bind "$WORK/.git" "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git"
  remount_ro "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git"
  if [ -f "$WORK/.git/config" ]; then
    mount --bind "$WORK/.git/config" "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/config"
    remount_ro "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/config"
  fi
  if [ -d "$WORK/.git/hooks" ]; then
    mount --bind "$WORK/.git/hooks" "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/hooks"
    remount_ro "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/hooks"
  fi
  if [ -d "$WORK/.git/info" ]; then
    mount --bind "$WORK/.git/info" "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/info"
    remount_ro "$NEWROOT${SANDBOX_WORKSPACE_DIR}/.git/info"
  fi
fi

mount --bind "$SKILLS" "$NEWROOT${SANDBOX_SKILLS_DIR}"
remount_ro "$NEWROOT${SANDBOX_SKILLS_DIR}"

mount -t tmpfs -o size=64m,mode=755,nosuid,nodev tmpfs "$NEWROOT${SANDBOX_HOME_DIR}"
mkdir -p "$NEWROOT${SANDBOX_PI_AGENT_DIR}"
if [ "$DROP_NOBODY" = "1" ]; then
  chown -R ${NOBODY_UID}:${NOBODY_GID} "$NEWROOT${SANDBOX_HOME_DIR}"
fi

mount -t tmpfs -o size=256m,mode=1777,nosuid,nodev tmpfs "$NEWROOT/tmp"

mount --bind "$RUNTIME" "$NEWROOT${SANDBOX_RUNTIME_DIR}"
remount_ro "$NEWROOT${SANDBOX_RUNTIME_DIR}"

if [ -n "$EGRESS" ]; then
  mkdir -p "$NEWROOT${SANDBOX_EGRESS_DIR}"
  chmod 0755 "$NEWROOT/run" "$NEWROOT${SANDBOX_EGRESS_DIR}"
  mount --bind "$EGRESS" "$NEWROOT${SANDBOX_EGRESS_DIR}"
  mount -o remount,ro,bind,nosuid,nodev,noexec "$NEWROOT${SANDBOX_EGRESS_DIR}" 2>/dev/null || remount_ro "$NEWROOT${SANDBOX_EGRESS_DIR}"
fi

cd "$NEWROOT"
pivot_root . oldroot
mount -t proc -o nosuid,nodev,noexec,hidepid=2 proc /proc 2>/dev/null || mount -t proc -o nosuid,nodev,noexec proc /proc
umount -l /oldroot
rmdir /oldroot

if [ -n "$EGRESS" ] && [ -n "$IP_BIN" ] && [ -x "$IP_BIN" ]; then
  "$IP_BIN" link set lo up
fi

PATH="$ORIG_PATH"
export PATH
cd "${SANDBOX_WORKSPACE_DIR}"

if [ -n "$PYTHON_BIN" ] && [ -x "$PYTHON_BIN" ] && [ -f "${SANDBOX_RUNTIME_DIR}/${SECCOMP_WRAPPER_FILENAME}" ]; then
  if [ "$DROP_NOBODY" = "1" ]; then
    exec "$SETPRIV_BIN" ${DIE_WITH_PARENT.join(' ')} --reuid=${NOBODY_UID} --regid=${NOBODY_GID} --clear-groups \
      --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
      "$PYTHON_BIN" "${SANDBOX_RUNTIME_DIR}/${SECCOMP_WRAPPER_FILENAME}" "$MAX_NPROC" "$MAX_FSIZE" \
      "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
  else
    exec "$SETPRIV_BIN" ${DIE_WITH_PARENT.join(' ')} --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
      "$PYTHON_BIN" "${SANDBOX_RUNTIME_DIR}/${SECCOMP_WRAPPER_FILENAME}" "$MAX_NPROC" "$MAX_FSIZE" \
      "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
  fi
fi

if [ "$DROP_NOBODY" = "1" ]; then
  exec "$SETPRIV_BIN" ${DIE_WITH_PARENT.join(' ')} --reuid=${NOBODY_UID} --regid=${NOBODY_GID} --clear-groups \
    --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
    "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
else
  exec "$SETPRIV_BIN" ${DIE_WITH_PARENT.join(' ')} --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all \
    "$NODE_BIN" "${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}" "$@"
fi
`

function execCheck(
  file: string,
  args: readonly string[],
  timeoutMs = PROBE_TIMEOUT_MS,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, [...args], { timeout: timeoutMs, env }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' })
      } else {
        resolve({ ok: false, stdout: stdout ?? '', stderr: stderr ?? error.message })
      }
    })
  })
}

function isUnderSystemRoot(resolvedPath: string, allowSbin: boolean): boolean {
  if (resolvedPath.startsWith('/usr/') || resolvedPath.startsWith('/bin/')) return true
  if (allowSbin && resolvedPath.startsWith('/sbin/')) return true
  return false
}

/**
 * Resolves a host binary ONLY from fixed trusted system directories (never ambient `PATH`) and
 * verifies its `realpath` stays under `/usr/`, `/bin/`, or `/sbin/`.
 */
async function whichSystemBinary(
  names: readonly string[],
  options: { dirs?: readonly string[]; allowSbin?: boolean } = {},
): Promise<string | null> {
  const dirs = options.dirs ?? SYSTEM_BIN_DIRS
  const allowSbin = options.allowSbin ?? true
  for (const name of names) {
    if (!name || name.includes('/') || name.includes('\0')) continue
    for (const dir of dirs) {
      const candidate = path.posix.join(dir, name)
      try {
        await access(candidate, fsConstants.X_OK)
        const resolved = await realpath(candidate)
        if (isUnderSystemRoot(resolved, allowSbin)) return candidate
      } catch {
        // Try next candidate directory.
      }
    }
  }
  return null
}

/**
 * Resolves a real non-Electron system Node.js binary under `/usr/` or `/bin/` so packaged
 * Electron apps (whose `process.execPath` lives under `/opt` or AppImage `/tmp/.mount_*`) can
 * still run `sandbox-entry.mjs` inside the pivoted Linux rootfs.
 */
export async function resolveSystemNodeBinary(): Promise<string | null> {
  const candidates: string[] = []
  if (
    process.platform === 'linux' &&
    typeof process.versions.electron !== 'string' &&
    (process.execPath.startsWith('/usr/') || process.execPath.startsWith('/bin/'))
  ) {
    candidates.push(process.execPath)
  }
  for (const dir of SYSTEM_NODE_DIRS) {
    const candidate = path.posix.join(dir, 'node')
    if (!candidates.includes(candidate)) candidates.push(candidate)
  }

  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK)
      const resolved = await realpath(candidate)
      if (!isUnderSystemRoot(resolved, false)) continue
      const check = await execCheck(
        candidate,
        ['-p', 'process.versions.node && !process.versions.electron ? process.versions.node : ""'],
        3_000,
        { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp' },
      )
      if (check.ok && /^\d+\.\d+\.\d+/.test(check.stdout.trim())) {
        return candidate
      }
    } catch {
      // Try next candidate.
    }
  }
  return null
}

let cachedProbe: { result: LinuxSandboxProbeResult; at: number } | null = null

export type RootLayoutEntry =
  { type: 'symlink'; target: string } | { type: 'dir' } | { type: 'missing' }

function inspectHostRootEntry(name: string): RootLayoutEntry {
  const full = `/${name}`
  try {
    const st = lstatSync(full)
    if (st.isSymbolicLink()) return { type: 'symlink', target: readlinkSync(full) }
    if (st.isDirectory()) return { type: 'dir' }
    return { type: 'missing' }
  } catch {
    return { type: 'missing' }
  }
}

export interface BuildBwrapArgsInput {
  runningAsRoot: boolean
  workspacePath: string
  workspaceReadOnly: boolean
  skillsPath: string
  runtimeDir: string
  syntheticEtcDir: string
  egressDir: string | null
  nodeBin: string
  pythonBin?: string | null
  seccompWrapperPath?: string | null
  maxNproc?: number
  maxFsizeBytes?: number
  command: string
  args: readonly string[]
  /** Optional host root layout overrides (for testing non-usrmerge distributions). */
  rootEntries?: Readonly<Record<string, RootLayoutEntry>>
}

/**
 * Builds the bubblewrap (`bwrap`) argv array with full security parity against `unshare`:
 * - `--cap-drop ALL` and `--uid 65534 --gid 65534` when host is root.
 * - Dynamic `/bin`, `/sbin`, `/lib`, `/lib64` handling for both usrmerge and non-usrmerge hosts.
 * - Synthetic read-only `/etc/{passwd,group,hosts}`.
 * - Read-only `/workspace/.git`, `.git/config`, `.git/hooks`, `.git/info` even in rw mode.
 * - Size-bounded `tmpfs` for `/sandbox-home` and `/tmp`.
 * - Read-only `/run/yuyu-egress` mount (connect to `api.sock` succeeds, directory writes fail EROFS).
 * - ZERO `--setenv` entries in host-visible `argv` (sanitized env passed via `spawn(..., { env })`;
 *   bootstrap secrets travel exclusively via one-shot fd 3).
 * - Seccomp-bpf + RLIMIT wrapper when Python is available.
 */
export function buildBwrapArgs(input: BuildBwrapArgsInput): string[] {
  const args: string[] = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
  ]

  if (input.runningAsRoot) {
    args.push('--uid', String(NOBODY_UID), '--gid', String(NOBODY_GID))
  }

  args.push('--ro-bind', '/usr', '/usr')

  for (const name of ['bin', 'sbin', 'lib', 'lib64']) {
    const entry = input.rootEntries?.[name] ?? inspectHostRootEntry(name)
    if (entry.type === 'symlink') {
      args.push('--symlink', entry.target, `/${name}`)
    } else if (entry.type === 'dir') {
      args.push('--ro-bind', `/${name}`, `/${name}`)
    }
  }

  args.push(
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
    '--ro-bind',
    path.posix.join(input.syntheticEtcDir, 'passwd'),
    '/etc/passwd',
    '--ro-bind',
    path.posix.join(input.syntheticEtcDir, 'group'),
    '/etc/group',
    '--ro-bind',
    path.posix.join(input.syntheticEtcDir, 'hosts'),
    '/etc/hosts',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    input.workspaceReadOnly ? '--ro-bind' : '--bind',
    input.workspacePath,
    SANDBOX_WORKSPACE_DIR,
    '--ro-bind',
    path.posix.join(input.workspacePath, '.git'),
    `${SANDBOX_WORKSPACE_DIR}/.git`,
    '--ro-bind',
    path.posix.join(input.workspacePath, '.git', 'config'),
    `${SANDBOX_WORKSPACE_DIR}/.git/config`,
    '--ro-bind',
    path.posix.join(input.workspacePath, '.git', 'hooks'),
    `${SANDBOX_WORKSPACE_DIR}/.git/hooks`,
    '--ro-bind-try',
    path.posix.join(input.workspacePath, '.git', 'info'),
    `${SANDBOX_WORKSPACE_DIR}/.git/info`,
    '--ro-bind',
    input.skillsPath,
    SANDBOX_SKILLS_DIR,
    '--size',
    String(SANDBOX_HOME_TMPFS_BYTES),
    '--tmpfs',
    SANDBOX_HOME_DIR,
    '--dir',
    SANDBOX_PI_AGENT_DIR,
    '--size',
    String(SANDBOX_TMP_TMPFS_BYTES),
    '--tmpfs',
    '/tmp',
    '--ro-bind',
    input.runtimeDir,
    SANDBOX_RUNTIME_DIR,
  )

  if (input.egressDir) {
    args.push('--ro-bind', input.egressDir, SANDBOX_EGRESS_DIR)
  }

  args.push('--chdir', SANDBOX_WORKSPACE_DIR, '--')

  const maxNproc =
    input.maxNproc ?? (input.runningAsRoot ? DEFAULT_ROOT_MAX_NPROC : DEFAULT_USER_MAX_NPROC)
  const maxFsize = input.maxFsizeBytes ?? DEFAULT_MAX_FSIZE_BYTES

  if (input.pythonBin && input.seccompWrapperPath) {
    args.push(
      input.pythonBin,
      input.seccompWrapperPath,
      String(maxNproc),
      String(maxFsize),
      input.nodeBin,
      `${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}`,
      input.command,
      ...input.args,
    )
  } else {
    args.push(
      input.nodeBin,
      `${SANDBOX_RUNTIME_DIR}/${SANDBOX_ENTRY_FILENAME}`,
      input.command,
      ...input.args,
    )
  }

  return args
}

/**
 * Ubuntu keeps user namespaces from programs without an AppArmor profile. Its own one for bwrap, which
 * leaves what bwrap starts without capabilities, is on from 26.04. Before, it lies in a package that
 * also confines services such as Samba, so the commands take only this file out of it. Undefined if
 * something else is in the way.
 */
async function bwrapRemedy(bwrapPath: string | null): Promise<TeamIsolationRemedy | undefined> {
  const switchFile = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
  const restricted = (await readFile(switchFile, 'utf8').catch(() => '')).trim() === '1'
  const profile = 'bwrap-userns-restrict'
  const isOn = await access(`/etc/apparmor.d/${profile}`).then(
    () => true,
    () => false,
  )
  if (!restricted || (bwrapPath && (isOn || bwrapPath !== '/usr/bin/bwrap'))) return undefined
  const turnOn = [
    'cd "$(mktemp -d)"',
    'apt-get download apparmor-profiles',
    'dpkg-deb -x apparmor-profiles_*.deb .',
    `sudo install -m 644 usr/share/apparmor/extra-profiles/${profile} /etc/apparmor.d/`,
    `sudo apparmor_parser -r /etc/apparmor.d/${profile}`,
  ].join(' && ')
  return {
    kind: 'ubuntu_user_namespaces',
    affects: 'whole_computer',
    commands: ['sudo apt install bubblewrap', ...(isOn ? [] : [turnOn])],
  }
}

/**
 * Probes the current host to verify whether kernel-enforced Linux namespace isolation is usable.
 * Actually executes namespace creation, `pivot_root`, `/proc` mount, `setpriv`, and loopback
 * setup rather than assuming availability. Cached for 60 seconds.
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
      findmntPath: null,
      pythonPath: null,
      systemNodePath: null,
      hasLoopbackTool: false,
      hasSeccomp: false,
      runningAsRoot: false,
    }
  }
  if (cachedProbe && !options?.bypassCache && Date.now() - cachedProbe.at < PROBE_TTL_MS) {
    return cachedProbe.result
  }

  const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const [unsharePath, bwrapPath, setprivPath, ipPath, findmntPath, pythonPath, systemNodePath] =
    await Promise.all([
      whichSystemBinary(['unshare']),
      whichSystemBinary(['bwrap']),
      whichSystemBinary(['setpriv']),
      whichSystemBinary(['ip']),
      whichSystemBinary(['findmnt']),
      whichSystemBinary(['python3'], { dirs: SYSTEM_NODE_DIRS, allowSbin: false }),
      resolveSystemNodeBinary(),
    ])

  const hasSeccomp = pythonPath !== null

  const tryBwrap = async (): Promise<LinuxSandboxProbeResult | null> => {
    if (!bwrapPath) return null
    const rootArgs: string[] = ['--ro-bind', '/usr', '/usr']
    for (const name of ['bin', 'sbin', 'lib', 'lib64']) {
      const entry = inspectHostRootEntry(name)
      if (entry.type === 'symlink') rootArgs.push('--symlink', entry.target, `/${name}`)
      else if (entry.type === 'dir') rootArgs.push('--ro-bind', `/${name}`, `/${name}`)
    }
    const probeArgs = [
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--cap-drop',
      'ALL',
      ...(runningAsRoot ? ['--uid', String(NOBODY_UID), '--gid', String(NOBODY_GID)] : []),
      ...rootArgs,
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--',
      '/bin/sh',
      '-c',
      'echo bwrap-probe-ok',
    ]
    const test = await execCheck(bwrapPath, probeArgs)
    if (!test.ok || !test.stdout.includes('bwrap-probe-ok')) return null
    return {
      available: true,
      backend: 'linux-bwrap',
      reason: null,
      unsharePath,
      bwrapPath,
      setprivPath,
      ipPath,
      findmntPath,
      pythonPath,
      systemNodePath,
      // bwrap --unshare-net automatically brings loopback UP in C before exec.
      hasLoopbackTool: true,
      hasSeccomp,
      runningAsRoot,
    }
  }

  const tryUnshare = async (): Promise<LinuxSandboxProbeResult | null> => {
    if (!unsharePath || !setprivPath) return null
    const probeTmp = await mkdtemp(path.join(os.tmpdir(), 'yuyu-sb-probe-'))
    const probeRoot = path.join(probeTmp, 'root')
    try {
      await mkdir(probeRoot, { mode: 0o755 })
      const nsFlags = runningAsRoot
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
      const probeScript = `set -eu
PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PATH
R="$1"
SETPRIV="$2"
IP="$3"
mount --make-rprivate /
mount -t tmpfs -o size=8m,mode=755,nosuid,nodev tmpfs "$R"
mkdir -p "$R/usr" "$R/etc" "$R/dev" "$R/proc" "$R/oldroot"
mount --rbind /usr "$R/usr"
for d in bin sbin lib lib64; do
  if [ -L "/$d" ]; then
    ln -s "$(readlink "/$d")" "$R/$d"
  elif [ -d "/$d" ]; then
    mkdir -p "$R/$d"
    mount --rbind "/$d" "$R/$d"
  fi
done
for f in ld.so.cache ld.so.conf; do
  if [ -e "/etc/$f" ]; then
    touch "$R/etc/$f"
    mount --bind "/etc/$f" "$R/etc/$f"
  fi
done
if [ -e /dev/null ]; then
  touch "$R/dev/null"
  mount --bind /dev/null "$R/dev/null"
fi
cd "$R"
pivot_root . oldroot
mount -t proc -o nosuid,nodev,noexec proc /proc
umount -l /oldroot
rmdir /oldroot
if [ -n "$IP" ] && [ -x "$IP" ]; then
  if "$IP" link set lo up 2>/dev/null; then
    echo lo-up-ok
  fi
fi
exec "$SETPRIV" ${DIE_WITH_PARENT.join(' ')} --no-new-privs --inh-caps -all --ambient-caps -all --bounding-set -all /bin/sh -c 'echo unshare-probe-ok'
`
      const test = await execCheck(setprivPath, [
        ...DIE_WITH_PARENT,
        unsharePath,
        ...nsFlags,
        '/bin/sh',
        '-c',
        probeScript,
        'yuyu-sb-probe',
        probeRoot,
        setprivPath,
        ipPath ?? '',
      ])
      if (!test.ok || !test.stdout.includes('unshare-probe-ok')) return null
      return {
        available: true,
        backend: 'linux-unshare',
        reason: null,
        unsharePath,
        bwrapPath,
        setprivPath,
        ipPath,
        findmntPath,
        pythonPath,
        systemNodePath,
        hasLoopbackTool: test.stdout.includes('lo-up-ok'),
        hasSeccomp,
        runningAsRoot,
      }
    } finally {
      await rm(probeTmp, { recursive: true, force: true }).catch(() => {})
    }
  }

  const found = runningAsRoot
    ? ((await tryUnshare()) ?? (await tryBwrap()))
    : ((await tryBwrap()) ?? (await tryUnshare()))

  const remedy = found || runningAsRoot ? undefined : await bwrapRemedy(bwrapPath)
  const result: LinuxSandboxProbeResult = found ?? {
    available: false,
    backend: 'none',
    reason: runningAsRoot
      ? 'Neither unshare+pivot_root+setpriv nor bwrap succeeded on this Linux host.'
      : remedy
        ? 'Ubuntu lets only programs with an AppArmor profile create user namespaces. An administrator can set up bwrap for that, which then holds for the whole computer.'
        : `Unprivileged Linux namespaces are restricted (e.g. AppArmor) and bwrap is ${bwrapPath ? 'not allowed to use them either' : 'not installed'}.`,
    ...(remedy ? { remedy } : {}),
    unsharePath,
    bwrapPath,
    setprivPath,
    ipPath,
    findmntPath,
    pythonPath,
    systemNodePath,
    hasLoopbackTool: false,
    hasSeccomp,
    runningAsRoot,
  }
  if (!options?.bypassCache) cachedProbe = { result, at: Date.now() }
  return result
}

export function resetLinuxSandboxProbeCache(): void {
  cachedProbe = null
}

/**
 * Recursively chowns the writable worktree contents to nobody (`65534:65534`) using `lchown`
 * (never following symlinks) while strictly skipping `.git` so Git metadata remains owned by
 * root/host and cannot be modified by the sandboxed user.
 */
async function chownWorkspaceFilesToNobody(workspacePath: string): Promise<void> {
  await lchown(workspacePath, NOBODY_UID, NOBODY_GID)
  const queue = [workspacePath]
  while (queue.length > 0) {
    const dir = queue.pop()!
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (dir === workspacePath && entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      await lchown(full, NOBODY_UID, NOBODY_GID)
      const info = await lstat(full)
      if (info.isDirectory() && !info.isSymbolicLink()) {
        queue.push(full)
      }
    }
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
  /** Absolute path to the system Node.js binary accessible inside the pivoted `/usr` root. */
  nodeBinaryPath?: string
  /** Command and arguments to execute inside the sandbox (must live under `/usr` or `/sandbox-runtime`). */
  command: string
  args: readonly string[]
  /** Already-sanitized allowlisted environment (re-verified right before spawn; zero secrets). */
  env: Record<string, string>
  /**
   * Serialized JSON bootstrap payload delivered ONCE over anonymous pipe fd 3 (holds `providers`
   * with bridge token and `permissionNonce`; never written to env, argv, or disk).
   */
  bootstrapPayload?: string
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
 * Re-verifies the final sanitized environment right before spawning, delivers bootstrap secrets
 * strictly via one-shot anonymous pipe fd 3, and never falls back to an unisolated process.
 */
export async function spawnInLinuxSandbox(
  params: LinuxSandboxSpawnParams,
): Promise<LinuxSandboxProcess> {
  if (!params.probe.available || params.probe.backend === 'none') {
    throw new Error(params.probe.reason ?? 'Linux sandbox backend is unavailable.')
  }

  const nodeBin = params.nodeBinaryPath ?? params.probe.systemNodePath ?? process.execPath
  const resolvedNodeBin = await realpath(nodeBin).catch(() => null)
  if (!resolvedNodeBin || !isUnderSystemRoot(resolvedNodeBin, false)) {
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
  const syntheticEtcDir = path.join(params.runtimeDir, 'etc')

  await Promise.all([
    mkdir(newRootDir, { recursive: true, mode: 0o755 }),
    mkdir(params.runtimeDir, { recursive: true, mode: 0o755 }),
    mkdir(syntheticEtcDir, { recursive: true, mode: 0o755 }),
  ])

  const entryFile = path.join(params.runtimeDir, SANDBOX_ENTRY_FILENAME)
  const seccompFile = path.join(params.runtimeDir, SECCOMP_WRAPPER_FILENAME)
  await Promise.all([
    writeFile(entryFile, SANDBOX_ENTRY_SCRIPT, { encoding: 'utf8', mode: 0o444 }).then(() =>
      chmod(entryFile, 0o444),
    ),
    writeFile(seccompFile, SECCOMP_WRAPPER_SCRIPT, { encoding: 'utf8', mode: 0o444 }).then(() =>
      chmod(seccompFile, 0o444),
    ),
    writeFile(path.join(syntheticEtcDir, 'hosts'), SYNTHETIC_HOSTS_CONTENT, {
      encoding: 'utf8',
      mode: 0o444,
    }).then(() => chmod(path.join(syntheticEtcDir, 'hosts'), 0o444)),
    writeFile(path.join(syntheticEtcDir, 'passwd'), SYNTHETIC_PASSWD_CONTENT, {
      encoding: 'utf8',
      mode: 0o444,
    }).then(() => chmod(path.join(syntheticEtcDir, 'passwd'), 0o444)),
    writeFile(path.join(syntheticEtcDir, 'group'), SYNTHETIC_GROUP_CONTENT, {
      encoding: 'utf8',
      mode: 0o444,
    }).then(() => chmod(path.join(syntheticEtcDir, 'group'), 0o444)),
  ])

  if (params.probe.runningAsRoot && !params.workspaceReadOnly) {
    await chownWorkspaceFilesToNobody(params.workspacePath)
  }

  const maxNproc = params.probe.runningAsRoot ? DEFAULT_ROOT_MAX_NPROC : DEFAULT_USER_MAX_NPROC
  const maxFsize = DEFAULT_MAX_FSIZE_BYTES

  let spawnFile: string
  let spawnArgs: string[]

  if (params.probe.backend === 'linux-unshare') {
    if (!params.probe.unsharePath || !params.probe.setprivPath) {
      throw new Error('Linux unshare backend requires unshare and setpriv binaries.')
    }
    spawnFile = params.probe.setprivPath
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
      ...DIE_WITH_PARENT,
      params.probe.unsharePath,
      ...nsFlags,
      '/bin/sh',
      '-c',
      UNSHARE_BOOTSTRAP_SH,
      'yuyu-team-sandbox',
      newRootDir,
      params.workspacePath,
      params.workspaceReadOnly ? 'ro' : 'rw',
      params.skillsPath,
      params.runtimeDir,
      params.egressDir ?? '',
      params.probe.ipPath ?? '',
      params.probe.findmntPath ?? '',
      params.probe.setprivPath,
      params.probe.runningAsRoot ? '1' : '0',
      params.probe.pythonPath ?? '',
      String(maxNproc),
      String(maxFsize),
      nodeBin,
      params.command,
      ...params.args,
    ]
  } else {
    if (!params.probe.bwrapPath) {
      throw new Error('Linux bwrap backend requires bwrap binary.')
    }
    spawnFile = params.probe.bwrapPath
    spawnArgs = buildBwrapArgs({
      runningAsRoot: params.probe.runningAsRoot,
      workspacePath: params.workspacePath,
      workspaceReadOnly: params.workspaceReadOnly,
      skillsPath: params.skillsPath,
      runtimeDir: params.runtimeDir,
      syntheticEtcDir,
      egressDir: params.egressDir,
      nodeBin,
      pythonBin: params.probe.pythonPath,
      seccompWrapperPath: params.probe.pythonPath
        ? `${SANDBOX_RUNTIME_DIR}/${SECCOMP_WRAPPER_FILENAME}`
        : null,
      maxNproc,
      maxFsizeBytes: maxFsize,
      command: params.command,
      args: params.args,
    })
  }

  const child = spawn(spawnFile, spawnArgs, {
    cwd: params.runDir,
    env: finalEnv,
    // fd 0/1/2 for RPC & diagnostics; fd 3 for one-shot anonymous bootstrap pipe.
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    // Own process group so SIGKILL reaches the wrapper and any group members atomically.
    detached: true,
    windowsHide: true,
  })
  const startedAt = Date.now()

  // Immediately deliver bootstrap JSON over fd 3 and close the host write end so it cannot be
  // re-read or left dangling.
  const bootstrapStream = child.stdio[TEAM_BOOTSTRAP_FD] as Writable | null | undefined
  if (bootstrapStream) {
    bootstrapStream.on('error', () => {})
    bootstrapStream.end(params.bootstrapPayload ?? '{}', 'utf8')
  }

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
