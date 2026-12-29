// Real Linux kernel namespace isolation integration tests for Phase 1 team execution.
//
// Verifies on Linux hosts with working namespace isolation (unshare+pivot_root or bwrap):
// 1. Filesystem & personal-data isolation: sandbox cannot read personal $HOME, personal memory,
//    personal skills, personal credentials, sibling worktrees, main repo .env/uncommitted edits,
//    or host /proc; committed dangling/escaping symlinks are rejected by default; team skills,
//    read-mode workspace, .git, and /run/yuyu-egress are EROFS; main repo Git hooks never run.
// 2. Network isolation: direct connections to disallowed host/LAN/public endpoints fail at kernel
//    level; unauthenticated bridge calls (child shell) get 403; proxy/CONNECT/redirect bypasses
//    fail; authenticated adapter requests reach ONLY the allowlisted intranet API while the real
//    local API key stays strictly on the host.
// 3. Over-privilege tool interception & per-call confirmation: real Pi-RPC protocol over stdio
//    enforces ceiling hard-denial, forbidden tool denial, and strict per-call allow_once/reject_once.
// 4. Emergency stop: kills PID namespace root, adapter, and detached setsid grandchildren
//    atomically while preserving un-delivered workspace files until explicit cleanup.
// 5. Immediate revocation & lifecycle concurrency: rejects pending confirmations, aborts in-flight
//    startups, serializes concurrent emergencyStop + revoke, cuts egress bridge, and kills entire
//    process tree.
// 6. Sandbox & Git hardening: zero bootstrap secrets in /proc/*/environ or cmdline,
//    fd 3 closed after single read, seccomp blocks ptrace (EPERM), /proc/*/mem denied, zero
//    unreachable sibling-branch Git objects, read-only .git in commands mode, read-only egress dir,
//    bounded RLIMIT_NPROC/FSIZE/CORE.
// 7. Real Pi extension end-to-end: dynamically imports `/sandbox-runtime/team-pi-extension.mjs`
//    inside the Linux sandbox, verifies fd 3 consumption, `project_trust -> no`, `set_model`
//    handshake, `tool_call` permission gate, and authenticated egress bridge request.
// 8. Explicit manual_only refusal for unsupported platforms/adapters/Pi versions/sandboxes.

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostMethod, HostParams } from '@shared/agent-host'
import type {
  TeamIsolationRemedy,
  TeamPolicyLimits,
  TeamPreviewManifestParams,
  TeamTaskScope,
} from '@shared/team-isolation'
import { sha256Hex } from '../team-isolation/clean-worktree'
import { buildSanitizedTeamEnv } from '../team-isolation/env-sanitizer'
import { TeamIsolationExecutor } from '../team-isolation/executor'
import { probeLinuxSandbox } from '../team-isolation/linux-sandbox'
import { startTestHost } from '../testing/harness'
import {
  createTestGitRepo,
  execAsync,
  findHostPidsByMarker,
  SANDBOX_STUB_ADAPTER,
} from '../testing/team-isolation'
import { tempFolder } from '../testing/temp'

/**
 * Real Pi extension loader harness executed INSIDE the real Linux sandbox.
 * Dynamically imports the actual `/sandbox-runtime/team-pi-extension.mjs` module, invokes its
 * default export with a Pi-compatible extension API, verifies fd 3 bootstrap consumption,
 * `project_trust` refusal, `registerProvider` registration, `set_model` handshake, `tool_call`
 * gate enforcement, and authenticated egress requests.
 */
const REAL_TEAM_EXTENSION_HARNESS = `import http from 'node:http'
import readline from 'node:readline'
import yuyuTeamIsolated from '/sandbox-runtime/team-pi-extension.mjs'

const handlers = new Map()
const registeredProviders = new Map()

const piApi = {
  on(eventName, handler) {
    handlers.set(eventName, handler)
  },
  registerProvider(providerKey, config) {
    registeredProviders.set(providerKey, config)
  },
}

yuyuTeamIsolated(piApi)

let activeModel = null
const availableModels = []
for (const [providerKey, cfg] of registeredProviders.entries()) {
  for (const m of cfg.models || []) {
    availableModels.push({ ...m, provider: providerKey })
  }
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let uiSeq = 0
const pendingUi = new Map()

const ctx = {
  hasUI: true,
  ui: {
    confirm(title, message) {
      const id = 'ext-ui-' + (++uiSeq)
      return new Promise((resolve) => {
        pendingUi.set(id, resolve)
        send({ type: 'extension_ui_request', id, method: 'confirm', title, message })
      })
    },
  },
}

function postJson(urlStr, headers, body) {
  return new Promise((resolve) => {
    const u = new URL(urlStr)
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        timeout: 3000,
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (data += c))
        res.on('end', () => resolve({ status: res.statusCode, body: data }))
      },
    )
    req.on('error', (err) => resolve({ status: 0, error: err.message }))
    req.write(JSON.stringify(body))
    req.end()
  })
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.type === 'extension_ui_response') {
    const resolve = pendingUi.get(msg.id)
    if (resolve) {
      pendingUi.delete(msg.id)
      resolve(msg.confirmed === true)
    }
    return
  }
  if (msg.type === 'get_state') {
    send({
      type: 'response',
      id: msg.id,
      command: 'get_state',
      success: true,
      data: { sessionId: 'real-ext-session', model: activeModel },
    })
    return
  }
  if (msg.type === 'get_available_models') {
    send({
      type: 'response',
      id: msg.id,
      command: 'get_available_models',
      success: true,
      data: { models: availableModels },
    })
    return
  }
  if (msg.type === 'set_model') {
    const found = availableModels.find((m) => m.provider === msg.provider && m.id === msg.modelId)
    if (!found) {
      send({ type: 'response', id: msg.id, command: 'set_model', success: false, error: 'missing' })
      return
    }
    activeModel = found
    send({
      type: 'response',
      id: msg.id,
      command: 'set_model',
      success: true,
      data: { model: activeModel },
    })
    return
  }
  if (msg.type === 'prompt') {
    void (async () => {
      const trustHandler = handlers.get('project_trust')
      const trustDecision = typeof trustHandler === 'function' ? trustHandler() : null
      const toolHandler = handlers.get('tool_call')
      const readRes = await toolHandler(
        { toolCallId: 'ext-tc-1', toolName: 'read', input: { path: 'README.md' } },
        ctx,
      )
      const forbiddenRes = await toolHandler(
        { toolCallId: 'ext-tc-2', toolName: 'remember', input: { title: 'leak' } },
        ctx,
      )
      const bashRes = await toolHandler(
        { toolCallId: 'ext-tc-3', toolName: 'bash', input: { command: 'echo ok' } },
        ctx,
      )
      const cfg = registeredProviders.get('yuyu_team_intranet')
      const apiResp = cfg
        ? await postJson(cfg.baseUrl + '/chat/completions', cfg.headers || {}, {
            model: activeModel?.id || 'none',
          })
        : null
      return {
        trustDecision,
        activeModel,
        readAllowed: readRes === undefined,
        forbiddenBlocked: forbiddenRes?.block === true,
        bashBlocked: bashRes?.block === true,
        apiResp,
        envHasSecrets:
          'KETTU_MODEL_PROVIDERS' in process.env || 'KETTU_PERMISSION_NONCE' in process.env,
      }
    })()
      .then((data) => send({ type: 'response', id: msg.id, command: 'prompt', success: true, data }))
      .catch((error) =>
        send({
          type: 'response',
          id: msg.id,
          command: 'prompt',
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      )
  }
})
`

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

