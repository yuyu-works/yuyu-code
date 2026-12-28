import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentId, ConfigOption } from '@shared/thread'
import type { AgentManager } from '../agents'
import type {
  AgentConnection,
  PermissionRequest,
  SessionOptions,
  SessionTarget,
} from '../connection'
import { mapPermissionToolCall } from '../acp/mapper'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { SessionEvents } from './deps'
import type { MappedDriveRoot } from '@shared/mapped-drive'
import { threadFromSnapshot, type SessionView } from '@shared/thread'
import { MappedDriveResolver } from '../mapped-paths'
import { withinResolvedScope } from '../routines/scope'
import type { MapperOutput } from '../session-updates'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { SessionMappedCwd } from './mapped-cwd'

const MAPPING: MappedDriveRoot = {
  driveRoot: 'Z:\\',
  shareRoot: '\\\\server\\share',
  anchorDrivePath: 'Z:\\repo',
  anchorUncPath: '\\\\server\\share\\repo',
}
const CANONICAL_REPO = '\\\\server\\share\\repo'
const MAPPED_REPO = 'Z:\\repo'

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 's1',
    agentId: 'claude-code',
    acpSessionId: 'acp-1',
    projectPath: CANONICAL_REPO,
    title: null,
    createdAt: 1,
    updatedAt: 1,
    lastViewedAt: 1,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
    ...overrides,
  }
}

function makeLive(record: SessionRecord, overrides: Partial<Live> = {}): Live {
  const session = {
    id: record.id,
    agentId: record.agentId,
    acpSessionId: record.acpSessionId,
    projectPath: record.projectPath,
    title: null,
    status: 'ready',
    config: [],
    commands: [],
    usage: null,
    error: null,
    createdAt: 1,
    updatedAt: 1,
    parentId: null,
    origin: record.origin,
  } as unknown as SessionView
  return {
    id: record.id,
    record,
    thread: threadFromSnapshot({ session, entries: [], seq: 0 }),
    prepared: null,
    closing: false,
    ...overrides,
  } as unknown as Live
}

