import { describe, expect, it } from 'vitest'
import { buildBwrapArgs } from './linux-sandbox'

describe('linux-sandbox bwrap backend hardening', () => {
  it('drops capabilities and UID, mounts egress and .git read-only, uses synthetic /etc, tmpfs, seccomp, and keeps secrets out of argv', () => {
    const args = buildBwrapArgs({
      runningAsRoot: true,
      workspacePath: '/tmp/run/workspace',
      workspaceReadOnly: false,
      skillsPath: '/tmp/run/team-skills',
      runtimeDir: '/tmp/run/runtime',
      syntheticEtcDir: '/tmp/run/runtime/etc',
      egressDir: '/tmp/run/egress',
      nodeBin: '/usr/local/bin/node',
      seccompWrapperPath: '/sandbox-runtime/seccomp-exec.py',
      pythonBin: '/usr/bin/python3',
      command: '/usr/local/bin/pi',
      args: ['--mode', 'rpc'],
      rootEntries: {
        bin: { type: 'symlink', target: 'usr/bin' },
        sbin: { type: 'symlink', target: 'usr/sbin' },
        lib: { type: 'symlink', target: 'usr/lib' },
        lib64: { type: 'symlink', target: 'usr/lib64' },
      },
    })

    // Must drop all capabilities and drop UID/GID when root.
    expect(args).toContain('--cap-drop')
    expect(args[args.indexOf('--cap-drop') + 1]).toBe('ALL')
    expect(args).toContain('--uid')
    expect(args[args.indexOf('--uid') + 1]).toBe('65534')
    expect(args).toContain('--gid')
    expect(args[args.indexOf('--gid') + 1]).toBe('65534')

    // Must NOT put any --setenv entries into host-visible bwrap argv.
    expect(args).not.toContain('--setenv')
    expect(args).not.toContain('--clearenv')

    // Must mount /run/yuyu-egress READ-ONLY (--ro-bind), never writable --bind.
    const egressIdx = args.indexOf('/run/yuyu-egress')
    expect(egressIdx).toBeGreaterThan(1)
    expect(args[egressIdx - 2]).toBe('--ro-bind')

    // Must mount .git, .git/config, and .git/hooks READ-ONLY even when workspace is rw.
    for (const target of ['/workspace/.git', '/workspace/.git/config', '/workspace/.git/hooks']) {
      const idx = args.indexOf(target)
      expect(idx, `missing ${target}`).toBeGreaterThan(1)
      expect(args[idx - 2], `${target} must be --ro-bind`).toBe('--ro-bind')
    }

    // Must bind synthetic /etc/passwd, /etc/group, /etc/hosts.
    expect(args).toContain('/etc/passwd')
    expect(args).toContain('/etc/group')
    expect(args).toContain('/etc/hosts')
    expect(args[args.indexOf('/etc/passwd') - 1]).toBe('/tmp/run/runtime/etc/passwd')

    // Must use size-bounded tmpfs for /sandbox-home and /tmp.
    expect(args).toContain('--tmpfs')
    expect(args[args.indexOf('/sandbox-home') - 1]).toBe('--tmpfs')
    expect(args[args.indexOf('/tmp') - 1]).toBe('--tmpfs')

    // Must invoke seccomp wrapper before node sandbox-entry.mjs.
    const sepIdx = args.indexOf('--')
    expect(sepIdx).toBeGreaterThan(0)
    expect(args[sepIdx + 1]).toBe('/usr/bin/python3')
    expect(args[sepIdx + 2]).toBe('/sandbox-runtime/seccomp-exec.py')
  })

  it('handles non-usrmerge root layouts and non-root execution without --uid override', () => {
    const args = buildBwrapArgs({
      runningAsRoot: false,
      workspacePath: '/tmp/run/workspace',
      workspaceReadOnly: true,
      skillsPath: '/tmp/run/team-skills',
      runtimeDir: '/tmp/run/runtime',
      syntheticEtcDir: '/tmp/run/runtime/etc',
      egressDir: null,
      nodeBin: '/usr/bin/node',
      command: '/usr/bin/pi',
      args: ['--mode', 'rpc'],
      rootEntries: {
        bin: { type: 'dir' },
        sbin: { type: 'dir' },
        lib: { type: 'dir' },
        lib64: { type: 'missing' },
      },
    })

    expect(args).toContain('--cap-drop')
    expect(args).not.toContain('--uid')
    expect(args).not.toContain('--gid')
    expect(args).not.toContain('/run/yuyu-egress')
    expect(args).not.toContain('/lib64')

    const binIdx = args.indexOf('/bin')
    expect(binIdx).toBeGreaterThan(0)
    expect(args[binIdx - 1]).toBe('--ro-bind')
    expect(args[binIdx + 1]).toBe('/bin')
  })
})