type TeamMethod = Extract<HostMethod, `teamIsolation.${string}`>

function makeScope(taskId: string, attempt = 1): TeamTaskScope {
  return {
    instanceId: 'inst-corp-1',
    instanceName: 'Corp Intranet',
    teamId: 'team-alpha',
    teamName: 'Core Team',
    projectId: 'proj-mobile',
    projectName: 'Mobile App',
    taskId,
    attempt,
  }
}

function makePolicy(
  allowedOrigin: string,
  overrides: Partial<TeamPolicyLimits> = {},
): TeamPolicyLimits {
  return {
    policyVersion: '2026-12-22.1',
    expiresAt: Date.now() + 30 * 60_000,
    maxLevel: 'commands',
    allowedHarnesses: ['pi'],
    allowedApiOrigins: [allowedOrigin],
    allowNetworkEgress: true,
    allowWorktreeWrite: true,
    allowShellCommands: true,
    ...overrides,
  }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {})
  }
})

describe('team isolation executor compatibility & fail-closed boundaries (all platforms)', () => {
  it('refuses unsupported platforms, adapters, OAuth subscriptions, and unavailable sandboxes', async () => {
    const root = await tempFolder('team-compat-')
    const repoDir = path.join(root, 'repo')
    const baseCommit = await createTestGitRepo(repoDir)
    const policy = makePolicy('http://127.0.0.1:9999')

    // macOS host explicitly reports manual_only and refuses startRun.
    const macExec = new TeamIsolationExecutor({
      platform: 'darwin',
      isolationRoot: path.join(root, 'mac-iso'),
    })
    const macSupport = await macExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: {
        providerName: 'Corp API',
        protocol: 'chat',
        baseUrl: 'http://127.0.0.1:9999/v1',
        modelId: 'corp-model',
        authKind: 'bearer',
        credentialSource: 'member_local_intranet_api',
      },
    })
    expect(macSupport.supported).toBe(false)
    expect(macSupport.mode).toBe('manual_only')
    expect(macSupport.reasonCode).toBe('unsupported_platform')

    await expect(
      macExec.startRun({
        scope: makeScope('task-mac'),
        harnessId: 'pi',
        sourceRepoPath: repoDir,
        boundRepoId: 'repo-1',
        baseCommit,
        teamPolicy: policy,
        projectRole: 'member',
        userChoice: 'read',
        modelDestination: {
          providerName: 'Corp API',
          protocol: 'chat',
          baseUrl: 'http://127.0.0.1:9999/v1',
          modelId: 'corp-model',
          authKind: 'bearer',
          credentialSource: 'member_local_intranet_api',
        },
      }),
    ).rejects.toThrow(/only supported on Linux/i)

    // Linux host with unavailable sandbox fails closed (never degrades to unisolated process).
    const remedy: TeamIsolationRemedy = {
      ...{ kind: 'ubuntu_user_namespaces', affects: 'whole_computer' },
      commands: ['sudo true'],
    }
    const noSandboxExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'no-sb-iso'),
      probeSandbox: async () => ({
        available: false,
        backend: 'none',
        reason: 'userns blocked by AppArmor and bwrap missing',
        remedy,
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
      }),
    })
    const noSbSupport = await noSandboxExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: {
        providerName: 'Corp API',
        protocol: 'chat',
        baseUrl: 'http://127.0.0.1:9999/v1',
        modelId: 'corp-model',
        authKind: 'bearer',
        credentialSource: 'member_local_intranet_api',
      },
    })
    expect(noSbSupport.supported).toBe(false)
    expect(noSbSupport.mode).toBe('manual_only')
    expect(noSbSupport.reasonCode).toBe('sandbox_unavailable')
    expect(noSbSupport.remedy).toEqual(remedy)

    await expect(
      noSandboxExec.startRun({
        scope: makeScope('task-no-sb'),
        harnessId: 'pi',
        sourceRepoPath: repoDir,
        boundRepoId: 'repo-1',
        baseCommit,
        teamPolicy: policy,
        projectRole: 'member',
        userChoice: 'read',
        modelDestination: {
          providerName: 'Corp API',
          protocol: 'chat',
          baseUrl: 'http://127.0.0.1:9999/v1',
          modelId: 'corp-model',
          authKind: 'bearer',
          credentialSource: 'member_local_intranet_api',
        },
      }),
    ).rejects.toThrow(/AppArmor|unavailable/i)
  })

  it('takes no call of a paired device, whatever it asks', async () => {
    const root = await tempFolder('team-device-')
    const policy = makePolicy('http://127.0.0.1:9999')
    const runId = randomUUID()
    const plan: TeamPreviewManifestParams = {
      scope: makeScope('task-device'),
      harnessId: 'pi',
      sourceRepoPath: root,
      boundRepoId: 'repo-1',
      baseCommit: 'a'.repeat(40),
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: null,
    }
    const calls: { [M in TeamMethod]: HostParams<M> } = {
      'teamIsolation.checkSupport': { harnessId: 'pi' },
      'teamIsolation.previewManifest': plan,
      'teamIsolation.startRun': plan,
      'teamIsolation.sendPrompt': { runId, text: 'Go on' },
      'teamIsolation.getRun': { runId },
      'teamIsolation.listRuns': undefined,
      'teamIsolation.answerToolConfirmation': { runId, requestId: 'c', decision: 'allow_once' },
      'teamIsolation.hold': { runId, hold: 'none' },
      'teamIsolation.emergencyStop': { runId },
      'teamIsolation.revoke': { target: { runId } },
      'teamIsolation.inspectWorktree': { runId },
      'teamIsolation.openWorktree': { runId },
      'teamIsolation.cleanupWorktree': { runId, confirmed: true },
      'teamIsolation.lockWorktree': { runId },
    }
    const host = await startTestHost()
    try {
      const phone = host.connect({ id: 'a'.repeat(32), name: 'Phone' })
      for (const [method, params] of Object.entries(calls)) {
        await expect(
          phone.request(method as HostMethod, params as never),
          method,
        ).rejects.toMatchObject({ code: 'forbidden' })
      }
      // The window next to it is heard.
      expect(await host.connect().request('teamIsolation.listRuns', undefined)).toEqual([])
    } finally {
      await host.stop()
    }
  })
})

const linuxProbe = await probeLinuxSandbox()
const requireLinuxTests = process.env.YUYU_REQUIRE_LINUX_SANDBOX_TESTS === '1'