describe('SessionMappedCwd', () => {
  it('uses verified mapped drive for new sessions while keeping legacy sessions on UNC', async () => {
    const resolver = new MappedDriveResolver({
      platform: 'win32',
      realpath: async (value) =>
        /^z:\\/i.test(value)
          ? value.slice(3)
            ? `\\\\server\\share\\${value.slice(3)}`
            : '\\\\server\\share'
          : value,
    })
    const helper = new SessionMappedCwd({
      platform: 'win32',
      resolver,
      preferredRoots: () => [MAPPING],
    })

    // New session gets verified drive cwd, canonicalCwd option, and persisted launchCwd.
    const newRecord = makeRecord()
    const newLive = makeLive(newRecord)
    const fresh = await helper.resolveForNew(newRecord, CANONICAL_REPO)
    expect(fresh).toEqual({ cwd: MAPPED_REPO, mapping: MAPPING })
    expect(helper.withCanonicalCwd({}, CANONICAL_REPO, fresh.cwd)).toEqual({
      canonicalCwd: CANONICAL_REPO,
    })
    helper.recordNewLaunch(newLive, fresh)
    expect(newRecord.launchCwd).toBe(MAPPED_REPO)
    expect(newLive.activeMappedDrive).toEqual(MAPPING)

    // Legacy session without launchCwd stays on canonical UNC on resume and same-dir fork.
    const legacyRecord = makeRecord({ id: 'legacy' })
    await expect(helper.resolveForExisting(legacyRecord, CANONICAL_REPO)).resolves.toEqual({
      cwd: CANONICAL_REPO,
      mapping: null,
    })
    await expect(helper.resolveForFork(legacyRecord, CANONICAL_REPO, false)).resolves.toEqual({
      cwd: CANONICAL_REPO,
      mapping: null,
    })

    // New-worktree fork from even a legacy session can use the verified mapped drive for its new worktree.
    await expect(
      helper.resolveForFork(legacyRecord, '\\\\server\\share\\repo-worktrees\\feat-1', true),
    ).resolves.toEqual({
      cwd: 'Z:\\repo-worktrees\\feat-1',
      mapping: MAPPING,
    })
  })

  it('fails closed on mid-session drive retargeting and traversal paths before permission checks', async () => {
    let driveTarget = '\\\\server\\share'
    const resolver = new MappedDriveResolver({
      platform: 'win32',
      realpath: async (value) => {
        if (/^z:\\/i.test(value)) {
          return value.slice(3) ? `${driveTarget}\\${value.slice(3)}` : driveTarget
        }
        throw new Error(`unexpected ${value}`)
      },
    })
    const helper = new SessionMappedCwd({
      platform: 'win32',
      resolver,
      preferredRoots: () => [MAPPING],
    })

    const record = makeRecord({ launchCwd: MAPPED_REPO })
    const live = makeLive(record, { activeMappedDrive: MAPPING })

    const makeEditOutput = (reportedPath: string): MapperOutput => ({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'tool',
            id: 't1',
            title: 'Edit',
            toolKind: 'edit',
            status: 'in_progress',
            locations: [{ path: reportedPath }],
            content: [{ type: 'diff', path: reportedPath, oldText: 'a', newText: 'b' }],
            permission: null,
            permissionResult: null,
          },
        },
      ],
      effects: [],
    })

    // 1. Traversal path `Z:\repo\..\other\secret.txt` translates to UNC with `..` preserved and
    //    is rejected by `withinResolvedScope` as outside `\\server\share\repo`.
    const traversal = helper.normalizeOutput(
      live,
      makeEditOutput('Z:\\repo\\..\\other\\secret.txt'),
    )
    const traversalPatch = traversal.patches[0]
    expect(traversalPatch?.op).toBe('entry.add')
    const translatedTraversal =
      traversalPatch?.op === 'entry.add' && traversalPatch.entry.kind === 'tool'
        ? traversalPatch.entry.locations[0]!.path
        : ''
    expect(translatedTraversal).toBe('\\\\server\\share\\repo\\..\\other\\secret.txt')
    expect(
      withinResolvedScope(
        { level: 'edit', web: false },
        CANONICAL_REPO,
        { toolKind: 'edit', locations: [translatedTraversal] },
        'win32',
        [],
        undefined,
        {
          realpath: (v) => v,
          lstat: () => ({ isSymbolicLink: () => false }),
        },
      ),
    ).toBe(false)

    // 2. Drive retargeted mid-session -> verifyBeforePermission clears activeMappedDrive so the
    //    reported `Z:\repo\secret.txt` is NOT rewritten into `\\server\share\repo\secret.txt` and
    //    fails closed as outside the canonical project root.
    driveTarget = '\\\\other-server\\other-share'
    const retargetedOutput = makeEditOutput('Z:\\repo\\secret.txt')
    expect(helper.needsPermissionVerify(live, retargetedOutput)).toBe(true)
    await helper.verifyBeforePermission(live, retargetedOutput)
    expect(live.activeMappedDrive).toBeNull()

    const afterRetarget = helper.normalizeOutput(live, retargetedOutput)
    const afterPatch = afterRetarget.patches[0]
    const reportedAfterRetarget =
      afterPatch?.op === 'entry.add' && afterPatch.entry.kind === 'tool'
        ? afterPatch.entry.locations[0]!.path
        : ''
    expect(reportedAfterRetarget).toBe('Z:\\repo\\secret.txt')
    expect(
      withinResolvedScope(
        { level: 'edit', web: false },
        CANONICAL_REPO,
        { toolKind: 'edit', locations: [reportedAfterRetarget] },
        'win32',
        [],
        undefined,
        {
          realpath: (v) => v.replace(/^Z:\\/i, '\\\\other-server\\other-share\\'),
          lstat: () => ({ isSymbolicLink: () => false }),
        },
      ),
    ).toBe(false)
  })

  it('emits the CLAUDE.md plain-UNC notice once on Windows Claude Code and skips mapped/WSL/non-Windows', async () => {
    const resolver = new MappedDriveResolver({ platform: 'win32' })
    const makeHelper = (platform: 'win32' | 'darwin', hasClaudeMd: boolean) =>
      new SessionMappedCwd({
        platform,
        resolver,
        preferredRoots: () => [],
        hasClaudeInstructions: async () => hasClaudeMd,
      })

    // Plain SMB UNC + CLAUDE.md + Claude Code on Windows -> emits once.
    const live = makeLive(makeRecord())
    const helper = makeHelper('win32', true)
    const first = await helper.claudeUncNoticePatch(live, CANONICAL_REPO, () => 'n1')
    expect(first?.op).toBe('entry.add')
    if (first?.op === 'entry.add' && first.entry.kind === 'notice') {
      expect(first.entry.severity).toBe('info')
      expect(first.entry.noticeCopy).toEqual({ kind: 'claude_unc_instructions_skipped' })
    }
    // Second call on same session does not duplicate.
    await expect(helper.claudeUncNoticePatch(live, CANONICAL_REPO, () => 'n2')).resolves.toBeNull()

    // Mapped drive launchCwd -> no notice.
    await expect(
      helper.claudeUncNoticePatch(makeLive(makeRecord()), MAPPED_REPO, () => 'n3'),
    ).resolves.toBeNull()

    // WSL UNC paths are excluded.
    await expect(
      helper.claudeUncNoticePatch(
        makeLive(makeRecord({ projectPath: '\\\\wsl$\\Ubuntu\\repo' })),
        '\\\\wsl$\\Ubuntu\\repo',
        () => 'n4',
      ),
    ).resolves.toBeNull()
    await expect(
      helper.claudeUncNoticePatch(
        makeLive(makeRecord({ projectPath: '\\\\wsl.localhost\\Ubuntu\\repo' })),
        '\\\\wsl.localhost\\Ubuntu\\repo',
        () => 'n5',
      ),
    ).resolves.toBeNull()

    // Non-Claude agent -> no notice.
    await expect(
      helper.claudeUncNoticePatch(
        makeLive(makeRecord({ agentId: 'codex' })),
        CANONICAL_REPO,
        () => 'n6',
      ),
    ).resolves.toBeNull()

    // No CLAUDE.md in folder -> no notice.
    await expect(
      makeHelper('win32', false).claudeUncNoticePatch(
        makeLive(makeRecord()),
        CANONICAL_REPO,
        () => 'n7',
      ),
    ).resolves.toBeNull()

    // Non-Windows -> no notice.
    await expect(
      makeHelper('darwin', true).claudeUncNoticePatch(
        makeLive(makeRecord()),
        CANONICAL_REPO,
        () => 'n8',
      ),
    ).resolves.toBeNull()
  })
})

