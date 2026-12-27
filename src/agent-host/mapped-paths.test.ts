import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MapperOutput } from './session-updates'
import {
  deriveMappedDriveRoot,
  fromMappedDrivePath,
  hasClaudeInstructionsFile,
  isWindowsDrivePath,
  isWindowsUncPath,
  isWindowsWslUncPath,
  launchCwdField,
  MappedDriveResolver,
  mappedPathField,
  normalizeWindowsDrivePath,
  outputTargetsMappedDrive,
  rewriteMapperOutputPaths,
  toMappedDrivePath,
} from './mapped-paths'

afterEach(() => {
  vi.useRealTimers()
})

describe('Windows mapped drive helpers', () => {
  it('recognizes drive paths, UNC paths, and WSL UNC shares accurately', () => {
    expect(isWindowsDrivePath('Z:\\repo')).toBe(true)
    expect(isWindowsDrivePath('z:/repo/sub')).toBe(true)
    expect(isWindowsDrivePath('Z:relative')).toBe(false)
    expect(isWindowsDrivePath('\\\\server\\share\\repo')).toBe(false)

    expect(isWindowsUncPath('\\\\server\\share\\repo')).toBe(true)
    expect(isWindowsUncPath('//server/share/repo')).toBe(true)
    expect(isWindowsUncPath('\\\\?\\UNC\\server\\share\\repo')).toBe(true)
    expect(isWindowsUncPath('C:\\repo')).toBe(false)

    expect(isWindowsWslUncPath('\\\\wsl$\\Ubuntu\\home\\me')).toBe(true)
    expect(isWindowsWslUncPath('\\\\wsl.localhost\\Ubuntu-24.04\\repo')).toBe(true)
    expect(isWindowsWslUncPath('//WSL.LOCALHOST/Ubuntu/repo')).toBe(true)
    expect(isWindowsWslUncPath('\\\\server\\share\\repo')).toBe(false)

    expect(normalizeWindowsDrivePath('z:/repo/sub/')).toBe('Z:\\repo\\sub')
    expect(normalizeWindowsDrivePath('z:/')).toBe('Z:\\')
  })

  it('derives drive-to-share root only for Windows drive -> UNC pairs, excluding local/subst/non-Windows', () => {
    expect(deriveMappedDriveRoot('Z:\\repo', '\\\\server\\share\\repo', 'win32')).toEqual({
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    })
    expect(
      deriveMappedDriveRoot('z:/team/repo/', '\\\\server\\share\\org\\team\\repo', 'win32'),
    ).toEqual({
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share\\org',
      anchorDrivePath: 'Z:\\team\\repo',
      anchorUncPath: '\\\\server\\share\\org\\team\\repo',
    })
    expect(deriveMappedDriveRoot('Z:\\', '\\\\server\\share', 'win32')).toEqual({
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\',
      anchorUncPath: '\\\\server\\share',
    })
    // Local drive and `subst` drive resolve to drive paths, never UNC.
    expect(deriveMappedDriveRoot('C:\\repo', 'C:\\repo', 'win32')).toBeNull()
    expect(deriveMappedDriveRoot('S:\\repo', 'C:\\real\\repo', 'win32')).toBeNull()
    // Non-Windows platforms never derive mapped drive roots.
    expect(deriveMappedDriveRoot('Z:\\repo', '\\\\server\\share\\repo', 'darwin')).toBeNull()
    expect(deriveMappedDriveRoot('Z:\\repo', '\\\\server\\share\\repo', 'linux')).toBeNull()
    // Symlink rename on drive whose tail does not match canonical tail does not invent a share root.
    expect(deriveMappedDriveRoot('Z:\\link', '\\\\server\\share\\actual', 'win32')).toBeNull()
  })

  it('validates persisted mappedPath and launchCwd fields safely', () => {
    expect(mappedPathField('z:/repo/', '\\\\server\\share\\repo')).toEqual({
      mappedPath: 'Z:\\repo',
    })
    expect(mappedPathField('C:\\repo', 'C:\\repo')).toEqual({})
    expect(mappedPathField('\\\\server\\share\\repo', '\\\\server\\share\\repo')).toEqual({})
    expect(mappedPathField('Z:\\', '\\\\server\\share')).toEqual({ mappedPath: 'Z:\\' })

    expect(launchCwdField('z:/repo-worktrees/feat-1/')).toEqual({
      launchCwd: 'Z:\\repo-worktrees\\feat-1',
    })
    expect(launchCwdField('\\\\server\\share\\repo')).toEqual({})
    expect(launchCwdField('Z:relative')).toEqual({})
    expect(launchCwdField(123)).toEqual({})
  })

  it('maps project, extra folders, and sibling worktrees on the same share to drive paths', () => {
    const mapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    }
    expect(toMappedDrivePath('\\\\server\\share\\repo', mapping)).toBe('Z:\\repo')
    expect(toMappedDrivePath('\\\\server\\share\\extra-lib', mapping)).toBe('Z:\\extra-lib')
    expect(toMappedDrivePath('\\\\server\\share\\repo-worktrees\\feat-1', mapping)).toBe(
      'Z:\\repo-worktrees\\feat-1',
    )
    expect(toMappedDrivePath('\\\\SERVER\\SHARE\\repo', mapping)).toBe('Z:\\repo')
    expect(toMappedDrivePath('\\\\server\\other\\repo', mapping)).toBeNull()
    expect(toMappedDrivePath('\\\\server\\share2\\repo', mapping)).toBeNull()
  })

  it('normalizes agent-reported drive paths back to UNC while failing closed on traversal and unknown drives', () => {
    const shareMapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    }
    expect(fromMappedDrivePath('Z:\\repo\\src\\a.ts', shareMapping)).toBe(
      '\\\\server\\share\\repo\\src\\a.ts',
    )
    expect(fromMappedDrivePath('z:/repo/src/a.ts', shareMapping)).toBe(
      '\\\\server\\share\\repo\\src\\a.ts',
    )
    expect(fromMappedDrivePath('file:///Z:/repo/src/a.ts', shareMapping)).toBe(
      '\\\\server\\share\\repo\\src\\a.ts',
    )
    // Traversal `..` segments are preserved verbatim (never collapsed) so permission scopes reject them.
    expect(fromMappedDrivePath('Z:\\repo\\..\\other\\secret.txt', shareMapping)).toBe(
      '\\\\server\\share\\repo\\..\\other\\secret.txt',
    )
    // Unrecognized drive letters and drive-relative paths fail closed (null).
    expect(fromMappedDrivePath('Y:\\repo\\a.ts', shareMapping)).toBeNull()
    expect(fromMappedDrivePath('C:\\Windows\\system.ini', shareMapping)).toBeNull()
    expect(fromMappedDrivePath('Z:relative.txt', shareMapping)).toBeNull()

    // Subdirectory share root + `..` fails closed because Windows clamps `Z:\..` at `Z:\`.
    const subdirMapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share\\team',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\team\\repo',
    }
    expect(fromMappedDrivePath('Z:\\repo\\src\\a.ts', subdirMapping)).toBe(
      '\\\\server\\share\\team\\repo\\src\\a.ts',
    )
    expect(fromMappedDrivePath('Z:\\..\\team\\repo\\secret.txt', subdirMapping)).toBeNull()
    expect(fromMappedDrivePath('file:///Z:/%2e%2e/', subdirMapping)).toBeNull()
    expect(fromMappedDrivePath('Z:\\repo\\..\\other\\secret.txt', subdirMapping)).toBeNull()
  })

  it('verifies drive mappings live and falls back to UNC when disconnected, retargeted, or timed out', async () => {
    const mapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    }
    let currentTarget: string | Error = '\\\\server\\share'
    const resolver = new MappedDriveResolver({
      platform: 'win32',
      realpath: async (value) => {
        if (currentTarget instanceof Error) throw currentTarget
        if (/^z:\\/i.test(value)) {
          const rest = value.slice(3)
          return rest ? `${currentTarget}\\${rest}` : currentTarget
        }
        throw new Error(`unexpected realpath(${value})`)
      },
    })

    // Connected and pointing to the same share -> uses drive path.
    await expect(resolver.resolveLaunchPath('\\\\server\\share\\repo', [mapping])).resolves.toEqual(
      { cwd: 'Z:\\repo', mapping },
    )
    await expect(
      resolver.resolveLaunchPath('\\\\server\\share\\repo-worktrees\\feat-1', [mapping]),
    ).resolves.toEqual({ cwd: 'Z:\\repo-worktrees\\feat-1', mapping })

    // Retargeted to another share -> must NOT spawn in the new share; falls back to UNC.
    currentTarget = '\\\\other-server\\other-share'
    await expect(resolver.resolveLaunchPath('\\\\server\\share\\repo', [mapping])).resolves.toEqual(
      { cwd: '\\\\server\\share\\repo', mapping: null },
    )

    // Disconnected -> falls back to UNC.
    currentTarget = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    await expect(resolver.resolveLaunchPath('\\\\server\\share\\repo', [mapping])).resolves.toEqual(
      { cwd: '\\\\server\\share\\repo', mapping: null },
    )

    // Existing session launchCwd verifies live too.
    currentTarget = '\\\\server\\share'
    await expect(
      resolver.resolveExistingLaunchCwd('Z:\\repo', '\\\\server\\share\\repo'),
    ).resolves.toEqual({ cwd: 'Z:\\repo', mapping })
    currentTarget = '\\\\other\\share'
    await expect(
      resolver.resolveExistingLaunchCwd('Z:\\repo', '\\\\server\\share\\repo'),
    ).resolves.toEqual({ cwd: '\\\\server\\share\\repo', mapping: null })
  })

  it('bounds hung drive verification with a timeout and avoids queueing extra calls on a stuck drive', async () => {
    vi.useFakeTimers()
    const mapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    }
    let calls = 0
    let hangFirst = true
    let settleStuck!: (value: string) => void
    const resolver = new MappedDriveResolver({
      platform: 'win32',
      timeoutMs: 500,
      realpath: async (value) => {
        calls += 1
        if (hangFirst) {
          return new Promise<string>((resolve) => {
            settleStuck = resolve
          })
        }
        const rest = value.slice(3)
        return rest ? `\\\\server\\share\\${rest}` : '\\\\server\\share'
      },
    })

    const first = resolver.resolveLaunchPath('\\\\server\\share\\repo', [mapping])
    const concurrent = resolver.resolveLaunchPath('\\\\server\\share\\other', [mapping])
    expect(calls).toBe(1)

    await vi.advanceTimersByTimeAsync(500)
    await expect(first).resolves.toEqual({ cwd: '\\\\server\\share\\repo', mapping: null })
    await expect(concurrent).resolves.toEqual({ cwd: '\\\\server\\share\\other', mapping: null })

    // While the underlying OS call is still stuck, subsequent calls return UNC immediately without
    // spawning another realpath call on the libuv thread pool.
    await expect(
      resolver.resolveLaunchPath('\\\\server\\share\\third', [mapping]),
    ).resolves.toEqual({ cwd: '\\\\server\\share\\third', mapping: null })
    expect(calls).toBe(1)

    // Once the stuck OS call finally settles, future verification resumes normally.
    hangFirst = false
    settleStuck('\\\\server\\share')
    await vi.advanceTimersByTimeAsync(0)

    await expect(resolver.resolveLaunchPath('\\\\server\\share\\repo', [mapping])).resolves.toEqual(
      { cwd: 'Z:\\repo', mapping },
    )
    expect(calls).toBeGreaterThanOrEqual(2)
  })

  it('rewrites tool locations, diffs, and subagent worktrees from drive paths back to UNC', () => {
    const mapping = {
      driveRoot: 'Z:\\',
      shareRoot: '\\\\server\\share',
      anchorDrivePath: 'Z:\\repo',
      anchorUncPath: '\\\\server\\share\\repo',
    }
    const output: MapperOutput = {
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'tool',
            id: 't1',
            title: 'Edit',
            toolKind: 'edit',
            status: 'completed',
            locations: [{ path: 'Z:\\repo\\src\\a.ts' }, { path: 'Y:\\other\\b.ts' }],
            content: [
              { type: 'diff', path: 'z:/repo/src/a.ts', oldText: 'a', newText: 'b' },
              { type: 'markdown', markdown: 'ok' },
            ],
            permission: null,
            permissionResult: null,
          },
        },
      ],
      effects: [
        {
          kind: 'subagent',
          sessionId: 's2',
          worktree: { path: 'Z:\\repo-worktrees\\sub', branch: 'feat' },
        },
      ],
    }

    expect(outputTargetsMappedDrive(output, mapping, 'win32')).toBe(true)
    const rewritten = rewriteMapperOutputPaths(output, mapping, 'win32')
    const added = rewritten.patches[0]
    expect(added?.op).toBe('entry.add')
    if (added?.op === 'entry.add' && added.entry.kind === 'tool') {
      expect(added.entry.locations).toEqual([
        { path: '\\\\server\\share\\repo\\src\\a.ts' },
        { path: 'Y:\\other\\b.ts' },
      ])
      expect(added.entry.content[0]).toEqual({
        type: 'diff',
        path: '\\\\server\\share\\repo\\src\\a.ts',
        oldText: 'a',
        newText: 'b',
      })
    }
    expect(rewritten.effects[0]).toMatchObject({
      kind: 'subagent',
      worktree: { path: '\\\\server\\share\\repo-worktrees\\sub', branch: 'feat' },
    })
  })

  it('detects CLAUDE.md candidates with a timeout bound', async () => {
    vi.useFakeTimers()
    const found = await hasClaudeInstructionsFile('\\\\server\\share\\repo', 'win32', {
      stat: async (target) => {
        if (target === '\\\\server\\share\\repo\\.claude\\CLAUDE.md') {
          return { isFile: () => true }
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
    })
    expect(found).toBe(true)

    const hung = hasClaudeInstructionsFile('\\\\server\\share\\repo', 'win32', {
      timeoutMs: 400,
      stat: () => new Promise(() => {}),
    })
    await vi.advanceTimersByTimeAsync(400)
    await expect(hung).resolves.toBe(false)
  })
})