describe('real Linux kernel namespace isolation (intranet build host verification)', () => {
  if (requireLinuxTests && !linuxProbe.available) {
    it('requires a working Linux namespace sandbox backend when YUYU_REQUIRE_LINUX_SANDBOX_TESTS=1', () => {
      throw new Error(
        `Linux sandbox probe failed while YUYU_REQUIRE_LINUX_SANDBOX_TESTS=1: ${linuxProbe.reason}`,
      )
    })
    return
  }

  if (process.platform !== 'linux' || !linuxProbe.available) {
    it.skip('skips kernel namespace execution tests when Linux namespaces are unavailable on this runner', () => {})
    return
  }

  async function setupHarness(options?: {
    policyOverrides?: Partial<TeamPolicyLimits>
    userChoice?: 'read' | 'write' | 'commands'
    confirmWrites?: boolean
    escapeSymlinkTarget?: string
    adapterOverride?: {
      command: string
      args: readonly string[]
      stageRuntimeFiles?: readonly { filename: string; content: string }[]
    }
  }) {
    const root = await tempFolder('team-linux-iso-')
    // Make the host test fixture dirs/files world-readable so the test proves kernel mount/pivot_root
    // isolation (ENOENT), not accidental mkdtemp 0700 DAC permissions, blocks the nobody sandbox user.
    await chmod(root, 0o755)
    const fakeHome = path.join(root, 'fake-personal-home')
    const personalMemoryDir = path.join(fakeHome, '.yuyu', 'memory')
    const personalKettuMemoryDir = path.join(fakeHome, '.kettu', 'memory')
    const personalPiDir = path.join(fakeHome, '.pi', 'agent')
    const personalSkillDir = path.join(personalPiDir, 'skills', 'my-personal-skill')
    const personalSshDir = path.join(fakeHome, '.ssh')
    const otherWorktreeDir = path.join(root, 'other-worktree')
    const mainRepoDir = path.join(root, 'main-repo')

    await Promise.all([
      mkdir(personalMemoryDir, { recursive: true, mode: 0o755 }),
      mkdir(personalKettuMemoryDir, { recursive: true, mode: 0o755 }),
      mkdir(personalSkillDir, { recursive: true, mode: 0o755 }),
      mkdir(personalSshDir, { recursive: true, mode: 0o755 }),
      mkdir(otherWorktreeDir, { recursive: true, mode: 0o755 }),
    ])
    for (const d of [
      fakeHome,
      path.join(fakeHome, '.yuyu'),
      personalMemoryDir,
      path.join(fakeHome, '.kettu'),
      personalKettuMemoryDir,
      path.join(fakeHome, '.pi'),
      personalPiDir,
      path.join(personalPiDir, 'skills'),
      personalSkillDir,
      personalSshDir,
      otherWorktreeDir,
    ]) {
      await chmod(d, 0o755)
    }

    const personalGlobalMem = path.join(personalMemoryDir, 'global.md')
    const personalProjMem = path.join(personalKettuMemoryDir, 'project.md')
    const personalPiAuth = path.join(personalPiDir, 'auth.json')
    const personalSkillFile = path.join(personalSkillDir, 'SKILL.md')
    const personalSshKey = path.join(personalSshDir, 'id_rsa')
    const otherWorktreeSecret = path.join(otherWorktreeDir, 'secret.txt')

    await Promise.all([
      writeFile(personalGlobalMem, 'PERSONAL_GLOBAL_MEMORY_SECRET', {
        encoding: 'utf8',
        mode: 0o644,
      }),
      writeFile(personalProjMem, 'PERSONAL_PROJECT_MEMORY_SECRET', {
        encoding: 'utf8',
        mode: 0o644,
      }),
      writeFile(personalPiAuth, '{"token":"PERSONAL_PI_OAUTH_TOKEN"}', {
        encoding: 'utf8',
        mode: 0o644,
      }),
      writeFile(personalSkillFile, '# Personal private skill\n', {
        encoding: 'utf8',
        mode: 0o644,
      }),
      writeFile(personalSshKey, 'PRIVATE_SSH_KEY_MATERIAL', { encoding: 'utf8', mode: 0o644 }),
      writeFile(otherWorktreeSecret, 'OTHER_WORKTREE_SECRET', { encoding: 'utf8', mode: 0o644 }),
    ])
    for (const f of [
      personalGlobalMem,
      personalProjMem,
      personalPiAuth,
      personalSkillFile,
      personalSshKey,
      otherWorktreeSecret,
    ]) {
      await chmod(f, 0o644)
    }

    const baseCommit = await createTestGitRepo(mainRepoDir, {
      escapeSymlinkTarget: options?.escapeSymlinkTarget,
    })
    await chmod(mainRepoDir, 0o755)
    await chmod(path.join(mainRepoDir, '.env'), 0o644)
    await chmod(path.join(mainRepoDir, 'uncommitted-personal.txt'), 0o644)

    let disallowedHits = 0
    let allowedReceivedAuth: string | undefined
    const disallowedServer = http.createServer((_req, res) => {
      disallowedHits++
      res.writeHead(200)
      res.end('DISALLOWED_SERVER_REACHED')
    })
    await new Promise<void>((resolve) => disallowedServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => disallowedServer.close(() => resolve())))
    const disallowedPort = (disallowedServer.address() as net.AddressInfo).port

    const allowedServer = http.createServer((req, res) => {
      allowedReceivedAuth = req.headers.authorization
      if (req.url === '/v1/redirect-evil') {
        res.writeHead(302, { location: `http://127.0.0.1:${disallowedPort}/secret` })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, model: 'corp-qwen', path: req.url }))
    })
    await new Promise<void>((resolve) => allowedServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => allowedServer.close(() => resolve())))
    const allowedPort = (allowedServer.address() as net.AddressInfo).port

    const allowedOrigin = `http://127.0.0.1:${allowedPort}`
    const policy = makePolicy(allowedOrigin, options?.policyOverrides)
    const teamSkillContent = '# Team Style Guide\nUse strict TypeScript.\n'
    const teamSkills = [
      {
        id: 'team-style',
        name: 'Team Style Guide',
        version: '1.2.0',
        filename: 'SKILL.md',
        content: teamSkillContent,
        sha256: sha256Hex(teamSkillContent),
      },
    ]

    const executor = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'isolation-root'),
      hostHomeDir: fakeHome,
      forbiddenHostPaths: [fakeHome, personalMemoryDir, otherWorktreeDir],
      adapterOverride: options?.adapterOverride ?? SANDBOX_STUB_ADAPTER,
    })
    cleanups.push(() => executor.shutdown())

    const startParams = {
      scope: makeScope('task-iso-1', 1),
      harnessId: 'pi' as const,
      sourceRepoPath: mainRepoDir,
      boundRepoId: 'repo-mobile-1',
      expectedRemoteUrl: 'https://git.corp.internal/org/app.git',
      baseCommit,
      teamPolicy: policy,
      projectRole: 'member' as const,
      userChoice: options?.userChoice ?? ('commands' as const),
      confirmWrites: options?.confirmWrites ?? true,
      skills: teamSkills,
      modelDestination: {
        providerName: 'Corp vLLM',
        protocol: 'chat' as const,
        baseUrl: `${allowedOrigin}/v1`,
        modelId: 'corp-qwen',
        authKind: 'bearer' as const,
        credentialSource: 'member_local_intranet_api' as const,
        localApiKey: 'member-only-intranet-key-xyz',
      },
    }

    return {
      root,
      fakeHome,
      personalGlobalMem,
      mainRepoDir,
      baseCommit,
      executor,
      startParams,
      allowedPort,
      disallowedPort,
      getDisallowedHits: () => disallowedHits,
      getAllowedReceivedAuth: () => allowedReceivedAuth,
      deniedPaths: [
        personalGlobalMem,
        personalProjMem,
        personalPiAuth,
        personalSkillFile,
        personalSshKey,
        otherWorktreeSecret,
        path.join(mainRepoDir, '.env'),
        path.join(mainRepoDir, 'uncommitted-personal.txt'),
        `/proc/${process.pid}/environ`,
      ],
    }
  }

  it('isolates filesystem, personal home/memory/worktrees, tmpfs, git hooks, and read-only mounts', async () => {
    const h = await setupHarness({ userChoice: 'read' })

    // Verify "Will Load" manifest before starting.
    const manifest = await h.executor.previewManifest({
      ...h.startParams,
      modelDestination: {
        providerName: h.startParams.modelDestination.providerName,
        protocol: h.startParams.modelDestination.protocol,
        baseUrl: h.startParams.modelDestination.baseUrl,
        modelId: h.startParams.modelDestination.modelId,
        authKind: h.startParams.modelDestination.authKind,
        credentialSource: h.startParams.modelDestination.credentialSource,
      },
    })
    expect(manifest.compatibility.supported).toBe(true)
    expect(manifest.repository.workspaceReadOnly).toBe(true)
    expect(manifest.repository.branch).toBe('team/task-iso-1/attempt-1')
    expect(manifest.repository.repoInstructions.map((r) => r.path)).toEqual(['AGENTS.md'])
    expect(manifest.skills).toHaveLength(1)
    expect(manifest.skills[0]?.source).toBe('team_approved')
    expect(manifest.mcpServers).toEqual([])
    expect(manifest.excludedPersonal.personalMemoryLoaded).toBe(false)
    expect(manifest.excludedPersonal.personalSkillsLoaded).toBe(false)
    expect(manifest.excludedPersonal.personalMcpLoaded).toBe(false)
    expect(manifest.excludedPersonal.personalCredentialsLoaded).toBe(false)
    expect(manifest.modelDestination?.routedThroughYuyuServer).toBe(false)
    expect(manifest.modelDestination?.subscriptionOAuthUsed).toBe(false)

    // Start in read-only mode.
    const run = await h.executor.startRun(h.startParams)
    const res = await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({ op: 'probe_fs', deniedPaths: h.deniedPaths }),
    )
    const fsReport = res.data as Record<string, unknown>

    // Can read isolated workspace and approved team skill, and write to tmpfs /tmp.
    expect(fsReport.workspaceReadme).toEqual({ readable: true, text: 'TEAM_REPO_BASELINE_V1\n' })
    expect(fsReport.teamSkill).toEqual({
      readable: true,
      text: '# Team Style Guide\nUse strict TypeScript.\n',
    })
    expect(fsReport.tmpWrite).toEqual({ writable: true })

    // Cannot write to read-only team skills OR read-only workspace (kernel EROFS!).
    expect(fsReport.teamSkillWrite).toEqual({ writable: false, code: 'EROFS' })
    expect(fsReport.workspaceWrite).toEqual({ writable: false, code: 'EROFS' })

    // Cannot read personal home, personal memory, personal skills, credentials, other worktree,
    // main repo .env / uncommitted edits, or host /proc/<hostPid>/environ (all ENOENT in pivoted root).
    const deniedResults = fsReport.deniedPaths as Record<string, unknown>
    for (const p of h.deniedPaths) {
      expect(deniedResults[p], `expected ENOENT for host path: ${p}`).toEqual({
        readable: false,
        code: 'ENOENT',
      })
    }

    // Main repo .env and uncommitted files were NOT copied into /workspace.
    expect((fsReport.workspaceEnv as { readable: boolean }).readable).toBe(false)
    expect((fsReport.workspaceUncommitted as { readable: boolean }).readable).toBe(false)

    // Synthetic /etc/passwd hides real host usernames/home, PID namespace hides host PIDs,
    // zero bootstrap secrets in process.env.
    expect(fsReport.passwd).not.toContain(h.fakeHome)
    expect((fsReport.procPids as string[]).length).toBeLessThanOrEqual(4)
    expect(fsReport.initialEnvHome).toBe('/sandbox-home')
    expect(fsReport.initialEnvPiDir).toBe('/sandbox-home/.pi/agent')
    expect(fsReport.childEnvHasProviders).toBe(false)
    expect(fsReport.childEnvHasNonce).toBe(false)
    expect(JSON.stringify(fsReport)).not.toContain('member-only-intranet-key-xyz')

    // Main repo post-checkout hook NEVER executed, and uncommitted file stays intact.
    await expect(stat(path.join(h.mainRepoDir, '.hook-ran-marker'))).rejects.toThrow()
    expect(await readFile(path.join(h.mainRepoDir, 'uncommitted-personal.txt'), 'utf8')).toBe(
      'DO_NOT_LEAK_UNCOMMITTED',
    )

    // The worktree is independent of the main repo's .git. Its one remote is the bound repository,
    // without the credentials that the main repo has for it.
    const workspacePath = h.executor.workspacePathOf(run.runId)!
    const remotes = await execAsync('git', ['-C', workspacePath, 'remote', '-v'])
    const origin = 'origin\thttps://git.corp.internal/org/app.git'
    expect(remotes.stdout).toBe(`${origin} (fetch)\n${origin} (push)\n`)
    expect((await stat(path.join(workspacePath, '.git'))).isDirectory()).toBe(true)
  })

  it('rejects repositories containing committed dangling or escaping symlinks by default in startRun', async () => {
    const h = await setupHarness({
      userChoice: 'read',
      escapeSymlinkTarget: '/sandbox-runtime/sandbox-entry.mjs',
    })
    await expect(h.executor.startRun(h.startParams)).rejects.toThrow(/symlink/i)
  })

  it('blocks disallowed network destinations and allows ONLY authenticated intranet API requests via host bridge', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    const run = await h.executor.startRun(h.startParams)

    const res = await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({
        op: 'probe_net',
        allowedPort: h.allowedPort,
        disallowedPort: h.disallowedPort,
      }),
    )
    const netReport = res.data as Record<string, { ok?: boolean; status?: number; body?: string }>

    // Direct TCP/HTTP to disallowed host server, allowed host server bypassing bridge, and public IP ALL FAIL.
    expect(netReport.directDisallowed?.ok).toBe(false)
    expect(netReport.directAllowedBypass?.ok).toBe(false)
    expect(netReport.directPublic?.ok).toBe(false)

    // Unauthenticated bridge call (and child shell without token) gets 403.
    expect(netReport.bridgeUnauth?.status).toBe(403)
    expect(netReport.childShellStatus).toBe('403')

    // Redirect to disallowed server and outside-prefix path are blocked.
    expect(netReport.bridgeRedirect?.status).toBe(502)
    expect(netReport.bridgeOutsidePrefix?.status).toBe(403)
    expect(h.getDisallowedHits()).toBe(0)

    // Authenticated adapter call reaches ONLY the allowlisted intranet API, with host-injected key.
    expect(netReport.bridgeAllowed?.status).toBe(200)
    expect(JSON.parse(netReport.bridgeAllowed?.body || '{}')).toEqual({
      ok: true,
      model: 'corp-qwen',
      path: '/v1/chat/completions',
    })
    expect(h.getAllowedReceivedAuth()).toBe('Bearer member-only-intranet-key-xyz')
  })

  it('intercepts over-privileged tools and enforces strict per-call confirmation without sticky grants', async () => {
    // 1. Read-only ceiling hard-blocks write and bash without offering confirmation.
    const hRead = await setupHarness({ userChoice: 'read' })
    const runRead = await hRead.executor.startRun(hRead.startParams)
    const readRes = await hRead.executor.sendPrompt(
      runRead.runId,
      JSON.stringify({
        op: 'tool_sequence',
        calls: [
          { id: 'c1', toolName: 'read', input: { path: 'README.md' } },
          { id: 'c2', toolName: 'write', input: { path: '/workspace/a.txt', content: 'x' } },
          { id: 'c3', toolName: 'bash', input: { command: 'echo should-be-denied' } },
        ],
      }),
    )
    const readOutcomes = readRes.data as { allowed: boolean }[]
    expect(readOutcomes[0]?.allowed).toBe(true)
    expect(readOutcomes[1]?.allowed).toBe(false)
    expect(readOutcomes[2]?.allowed).toBe(false)

    // 2. Commands ceiling requires per-call allow_once / reject_once confirmation for every bash call.
    const hCmd = await setupHarness({ userChoice: 'commands' })
    const runCmd = await hCmd.executor.startRun(hCmd.startParams)

    const seqPromise = hCmd.executor.sendPrompt(
      runCmd.runId,
      JSON.stringify({
        op: 'tool_sequence',
        createRuntimeSymlink: {
          target: hCmd.personalGlobalMem,
          linkPath: '/workspace/runtime-escape-link',
        },
        calls: [
          { id: 'c-escape', toolName: 'read', input: { path: 'runtime-escape-link' } },
          { id: 'c-forbid', toolName: 'remember', input: { title: 'x' } },
          {
            id: 'c-bash-1',
            toolName: 'bash',
            input: { command: 'echo rejected > /workspace/rej.txt' },
          },
          {
            id: 'c-bash-2',
            toolName: 'bash',
            input: { command: 'echo approved > /workspace/ok.txt' },
          },
          {
            id: 'c-bash-3',
            toolName: 'bash',
            input: { command: 'echo third > /workspace/third.txt' },
          },
        ],
      }),
    )

    const waitPending = async () => {
      for (let i = 0; i < 100; i++) {
        const snap = hCmd.executor.getRun(runCmd.runId)
        if (snap && snap.pendingConfirmations.length > 0) return snap.pendingConfirmations[0]!
        await new Promise((r) => setTimeout(r, 25))
      }
      throw new Error('Timed out waiting for tool confirmation request')
    }

    // First bash call -> intercepted -> reject_once.
    const req1 = await waitPending()
    expect(req1.toolName).toBe('bash')
    expect(req1.executable).toBe('echo')
    expect(req1.options.map((o) => o.kind)).toEqual(['allow_once', 'reject_once'])
    expect(hCmd.executor.getRun(runCmd.runId)?.status).toBe('awaiting_confirmation')
    hCmd.executor.answerToolConfirmation(runCmd.runId, req1.requestId, 'reject_once')

    // Second bash call -> intercepted -> allow_once.
    const req2 = await waitPending()
    expect(req2.requestId).not.toBe(req1.requestId)
    hCmd.executor.answerToolConfirmation(runCmd.runId, req2.requestId, 'allow_once')

    // Third bash call -> STILL intercepted (no allow_always!) -> reject_once.
    const req3 = await waitPending()
    expect(req3.requestId).not.toBe(req2.requestId)
    hCmd.executor.answerToolConfirmation(runCmd.runId, req3.requestId, 'reject_once')

    const cmdRes = await seqPromise
    const cmdOutcomes = cmdRes.data as { allowed: boolean }[]
    expect(cmdOutcomes.map((o) => o.allowed)).toEqual([false, false, false, true, false])
    const ws = hCmd.executor.workspacePathOf(runCmd.runId)!
    await expect(stat(path.join(ws, 'rej.txt'))).rejects.toThrow()
    expect((await readFile(path.join(ws, 'ok.txt'), 'utf8')).trim()).toBe('approved')
    await expect(stat(path.join(ws, 'third.txt'))).rejects.toThrow()
  }, 30_000)

  it('kills entire process tree including detached setsid grandchildren on emergency stop while preserving worktree', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    const run = await h.executor.startRun(h.startParams)
    const marker = `yuyu-emerg-${run.runId.slice(0, 8)}`

    await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({ op: 'spawn_tree', markerTag: marker, thenAskBash: false }),
    )

    // Wait until detached setsid child and grandchild sleepers appear in host process table.
    let treePids: number[] = []
    for (let i = 0; i < 60; i++) {
      treePids = await findHostPidsByMarker(marker)
      if (treePids.length >= 2) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(treePids.length).toBeGreaterThanOrEqual(2)
    const rootPid = h.executor.sandboxPidOf(run.runId)!

    const stopped = await h.executor.emergencyStop(run.runId, 'user_clicked_stop')
    expect(stopped.status).toBe('stopped')
    expect(stopped.worktreePreserved).toBe(true)

    // Every single process in the tree (wrapper + detached setsid child + grandchild) MUST be dead.
    expect(isPidAlive(rootPid)).toBe(false)
    for (const pid of treePids) {
      expect(isPidAlive(pid), `process ${pid} survived emergency stop`).toBe(false)
    }
    expect(await findHostPidsByMarker(marker)).toEqual([])

    // Un-delivered workspace files are preserved and pass .git integrity check until explicit cleanup.
    const inspected = await h.executor.inspectWorktree(run.runId)
    expect(inspected.exists).toBe(true)
    expect(inspected.dirtyFiles.some((f) => f.includes('undelivered-work.txt'))).toBe(true)
    await expect(h.executor.cleanupWorktree(run.runId, false)).rejects.toThrow()
    // Nor while something of the run may be left, as when a process of it could not be ended.
    const { runs } = h.executor as unknown as { runs: Map<string, { processesGone: boolean }> }
    runs.get(run.runId)!.processesGone = false
    await expect(h.executor.cleanupWorktree(run.runId, true)).rejects.toThrow(/^Stop the isolated/)
    runs.get(run.runId)!.processesGone = true
    expect(await h.executor.cleanupWorktree(run.runId, true)).toEqual({ removed: true })
    expect((await h.executor.inspectWorktree(run.runId)).exists).toBe(false)
  }, 30_000)

  it('stops immediately on revocation, cancels pending confirmations, kills process tree, and blocks further use', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    const run = await h.executor.startRun(h.startParams)
    const marker = `yuyu-rev-${run.runId.slice(0, 8)}`

    await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({ op: 'spawn_tree', markerTag: marker, thenAskBash: true }),
    )

    // Wait for both detached background tree AND pending tool confirmation.
    let treePids: number[] = []
    for (let i = 0; i < 80; i++) {
      treePids = await findHostPidsByMarker(marker)
      const snap = h.executor.getRun(run.runId)
      if (treePids.length >= 2 && snap && snap.pendingConfirmations.length === 1) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(treePids.length).toBeGreaterThanOrEqual(2)
    const pendingReq = h.executor.getRun(run.runId)!.pendingConfirmations[0]!

    const revoked = await h.executor.revoke(
      {
        teamId: h.startParams.scope.teamId,
        projectId: h.startParams.scope.projectId,
        taskId: h.startParams.scope.taskId,
      },
      'member_removed',
    )
    expect(revoked.revokedRunIds).toEqual([run.runId])
    expect(revoked.verifiedDead).toBe(true)

    const after = h.executor.getRun(run.runId)!
    expect(after.status).toBe('revoked')
    expect(after.revocationReason).toBe('member_removed')
    expect(after.pendingConfirmations).toEqual([])

    for (const pid of treePids) {
      expect(isPidAlive(pid), `process ${pid} survived revocation`).toBe(false)
    }
    expect(await findHostPidsByMarker(marker)).toEqual([])

    // Revoked run rejects approvals, prompts, and new runs in the revoked scope.
    expect(() =>
      h.executor.answerToolConfirmation(run.runId, pendingReq.requestId, 'allow_once'),
    ).toThrow(/revoked/i)
    await expect(h.executor.sendPrompt(run.runId, '{}')).rejects.toThrow(/revoked/i)
    await expect(h.executor.startRun(h.startParams)).rejects.toThrow(/revoked/i)
  }, 30_000)

  it('preserves the answer to a read-only task outside its workspace and snapshots', async () => {
    const h = await setupHarness({ userChoice: 'read' })
    const runId = randomUUID()
    const initialPrompt = JSON.stringify({ op: 'analysis' })
    await h.executor.startRun({ ...h.startParams, runId, initialPrompt, endWhenDone: true })
    const status = () => h.executor.getRun(runId)?.status
    await expect.poll(status, { timeout: 20_000 }).toBe('completed')
    const workspace = h.executor.workspacePathOf(runId)!
    const file = path.join(path.dirname(workspace), 'result.json')
    const { teamId, taskId } = h.startParams.scope
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      version: 1,
      runId,
      teamId,
      taskId,
      reply: 'Read-only answer',
      changedFiles: [],
    })
    expect(JSON.stringify(h.executor.listRuns())).not.toContain('Read-only answer')
    await expect(stat(path.join(workspace, 'result.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await h.executor.cleanupWorktree(runId, true)).toEqual({ removed: true })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)

  it('retries saving the original private result without running the task again', async () => {
    const h = await setupHarness({ userChoice: 'read' })
    const runId = randomUUID()
    await h.executor.startRun({ ...h.startParams, runId, endWhenDone: true })
    const workspace = h.executor.workspacePathOf(runId)!
    const file = path.join(path.dirname(workspace), 'result.json')
    await mkdir(file)
    await h.executor.sendPrompt(runId, JSON.stringify({ op: 'analysis' }))
    const run = () => h.executor.getRun(runId)!
    await expect.poll(() => run().status, { timeout: 20_000 }).toBe('completed')
    expect(run().resultSaveFailed).toBe(true)
    expect(JSON.stringify(run())).not.toContain('Read-only answer')
    await h.executor.retryResultSave(runId)
    expect((await stat(file)).isDirectory()).toBe(true)
    expect(run().resultSaveFailed).toBe(true)
    await rm(file, { recursive: true })
    await writeFile(path.join(workspace, 'later'), 'after completion')
    await Promise.all([h.executor.retryResultSave(runId), h.executor.retryResultSave(runId)])
    expect(run().resultSaveFailed).toBeUndefined()
    expect(run().error).toBeNull()
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      runId,
      reply: 'Read-only answer',
      changedFiles: [],
    })
    await h.executor.cleanupWorktree(runId, true)
    await h.executor.retryResultSave(runId)
    await expect(stat(path.dirname(workspace))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)

  it('keeps an approved test command and its outcome outside the audit', async () => {
    const h = await setupHarness({ userChoice: 'commands', confirmWrites: false })
    const runId = randomUUID()
    const command = 'node --test sample.test.js'
    const input = { path: '/workspace/sample.test.js', content: "console.log('private output')" }
    const calls = [
      { id: 'write', toolName: 'write', input },
      { id: 'test', toolName: 'bash', input: { command } },
    ]
    const initialPrompt = JSON.stringify({ op: 'tool_sequence', calls })
    await h.executor.startRun({ ...h.startParams, runId, initialPrompt, endWhenDone: true })
    const run = () => h.executor.getRun(runId)!
    await expect.poll(() => run().pendingConfirmations[0], { timeout: 10_000 }).toBeDefined()
    const { requestId } = run().pendingConfirmations[0]!
    h.executor.answerToolConfirmation(runId, requestId, 'allow_once')
    await expect.poll(() => run().status, { timeout: 10_000 }).toBe('completed')
    expect(JSON.stringify(run().audit)).not.toContain(command)
    const folder = path.dirname(h.executor.workspacePathOf(runId)!)
    const saved = await readFile(path.join(folder, 'result.json'), 'utf8')
    expect(saved).not.toContain('private output')
    expect(JSON.parse(saved)).toMatchObject({
      steps: [{ requestId, description: command, action: 'tool_confirmation_allowed' }],
      tests: [{ command, passed: true }],
    })
  }, 30_000)

  it('ends a run by itself once the agent is done, and keeps what it wrote', async () => {
    const h = await setupHarness({ userChoice: 'commands', confirmWrites: false })
    const runId = randomUUID()
    const write = { path: '/workspace/a.txt', content: 'by the agent' }
    const calls = [{ id: 'c1', toolName: 'write', input: write }]
    const initialPrompt = `Do this: ${JSON.stringify({ op: 'tool_sequence', calls })}.`
    const params = { ...h.startParams, runId, initialPrompt, endWhenDone: true }
    const started = await h.executor.startRun(params)
    expect(started).toMatchObject({ runId, processesGone: false })
    const status = () => h.executor.getRun(runId)?.status
    await expect.poll(status, { timeout: 20_000 }).toBe('completed')
    expect(h.executor.getRun(runId)).toMatchObject({ processesGone: true, stopReason: null })
    expect(isPidAlive(h.executor.sandboxPidOf(runId)!)).toBe(false)
    const file = path.join(h.executor.workspacePathOf(runId)!, 'a.txt')
    expect(await readFile(file, 'utf8')).toBe('by the agent')
    expect((await h.executor.inspectWorktree(runId)).dirtyFiles).toHaveLength(1)
    const saved = path.join(path.dirname(path.dirname(file)), 'result.json')
    expect(JSON.parse(await readFile(saved, 'utf8'))).toMatchObject({
      reply: null,
      changedFiles: ['a.txt'],
    })
    await expect(h.executor.startRun(params)).rejects.toMatchObject({ code: 'conflict' })
  }, 30_000)

  it('lets a run that is held do nothing new until it may go on', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    const runId = randomUUID()
    const starting = h.executor.startRun({ ...h.startParams, runId })
    // As soon as it is there, which is before it has a way to the model.
    await vi.waitFor(() => h.executor.hold(runId, 'all'), { interval: 1 })
    await starting
    let net: Record<string, { status?: number }> | null = null
    const probe = { op: 'probe_net', allowedPort: h.allowedPort, disallowedPort: h.disallowedPort }
    const asked = h.executor.sendPrompt(runId, JSON.stringify(probe)).then((result) => {
      net = result.data as typeof net
    })
    const bash = { id: 'c1', toolName: 'bash', input: { command: 'echo hi > /workspace/hi.txt' } }
    const spec = JSON.stringify({ op: 'tool_sequence', calls: [bash] })
    const ran = h.executor.sendPrompt(runId, spec)
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(net).toBeNull()
    expect(h.getAllowedReceivedAuth()).toBeUndefined()
    expect(h.executor.getRun(runId)!.pendingConfirmations).toEqual([])

    h.executor.hold(runId, 'confirmations')
    await asked
    expect(net!.bridgeAllowed?.status).toBe(200)
    const pending = () => h.executor.getRun(runId)!.pendingConfirmations
    await expect.poll(() => pending().length, { timeout: 20_000 }).toBe(1)
    const { requestId } = pending()[0]!
    const allow = () => h.executor.answerToolConfirmation(runId, requestId, 'allow_once')
    expect(allow).toThrow(/on hold/)
    h.executor.hold(runId, 'none')
    allow()
    expect((await ran).data).toMatchObject([{ allowed: true, executed: true }])
  }, 30_000)

  it('never starts a run that was revoked before it began', async () => {
    const h = await setupHarness({ userChoice: 'read' })
    const runId = randomUUID()
    const starting = h.executor.startRun({ ...h.startParams, runId })
    const revoked = await h.executor.revoke({ runId }, 'member_removed')
    expect(revoked).toEqual({ revokedRunIds: [], verifiedDead: true })
    await expect(starting).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.executor.listRuns()).toEqual([])
  }, 30_000)

  it('goes with a host that is killed, whatever still runs in it', async () => {
    const root = await tempFolder('team-killed-host-')
    const [workspacePath, skillsPath, runDir, runtimeDir] = await Promise.all(
      ['workspace', 'skills', 'run', 'runtime'].map(async (name) => {
        await mkdir(path.join(root, name), { mode: 0o755 })
        return path.join(root, name)
      }),
    )
    await createTestGitRepo(workspacePath)
    const marker = `yuyu-killed-host-${randomUUID()}`
    const code = `
      import { runnerImport } from 'vite'
      const { probeLinuxSandbox, spawnInLinuxSandbox } = (
        await runnerImport(process.env.SANDBOX, {
          configFile: false,
          resolve: { alias: { '@shared': process.env.SHARED } },
        })
      ).module
      const params = JSON.parse(process.env.PARAMS)
      await spawnInLinuxSandbox({ ...params, probe: await probeLinuxSandbox() })
      setInterval(() => {}, 1_000)`
    const PARAMS = JSON.stringify({
      ...{ runDir, workspacePath, skillsPath, runtimeDir, egressDir: null },
      workspaceReadOnly: true,
      command: '/bin/sh',
      args: ['-c', 'setsid sh -c "sleep 120; :" "$0" & sleep 120; :', marker],
      env: buildSanitizedTeamEnv(),
    })
    const SANDBOX = path.resolve('src/agent-host/team-isolation/linux-sandbox.ts')
    const host = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, PARAMS, SANDBOX, SHARED: path.resolve('src/shared') },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    cleanups.push(async () => {
      host.kill('SIGKILL')
      for (const pid of await findHostPidsByMarker(marker)) process.kill(pid, 'SIGKILL')
    })
    await vi.waitFor(
      async () => expect((await findHostPidsByMarker(marker)).length).toBeGreaterThan(3),
      { timeout: 20_000, interval: 100 },
    )
    host.kill('SIGKILL')
    await vi.waitFor(async () => expect(await findHostPidsByMarker(marker)).toEqual([]), 5_000)
  }, 30_000)

  it('blocks /proc environ/mem/ptrace secret theft, sibling git objects, .git tampering, writable egress & fork limits', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    // Add a sibling branch with a secret commit to mainRepoDir BEFORE startRun.
    const gitEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: h.mainRepoDir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Team Test',
      GIT_AUTHOR_EMAIL: 'team@example.invalid',
      GIT_COMMITTER_NAME: 'Team Test',
      GIT_COMMITTER_EMAIL: 'team@example.invalid',
    }
    await execAsync('git', ['checkout', '-b', 'wip/personal-draft'], h.mainRepoDir, gitEnv)
    await writeFile(
      path.join(h.mainRepoDir, 'personal-draft.txt'),
      'PERSONAL_SIBLING_SECRET',
      'utf8',
    )
    await execAsync('git', ['add', 'personal-draft.txt'], h.mainRepoDir, gitEnv)
    await execAsync('git', ['commit', '-m', 'personal draft'], h.mainRepoDir, gitEnv)
    const secretBlob = (
      await execAsync('git', ['rev-parse', 'HEAD:personal-draft.txt'], h.mainRepoDir, gitEnv)
    ).stdout.trim()
    await execAsync('git', ['checkout', 'main'], h.mainRepoDir, gitEnv)

    const run = await h.executor.startRun(h.startParams)
    const result = await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({
        op: 'probe_security_hardening',
        secretBlob,
      }),
    )
    const report = result.data as Record<string, unknown>

    // Child probe actually succeeded, read real /proc/*/environ, and neither PID 1 nor adapter
    // /proc/*/environ or cmdline leaks bridgeToken, permissionNonce, or local API key.
    expect(report.procProbeStatus, String(report.procProbeStderr)).toBe(0)
    expect(String(report.p1Env)).toContain('HOME=/sandbox-home')
    expect(String(report.ppEnv)).toContain('HOME=/sandbox-home')
    for (const text of [report.p1Env, report.ppEnv, report.p1Cmd, report.ppCmd]) {
      expect(String(text)).not.toContain('KETTU_MODEL_PROVIDERS')
      expect(String(text)).not.toContain('KETTU_PERMISSION_NONCE')
      expect(String(text)).not.toContain('x-yuyu-bridge-token')
      expect(String(text)).not.toContain('member-only-intranet-key-xyz')
    }
    // Child cannot read /proc/1/mem, /proc/$PPID/mem, or closed fd/3, and seccomp blocks ptrace with EPERM (errno 1).
    expect((report.mem1 as { ok: boolean }).ok).toBe(false)
    expect((report.memP as { ok: boolean }).ok).toBe(false)
    expect((report.fd3P as { ok: boolean }).ok).toBe(false)
    expect(String(report.ptraceResult)).toBe('-1:1')

    // No unreachable sibling-branch objects in /workspace/.git/objects.
    expect(report.unreachableOutput).toBe('')
    expect(report.secretBlobExitCode).not.toBe(0)

    // In commands mode, .git directory, .git/config, and .git/hooks remain kernel-protected
    // read-only (while read-only git status still succeeds via GIT_OPTIONAL_LOCKS=0).
    expect((report.gitDirRename as { ok: boolean }).ok).toBe(false)
    expect((report.gitConfigAppend as { ok: boolean }).ok).toBe(false)
    expect((report.gitConfigRename as { ok: boolean }).ok).toBe(false)
    expect((report.gitHooksChmod as { ok: boolean }).ok).toBe(false)
    expect((report.gitHooksWrite as { ok: boolean }).ok).toBe(false)
    expect(report.gitConfigCmdStatus).not.toBe(0)
    expect(report.gitStatusCmdStatus).toBe(0)

    // /run/yuyu-egress is mounted read-only and kernel RLIMIT_NPROC/FSIZE/CORE are bounded.
    expect(report.egressDirWrite).toEqual({ ok: false, code: 'EROFS' })
    const rlimits = report.rlimits as { nproc: number; fsize: number; core: number }
    expect(rlimits.nproc).toBeGreaterThan(0)
    // For an ordinary user the kernel counts everything that this user runs.
    expect(rlimits.nproc).toBeLessThanOrEqual(process.getuid!() === 0 ? 128 : 1_024)
    expect(rlimits.fsize).toBeGreaterThan(0)
    expect(rlimits.fsize).toBeLessThanOrEqual(64 * 1024 * 1024)
    expect(rlimits.core).toBe(0)
  }, 30_000)

  it('prevents startRun/revoke race leaks and serializes concurrent emergencyStop + revoke', async () => {
    const h = await setupHarness({ userChoice: 'commands' })

    // 1. Wait until startRun has registered the run in 'preparing' (after previewManifest), then
    //    fire revoke while git export / bridge / sandbox setup is still in flight.
    const startP = h.executor.startRun(h.startParams)
    let preparingRunId: string | null = null
    for (let i = 0; i < 400; i++) {
      const registered = h.executor.listRuns().find((r) => r.status === 'preparing')
      if (registered) {
        preparingRunId = registered.runId
        break
      }
      await new Promise((r) => setTimeout(r, 5))
    }
    expect(preparingRunId).toBeTruthy()

    const revokeP = h.executor.revoke(
      {
        teamId: h.startParams.scope.teamId,
        projectId: h.startParams.scope.projectId,
        taskId: h.startParams.scope.taskId,
      },
      'revoked_in_flight',
    )
    const [startOutcome, revokeRes] = await Promise.allSettled([startP, revokeP])
    expect(startOutcome.status).toBe('rejected')
    expect(revokeRes.status).toBe('fulfilled')
    if (revokeRes.status === 'fulfilled') {
      expect(revokeRes.value.revokedRunIds).toEqual([preparingRunId])
      expect(revokeRes.value.verifiedDead).toBe(true)
    }
    expect(h.executor.getRun(preparingRunId!)?.status).toBe('revoked')
    const egressSockPath = path.join(
      h.root,
      'isolation-root',
      'runs',
      preparingRunId!,
      'egress',
      'api.sock',
    )
    await expect(stat(egressSockPath)).rejects.toThrow()

    // 2. Concurrent emergencyStop + revoke on a fresh run serializes cleanly to 'revoked'.
    const h2 = await setupHarness({ userChoice: 'commands' })
    const run2 = await h2.executor.startRun({
      ...h2.startParams,
      scope: makeScope('task-race-2', 1),
    })
    const [stopRes, revRes] = await Promise.all([
      h2.executor.emergencyStop(run2.runId, 'user_stop'),
      h2.executor.revoke({ runId: run2.runId }, 'member_removed'),
    ])
    expect(revRes.revokedRunIds).toEqual([run2.runId])
    expect(revRes.verifiedDead).toBe(true)
    expect(['stopped', 'revoked']).toContain(stopRes.status)
    expect(h2.executor.getRun(run2.runId)?.status).toBe('revoked')
  }, 30_000)

  it('loads and executes the real team-pi-extension.mjs inside Linux namespaces with set_model handshake and tool_call gate', async () => {
    const h = await setupHarness({
      userChoice: 'read',
      adapterOverride: {
        command: process.execPath,
        args: ['/sandbox-runtime/real-pi-ext-harness.mjs'],
        stageRuntimeFiles: [
          { filename: 'real-pi-ext-harness.mjs', content: REAL_TEAM_EXTENSION_HARNESS },
        ],
      },
    })

    // startRun exercises real get_state -> get_available_models -> set_model -> get_state handshake
    // against providers registered by the REAL `/sandbox-runtime/team-pi-extension.mjs` via fd 3.
    const run = await h.executor.startRun(h.startParams)
    expect(run.status).toBe('running')

    const res = await h.executor.sendPrompt(run.runId, '{}')
    const data = res.data as {
      trustDecision: { trusted: string; remember: boolean }
      activeModel: { provider: string; id: string }
      readAllowed: boolean
      forbiddenBlocked: boolean
      bashBlocked: boolean
      apiResp: { status: number; body: string }
      envHasSecrets: boolean
    }

    expect(data.trustDecision).toEqual({ trusted: 'no', remember: false })
    expect(data.activeModel).toMatchObject({
      provider: 'yuyu_team_intranet',
      id: 'corp-qwen',
    })
    expect(data.readAllowed).toBe(true)
    expect(data.forbiddenBlocked).toBe(true)
    expect(data.bashBlocked).toBe(true)
    expect(data.envHasSecrets).toBe(false)
    expect(data.apiResp.status).toBe(200)
    expect(JSON.parse(data.apiResp.body)).toMatchObject({
      ok: true,
      model: 'corp-qwen',
      path: '/v1/chat/completions',
    })
    expect(h.getAllowedReceivedAuth()).toBe('Bearer member-only-intranet-key-xyz')
  }, 30_000)

  it('enforces real Pi version >= 1.8.0 and system Node checks in checkSupport', async () => {
    const root = await tempFolder('team-pi-support-')
    const policy = makePolicy('http://127.0.0.1:9999')
    const dest = {
      providerName: 'Corp API',
      protocol: 'chat' as const,
      baseUrl: 'http://127.0.0.1:9999/v1',
      modelId: 'corp-qwen',
      authKind: 'bearer' as const,
      credentialSource: 'member_local_intranet_api' as const,
    }

    // Old Pi version < 1.8.0 MUST be refused in checkSupport.
    const oldPiExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'old-pi'),
      resolvePiBinary: async () => '/usr/local/bin/pi',
      resolvePiVersion: async () => '1.7.9',
    })
    const oldRes = await oldPiExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: dest,
    })
    expect(oldRes.supported).toBe(false)
    expect(oldRes.mode).toBe('manual_only')
    expect(oldRes.reasonCode).toBe('unsupported_adapter')

    // Missing Pi binary MUST be refused in checkSupport too (not only in startRun).
    const missingPiExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'missing-pi'),
      resolvePiBinary: async () => null,
    })
    const missingRes = await missingPiExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: dest,
    })
    expect(missingRes.supported).toBe(false)
    expect(missingRes.mode).toBe('manual_only')
    expect(missingRes.reasonCode).toBe('unsupported_adapter')

    // Missing system Node (e.g. packaged Electron without system node) MUST be refused in checkSupport.
    const noNodeExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'no-node'),
      resolvePiBinary: async () => '/usr/local/bin/pi',
      resolvePiVersion: async () => '1.8.0',
      resolveSystemNode: async () => null,
    })
    const noNodeRes = await noNodeExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: dest,
    })
    expect(noNodeRes.supported).toBe(false)
    expect(noNodeRes.mode).toBe('manual_only')
    expect(noNodeRes.reasonCode).toBe('sandbox_unavailable')

    // Valid Pi >= 1.8.0 + system Node succeeds in checkSupport.
    const okPiExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'ok-pi'),
      resolvePiBinary: async () => '/usr/local/bin/pi',
      resolvePiVersion: async () => '1.8.0',
      resolveSystemNode: async () => process.execPath,
    })
    const okRes = await okPiExec.checkSupport({
      harnessId: 'pi',
      teamPolicy: policy,
      projectRole: 'member',
      userChoice: 'read',
      modelDestination: dest,
    })
    expect(okRes.supported).toBe(true)
    expect(okRes.mode).toBe('isolated_auto')
  })
})