describe('SessionManager Windows mapped drive lifecycle (#1457)', () => {
  let dir = ''
  const managers: SessionManager[] = []

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mapped-cwd-'))
  })

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      manager.shutdown()
      await manager.flush()
    }
    await rm(dir, { recursive: true, force: true })
  })

  async function createHarness(options: {
    driveTarget: () => string | Error
    mappedRoots?: readonly MappedDriveRoot[]
    hasClaudeInstructions?: boolean
    preseedSessions?: SessionRecord[]
  }) {
    if (options.preseedSessions) {
      const seed = sessionsFile(dir, () => {})
      seed.save({ version: 1, sessions: options.preseedSessions })
      await seed.flush()
    }

    const targets = new Map<string, SessionTarget>()
    const newCalls: Array<{ cwd: string; options?: SessionOptions }> = []
    const resumeCalls: Array<{ sessionId: string; cwd: string; options?: SessionOptions }> = []
    let nextAcp = 0

    const connection = {
      isClosed: false,
      closed: new Promise<void>(() => {}),
      close: () => {},
      reopen: () => {},
      register: (id: string, target: SessionTarget) => void targets.set(id, target),
      unregister: (id: string) => void targets.delete(id),
      newSession: async (cwd: string, sessionOptions?: SessionOptions) => {
        newCalls.push({ cwd, options: sessionOptions })
        return { sessionId: `acp-${++nextAcp}`, config: [] }
      },
      resumeSession: async (sessionId: string, cwd: string, sessionOptions?: SessionOptions) => {
        resumeCalls.push({ sessionId, cwd, options: sessionOptions })
        return { sessionId, config: [] }
      },
      closeSession: async () => {},
      cancel: async () => {},
      collect: async () => [],
      prompt: async () => ({ stopReason: 'end_turn', tokens: null, models: [] }),
    } as unknown as AgentConnection

    const capabilities = {
      loadSession: false,
      resumeSession: true,
      closeSession: true,
      listSessions: false,
      ownTitles: null,
      prompt: { image: false, audio: false, embeddedContext: false },
    }
    const runtime = { agentId: 'claude-code' as AgentId, connection, init: { capabilities } }
    const agents = {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      name: () => 'Claude Code',
      status: () => ({ id: 'claude-code' as AgentId, state: 'ready', capabilities, limits: [] }),
      runtime: () => runtime,
      ensureReady: async () => runtime,
      runningConfig: () => null,
      environmentConfig: () => dir,
      signedIn: () => {},
      authRequired: () => {},
      sessionsChanged: () => {},
      whileOpening: <T>(_id: AgentId, opening: Promise<T>) => opening,
      restoreConfig: (_id: AgentId, config: ConfigOption[]) => config,
      hasContext: () => false,
      refreshLimits: async () => {},
      onExit: () => () => {},
      onSignedIn: () => () => {},
      onAccountChanged: () => () => {},
    } as unknown as AgentManager

    const events = new Proxy({} as Record<string, unknown>, {
      get: (of, key) => of[key as string] ?? (() => {}),
    }) as unknown as SessionEvents

    const resolver = new MappedDriveResolver({
      platform: 'win32',
      realpath: async (value) => {
        const target = options.driveTarget()
        if (target instanceof Error) throw target
        if (/^z:\\/i.test(value)) {
          return value.slice(3) ? `${target}\\${value.slice(3)}` : target
        }
        return value
      },
    })

    const sessions = new SessionManager({
      file: sessionsFile(dir, () => {}),
      returned: returnedFile(dir, () => {}),
      threads: null,
      agents,
      projects: {
        list: () => [],
        resolveDirectory: async (folder: string) => folder,
        add: async () => {},
        findPrimary: () => undefined,
        mappedDriveRoots: () => options.mappedRoots ?? [MAPPING],
      } as unknown as Projects,
      scratch: {
        contains: () => false,
        create: async () => dir,
        removeIfEmpty: async () => {},
      } as unknown as ScratchFolders,
      diagnostics: new Diagnostics(),
      git: () => null,
      events,
      platform: 'win32',
      mappedDriveResolver: resolver,
      hasClaudeInstructions: async () => options.hasClaudeInstructions === true,
      reportsDir: path.join(dir, 'reports'),
      settings: () =>
        ({
          startModes: {},
          sessionTitles: false,
          promptSuggestions: false,
          startedSessions: { working: 5, reports: 10, unarchived: null },
        }) as ReturnType<ConstructorParameters<typeof SessionManager>[0]['settings']>,
      portOpen: () => true,
    } as ConstructorParameters<typeof SessionManager>[0])

    managers.push(sessions)
    await sessions.load()
    return { sessions, targets, newCalls, resumeCalls }
  }

  it('starts new sessions on verified drive cwd, normalizes tool paths, and fails closed on mid-session retarget', async () => {
    let target: string | Error = '\\\\server\\share'
    const h = await createHarness({
      driveTarget: () => target,
      hasClaudeInstructions: true,
    })

    const created = await h.sessions.create({
      agentId: 'claude-code',
      projectPath: CANONICAL_REPO,
    })
    // Wait for background start() to complete.
    const opened = await h.sessions.open(created.id)
    expect(h.newCalls).toHaveLength(1)
    expect(h.newCalls[0]!.cwd).toBe(MAPPED_REPO)
    expect(h.newCalls[0]!.options?.canonicalCwd).toBe(CANONICAL_REPO)
    expect(opened.session.projectPath).toBe(CANONICAL_REPO)

    // No plain-UNC CLAUDE.md notice because session launched on mapped drive Z:\repo.
    expect(
      opened.entries.some(
        (entry) =>
          entry.kind === 'notice' && entry.noticeCopy?.kind === 'claude_unc_instructions_skipped',
      ),
    ).toBe(false)

    // Agent-reported tool path on Z:\repo is normalized back to canonical UNC.
    const sessionTarget = h.targets.get('acp-1')!
    sessionTarget.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'tool',
            id: 'tool-1',
            title: 'Edit',
            toolKind: 'edit',
            status: 'completed',
            locations: [{ path: 'Z:\\repo\\src\\index.ts' }],
            content: [
              { type: 'diff', path: 'Z:\\repo\\src\\index.ts', oldText: 'a', newText: 'b' },
            ],
            permission: null,
            permissionResult: null,
          },
        },
      ],
      effects: [],
    })
    const afterTool = await h.sessions.open(created.id)
    const tool1 = afterTool.entries.find((e) => e.id === 'tool-1')
    expect(tool1?.kind).toBe('tool')
    if (tool1?.kind === 'tool') {
      expect(tool1.locations).toEqual([{ path: '\\\\server\\share\\repo\\src\\index.ts' }])
      expect(tool1.content[0]).toMatchObject({
        type: 'diff',
        path: '\\\\server\\share\\repo\\src\\index.ts',
      })
    }

    // Now retarget Z: mid-session to a different share and deliver a permission request referencing Z:.
    target = '\\\\other-server\\other-share'
    const controller = new AbortController()
    const request: PermissionRequest = {
      toolCallId: 'c2',
      toolEntryId: 'tool-retarget',
      options: [
        { id: 'allow', name: 'Allow', kind: 'allow_once' },
        { id: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
      output: {
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'tool',
              id: 'tool-retarget',
              title: 'Edit',
              toolKind: 'edit',
              status: 'in_progress',
              locations: [{ path: 'Z:\\repo\\secret.txt' }],
              content: [],
              permission: {
                requestId: 'req-1',
                options: [
                  { id: 'allow', name: 'Allow', kind: 'allow_once' },
                  { id: 'reject', name: 'Reject', kind: 'reject_once' },
                ],
              },
              permissionResult: null,
            },
          },
        ],
        effects: [],
      },
    }
    const pendingPerm = sessionTarget.requestPermission(request, controller.signal)
    await vi.waitFor(async () => {
      const duringPerm = await h.sessions.open(created.id)
      const retargetEntry = duringPerm.entries.find((e) => e.id === 'tool-retarget')
      expect(retargetEntry?.kind).toBe('tool')
      if (retargetEntry?.kind === 'tool') {
        // Must NOT have been rewritten to \\server\share\repo\secret.txt!
        expect(retargetEntry.locations).toEqual([{ path: 'Z:\\repo\\secret.txt' }])
      }
    })
    controller.abort()
    await pendingPerm.catch(() => {})
  })

  it.each([
    ['relative', '..\\..\\team\\repo\\x'],
    ['encoded ACP', '/Z%3A/repo/../repo/x'],
  ])('requires confirmation for %s traversal on a drive mapped below the share', async (_, raw) => {
    const share = '\\\\server\\share\\team'
    const projectPath = share + '\\repo'
    const record = makeRecord({
      projectPath,
      launchCwd: MAPPED_REPO,
      origin: 'task',
      permissionPolicy: { source: 'explicit', level: 'accept-edits' },
    })
    const { sessions, targets, resumeCalls } = await createHarness({
      driveTarget: () => share,
      preseedSessions: [record],
    })
    await sessions.open(record.id)
    expect(resumeCalls[0]?.cwd).toBe(MAPPED_REPO)
    const target = targets.get(record.acpSessionId)!
    const real = vi
      .spyOn(realpathSync, 'native')
      .mockImplementation(((value: string) =>
        value.replace(/^Z:\\/i, share + '\\')) as typeof realpathSync.native)
    const ask = async (toolCallId: string, location: string) => {
      const { output, entryId } = mapPermissionToolCall(
        { toolCallId, title: 'Edit', kind: 'edit', locations: [{ path: location }] },
        { ...target.context(), platform: 'win32' },
      )
      const abort = new AbortController()
      let settled = false
      const result = target
        .requestPermission(
          {
            toolCallId,
            toolEntryId: entryId,
            options: [
              { id: 'allow', kind: 'allow_once', name: 'Allow' },
              { id: 'reject', kind: 'reject_once', name: 'Reject' },
            ],
            output,
          },
          abort.signal,
        )
        .finally(() => {
          settled = true
        })
      try {
        await vi.waitFor(async () => {
          const pending = (await sessions.requests(record.id)).entries
          expect(settled || pending.some((entry) => entry.id === entryId)).toBe(true)
        })
        return settled ? await result : 'waits'
      } finally {
        abort.abort()
        await result.catch(() => {})
      }
    }
    try {
      expect(await ask('normal', 'Z:\\repo\\ok')).toEqual({ optionId: 'allow' })
      expect(await ask('ambiguous', raw)).toBe('waits')
    } finally {
      real.mockRestore()
    }
  })

  it('keeps legacy sessions without launchCwd on canonical UNC and emits one-time CLAUDE.md notice', async () => {
    const legacy = makeRecord({ id: 'legacy-1', acpSessionId: 'acp-legacy' })
    const h = await createHarness({
      driveTarget: () => '\\\\server\\share',
      hasClaudeInstructions: true,
      preseedSessions: [legacy],
    })

    await h.sessions.open('legacy-1')
    // Legacy session must resume with canonical UNC even though Z: is mapped and connected.
    expect(h.resumeCalls).toHaveLength(1)
    expect(h.resumeCalls[0]!.cwd).toBe(CANONICAL_REPO)
    expect(h.resumeCalls[0]!.options?.canonicalCwd).toBeUndefined()

    await vi.waitFor(async () => {
      const snap = await h.sessions.open('legacy-1')
      const notices = snap.entries.filter(
        (entry) =>
          entry.kind === 'notice' && entry.noticeCopy?.kind === 'claude_unc_instructions_skipped',
      )
      expect(notices).toHaveLength(1)
    })
  })

  it('keeps additional directory grants on UNC when the session launches on a mapped drive', async () => {
    const extra = '\\\\server\\share\\extra'
    const h = await createHarness({
      driveTarget: () => MAPPING.shareRoot,
      preseedSessions: [makeRecord({ launchCwd: MAPPED_REPO, folders: [CANONICAL_REPO, extra] })],
    })
    await h.sessions.open('s1')
    expect(h.resumeCalls[0]).toMatchObject({
      cwd: MAPPED_REPO,
      options: { canonicalCwd: CANONICAL_REPO, additionalDirectories: [extra] },
    })
  })

  it('resumes mapped sessions with verified drive cwd and falls back to UNC when disconnected', async () => {
    let target: string | Error = '\\\\server\\share'
    const mapped = makeRecord({
      id: 'mapped-1',
      acpSessionId: 'acp-mapped',
      launchCwd: MAPPED_REPO,
    })
    const mappedDisconnected = makeRecord({
      id: 'mapped-2',
      acpSessionId: 'acp-mapped-2',
      launchCwd: MAPPED_REPO,
    })
    const h = await createHarness({
      driveTarget: () => target,
      hasClaudeInstructions: false,
      preseedSessions: [mapped, mappedDisconnected],
    })

    await h.sessions.open('mapped-1')
    expect(h.resumeCalls[0]!.cwd).toBe(MAPPED_REPO)
    expect(h.resumeCalls[0]!.options?.canonicalCwd).toBe(CANONICAL_REPO)

    target = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    await h.sessions.open('mapped-2')
    expect(h.resumeCalls[1]!.cwd).toBe(CANONICAL_REPO)
    expect(h.resumeCalls[1]!.options?.canonicalCwd).toBeUndefined()
  })
})
