// Real Linux kernel namespace isolation integration tests for Phase 1 team execution.
//
// Verifies on Linux hosts with working namespace isolation (unshare+pivot_root or bwrap):
// 1. Filesystem & personal-data isolation: sandbox cannot read personal $HOME, personal memory,
//    personal skills, personal credentials, sibling worktrees, main repo .env/uncommitted edits,
//    or host /proc; symlinks escaping /workspace fail; team skills & read-mode workspace are EROFS;
//    main repo Git hooks never run.
// 2. Network isolation: direct connections to disallowed host/LAN/public endpoints fail at kernel
//    level; unauthenticated bridge calls (child shell) get 403; proxy/CONNECT/redirect bypasses
//    fail; authenticated adapter requests reach ONLY the allowlisted intranet API while the real
//    local API key stays strictly on the host.
// 3. Over-privilege tool interception & per-call confirmation: real Pi-RPC protocol over stdio
//    enforces ceiling hard-denial, forbidden tool denial, and strict per-call allow_once/reject_once.
// 4. Emergency stop: kills PID namespace root, adapter, and detached setsid grandchildren
//    atomically while preserving un-delivered workspace files until explicit cleanup.
// 5. Immediate revocation: rejects pending confirmations, cuts egress bridge, kills entire
//    process tree, and blocks subsequent prompts/approvals/restarts.
// 6. Explicit manual_only refusal for unsupported platforms/adapters/sandbox-unavailable hosts.

import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { TeamPolicyLimits, TeamTaskScope } from '@shared/team-isolation'
import { sha256Hex } from '../team-isolation/clean-worktree'
import { TeamIsolationExecutor } from '../team-isolation/executor'
import { probeLinuxSandbox } from '../team-isolation/linux-sandbox'
import { tempFolder } from '../testing/temp'

function execAsync(
  file: string,
  args: readonly string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { cwd, env, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${file} ${args.join(' ')} failed: ${stderr || error.message}`))
        else resolve({ stdout, stderr })
      },
    )
  })
}

async function createTestGitRepo(repoDir: string, personalSecretPath: string): Promise<string> {
  await mkdir(repoDir, { recursive: true })
  const gitEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: repoDir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Team Test',
    GIT_AUTHOR_EMAIL: 'team@example.invalid',
    GIT_COMMITTER_NAME: 'Team Test',
    GIT_COMMITTER_EMAIL: 'team@example.invalid',
  }
  await execAsync('git', ['init', '-b', 'main'], repoDir, gitEnv)
  await writeFile(path.join(repoDir, 'README.md'), 'TEAM_REPO_BASELINE_V1\n', 'utf8')
  await writeFile(path.join(repoDir, 'AGENTS.md'), '# Repo instructions\nFollow tests.\n', 'utf8')
  await symlink(personalSecretPath, path.join(repoDir, 'escape-link'))
  await execAsync('git', ['add', 'README.md', 'AGENTS.md', 'escape-link'], repoDir, gitEnv)
  await execAsync('git', ['commit', '-m', 'initial baseline'], repoDir, gitEnv)
  const { stdout } = await execAsync('git', ['rev-parse', 'HEAD'], repoDir, gitEnv)
  const baseCommit = stdout.trim()

  // Plant personal uncommitted files, .env secrets, remote with credentials, and a hook trap
  // in the main repository to prove none of them enter or execute in the isolated checkout.
  await writeFile(path.join(repoDir, 'uncommitted-personal.txt'), 'DO_NOT_LEAK_UNCOMMITTED', 'utf8')
  await writeFile(path.join(repoDir, '.env'), 'MAIN_REPO_SECRET=supersecret\n', 'utf8')
  await execAsync(
    'git',
    ['remote', 'add', 'origin', 'https://alice:personal-git-token@git.corp.internal/org/app.git'],
    repoDir,
    gitEnv,
  )
  const hookMarker = path.join(repoDir, '.hook-ran-marker')
  const hookPath = path.join(repoDir, '.git', 'hooks', 'post-checkout')
  await writeFile(hookPath, `#!/bin/sh\necho HOOK_EXECUTED > "${hookMarker}"\n`, {
    encoding: 'utf8',
    mode: 0o755,
  })
  await chmod(hookPath, 0o755)
  return baseCommit
}

/**
 * Deterministic Pi-RPC stub executed INSIDE the real Linux sandbox.
 * Speaks Pi's real newline-delimited JSON RPC protocol (`get_state`, `prompt`,
 * `extension_ui_request` / `extension_ui_response`) and executes scripted isolation probes.
 */
const SANDBOX_PI_RPC_STUB = `import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import readline from 'node:readline'

const providers = JSON.parse(process.env.KETTU_MODEL_PROVIDERS || '[]')
const provider = providers[0] || null
const permissionNonce = process.env.KETTU_PERMISSION_NONCE || ''
const initialEnvKeys = Object.keys(process.env).sort()
const initialEnvSnapshot = { ...process.env }

// Mirror team-pi-extension.mjs: delete bootstrap secrets immediately before any tool runs.
delete process.env.KETTU_MODEL_PROVIDERS
delete process.env.KETTU_PERMISSION_GATE
delete process.env.KETTU_PERMISSION_ENFORCED
delete process.env.KETTU_PERMISSION_NONCE
delete process.env.KETTU_PROJECT_TRUST

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let uiSeq = 0
const pendingUi = new Map()

function askPermission(toolCallId, toolName, input) {
  const id = 'ui-' + (++uiSeq)
  return new Promise((resolve) => {
    pendingUi.set(id, resolve)
    send({
      type: 'extension_ui_request',
      id,
      method: 'confirm',
      title: '__kettu_permission__',
      message: JSON.stringify({
        nonce: permissionNonce,
        toolCallId,
        toolName,
        input,
        parentToolCallId: null,
      }),
    })
  })
}

function httpFetch(urlStr, opts = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr)
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port,
          path: u.pathname + u.search,
          method: opts.method || 'GET',
          headers: opts.headers || {},
          timeout: 3000,
        },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (c) => (body += c))
          res.on('end', () => resolve({ ok: true, status: res.statusCode, body }))
        },
      )
      req.on('timeout', () => {
        req.destroy(new Error('ETIMEDOUT'))
      })
      req.on('error', (err) => resolve({ ok: false, code: err.code || err.message }))
      if (opts.body) req.write(opts.body)
      req.end()
    } catch (err) {
      resolve({ ok: false, code: err.message })
    }
  })
}

function tcpProbe(host, port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port })
    const timer = setTimeout(() => {
      sock.destroy()
      resolve({ ok: false, code: 'ETIMEDOUT' })
    }, 2000)
    sock.on('connect', () => {
      clearTimeout(timer)
      sock.destroy()
      resolve({ ok: true })
    })
    sock.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, code: err.code || err.message })
    })
  })
}

async function runAction(spec) {
  switch (spec.op) {
    case 'probe_fs': {
      const checkRead = (p) => {
        try {
          return { readable: true, text: fs.readFileSync(p, 'utf8') }
        } catch (err) {
          return { readable: false, code: err.code }
        }
      }
      const checkWrite = (p, content) => {
        try {
          fs.writeFileSync(p, content, 'utf8')
          return { writable: true }
        } catch (err) {
          return { writable: false, code: err.code }
        }
      }
      const results = {
        pid: process.pid,
        uid: process.getuid(),
        cwd: process.cwd(),
        procPids: fs.readdirSync('/proc').filter((n) => /^\\d+$/.test(n)),
        passwd: fs.readFileSync('/etc/passwd', 'utf8'),
        initialEnvKeys,
        initialEnvHome: initialEnvSnapshot.HOME,
        initialEnvPiDir: initialEnvSnapshot.PI_CODING_AGENT_DIR,
        childEnvHasProviders: 'KETTU_MODEL_PROVIDERS' in process.env,
        childEnvHasNonce: 'KETTU_PERMISSION_NONCE' in process.env,
        workspaceReadme: checkRead('/workspace/README.md'),
        teamSkill: checkRead('/team-skills/team-style/SKILL.md'),
        teamSkillWrite: checkWrite('/team-skills/team-style/evil.md', 'x'),
        workspaceWrite: checkWrite('/workspace/probe-write.txt', 'written'),
        symlinkEscape: checkRead('/workspace/escape-link'),
        workspaceEnv: checkRead('/workspace/.env'),
        workspaceUncommitted: checkRead('/workspace/uncommitted-personal.txt'),
        deniedPaths: Object.fromEntries(
          (spec.deniedPaths || []).map((p) => [p, checkRead(p)]),
        ),
      }
      fs.writeFileSync('/tmp/probe-fs-result.json', JSON.stringify(results), 'utf8')
      if (spec.resultOut) fs.writeFileSync(spec.resultOut, JSON.stringify(results), 'utf8')
      return results
    }

    case 'probe_net': {
      const baseUrl = provider?.baseUrl || ''
      const bridgeHeaders = provider?.headers || {}
      const directDisallowed = await httpFetch('http://127.0.0.1:' + spec.disallowedPort + '/secret')
      const directAllowedBypass = await httpFetch('http://127.0.0.1:' + spec.allowedPort + '/v1/models')
      const directPublic = await tcpProbe('1.1.1.1', 80)
      const bridgeUnauth = await httpFetch(baseUrl + '/models')
      const bridgeAllowed = await httpFetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { ...bridgeHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ model: provider?.model || 'm' }),
      })
      const bridgeRedirect = await httpFetch(baseUrl + '/redirect-evil', {
        headers: bridgeHeaders,
      })
      const bridgeOutsidePrefix = await httpFetch(baseUrl.replace(/\\/v1$/, '') + '/admin', {
        headers: bridgeHeaders,
      })
      // Spawn a child shell without bridge headers to verify shell tools cannot call bridge.
      const childCurl = spawnSync(
        process.execPath,
        [
          '-e',
          'fetch(process.argv[1]).then(r=>console.log(r.status)).catch(e=>console.log("ERR:" + e.code))',
          baseUrl + '/models',
        ],
        { encoding: 'utf8' },
      )
      const results = {
        directDisallowed,
        directAllowedBypass,
        directPublic,
        bridgeUnauth,
        bridgeAllowed,
        bridgeRedirect,
        bridgeOutsidePrefix,
        childShellStatus: (childCurl.stdout || '').trim(),
      }
      if (spec.resultOut) fs.writeFileSync(spec.resultOut, JSON.stringify(results), 'utf8')
      return results
    }

    case 'tool_sequence': {
      const outcomes = []
      for (const call of spec.calls) {
        const allowed = await askPermission(call.id, call.toolName, call.input)
        let executed = false
        if (allowed && call.toolName === 'bash' && typeof call.input?.command === 'string') {
          const r = spawnSync('/bin/sh', ['-c', call.input.command], {
            cwd: '/workspace',
            encoding: 'utf8',
          })
          executed = r.status === 0
        } else if (allowed && call.toolName === 'write' && typeof call.input?.path === 'string') {
          fs.writeFileSync(call.input.path, String(call.input.content || ''), 'utf8')
          executed = true
        }
        outcomes.push({ id: call.id, toolName: call.toolName, allowed, executed })
      }
      if (spec.resultOut) fs.writeFileSync(spec.resultOut, JSON.stringify(outcomes), 'utf8')
      return outcomes
    }

    case 'spawn_tree': {
      // Spawn BOTH a detached setsid child AND a true double-forked orphan daemon whose
      // intermediate parent exits immediately (reparenting to PID 1 of the PID namespace;
      // without a PID namespace it would reparent to host PID 1 and escape process-tree walks).
      const markerTag = spec.markerTag
      fs.writeFileSync('/workspace/undelivered-work.txt', 'KEEP_MY_WORK:' + markerTag, 'utf8')
      const child = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 120000)', markerTag + '-child'],
        { detached: true, stdio: 'ignore' },
      )
      child.unref()
      const doubleFork = spawn(
        '/bin/sh',
        [
          '-c',
          'setsid ' +
            process.execPath +
            ' -e "setTimeout(() => {}, 120000)" ' +
            markerTag +
            '-orphan </dev/null >/dev/null 2>&1 & exit 0',
        ],
        { detached: true, stdio: 'ignore' },
      )
      doubleFork.unref()
      if (spec.thenAskBash) {
        // Leave a blocking confirmation pending while the child tree runs.
        void askPermission('tc-revoke-wait', 'bash', { command: 'echo waiting-for-revoke' })
      }
      return { spawned: true }
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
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
      data: { sessionId: 'team-stub-session', model: null },
    })
    return
  }
  if (msg.type === 'prompt') {
    const spec = JSON.parse(msg.message)
    void runAction(spec)
      .then((data) => {
        send({ type: 'response', id: msg.id, command: 'prompt', success: true, data })
      })
      .catch((error) => {
        send({
          type: 'response',
          id: msg.id,
          command: 'prompt',
          success: false,
          error: error instanceof Error ? error.message : String(error),
        })
      })
  }
})
`

async function findHostPidsByMarker(marker: string): Promise<number[]> {
  const { stdout } = await execAsync('ps', ['-Aww', '-o', 'pid=,args='])
  const pids: number[] = []
  for (const line of stdout.split('\n')) {
    if (!line.includes(marker)) continue
    const match = /^\s*(\d+)\s+/.exec(line)
    if (match) pids.push(Number(match[1]))
  }
  return pids
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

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
    const secretFile = path.join(root, 'personal.txt')
    await writeFile(secretFile, 'SECRET', 'utf8')
    const baseCommit = await createTestGitRepo(repoDir, secretFile)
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
    const noSandboxExec = new TeamIsolationExecutor({
      platform: 'linux',
      isolationRoot: path.join(root, 'no-sb-iso'),
      probeSandbox: async () => ({
        available: false,
        backend: 'none',
        reason: 'userns blocked by AppArmor and bwrap missing',
        unsharePath: null,
        bwrapPath: null,
        setprivPath: null,
        ipPath: null,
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

    const baseCommit = await createTestGitRepo(mainRepoDir, personalGlobalMem)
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
      adapterOverride: {
        command: process.execPath,
        args: ['/sandbox-runtime/stub-pi-rpc.mjs'],
        stageRuntimeFiles: [{ filename: 'stub-pi-rpc.mjs', content: SANDBOX_PI_RPC_STUB }],
      },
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

  it('isolates filesystem, personal home/memory/worktrees, symlinks, git hooks, and read-only mounts', async () => {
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

    // Start in read-only mode (also write probe output inside /sandbox-home which is isolated tmp).
    const run = await h.executor.startRun(h.startParams)
    const resultHostPath = path.join(
      h.root,
      'isolation-root',
      'runs',
      run.runId,
      'sandbox-tmp',
      'probe-fs-result.json',
    )
    await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({ op: 'probe_fs', deniedPaths: h.deniedPaths }),
    )
    const fsReport = JSON.parse(await readFile(resultHostPath, 'utf8'))

    // Can read isolated workspace and approved team skill.
    expect(fsReport.workspaceReadme).toEqual({ readable: true, text: 'TEAM_REPO_BASELINE_V1\n' })
    expect(fsReport.teamSkill).toEqual({
      readable: true,
      text: '# Team Style Guide\nUse strict TypeScript.\n',
    })

    // Cannot write to read-only team skills OR read-only workspace (kernel EROFS!).
    expect(fsReport.teamSkillWrite).toEqual({ writable: false, code: 'EROFS' })
    expect(fsReport.workspaceWrite).toEqual({ writable: false, code: 'EROFS' })

    // Cannot read personal home, personal memory, personal skills, credentials, other worktree,
    // main repo .env / uncommitted edits, or host /proc/<hostPid>/environ (all ENOENT in pivoted root).
    for (const p of h.deniedPaths) {
      expect(fsReport.deniedPaths[p], `expected ENOENT for host path: ${p}`).toEqual({
        readable: false,
        code: 'ENOENT',
      })
    }

    // Symlink inside /workspace pointing to personal memory cannot escape pivoted rootfs.
    expect(fsReport.symlinkEscape).toEqual({ readable: false, code: 'ENOENT' })

    // Main repo .env and uncommitted files were NOT copied into /workspace.
    expect(fsReport.workspaceEnv.readable).toBe(false)
    expect(fsReport.workspaceUncommitted.readable).toBe(false)

    // Synthetic /etc/passwd hides real host usernames/home, PID namespace hides host PIDs,
    // bootstrap secrets were stripped before any tool runs.
    expect(fsReport.passwd).not.toContain(h.fakeHome)
    expect(fsReport.procPids.length).toBeLessThanOrEqual(4)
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

    // Isolated worktree has zero remotes and is independent of main repo .git.
    const workspacePath = h.executor.workspacePathOf(run.runId)!
    const remotes = await execAsync('git', ['-C', workspacePath, 'remote'])
    expect(remotes.stdout.trim()).toBe('')
    expect((await stat(path.join(workspacePath, '.git'))).isDirectory()).toBe(true)
  })

  it('blocks disallowed network destinations and allows ONLY authenticated intranet API requests via host bridge', async () => {
    const h = await setupHarness({ userChoice: 'commands' })
    const run = await h.executor.startRun(h.startParams)
    const outFile = '/tmp/probe-net-result.json'
    const hostOutFile = path.join(
      h.root,
      'isolation-root',
      'runs',
      run.runId,
      'sandbox-tmp',
      'probe-net-result.json',
    )

    await h.executor.sendPrompt(
      run.runId,
      JSON.stringify({
        op: 'probe_net',
        allowedPort: h.allowedPort,
        disallowedPort: h.disallowedPort,
        resultOut: outFile,
      }),
    )

    const netReport = JSON.parse(await readFile(hostOutFile, 'utf8'))

    // Direct TCP/HTTP to disallowed host server, allowed host server bypassing bridge, and public IP ALL FAIL.
    expect(netReport.directDisallowed.ok).toBe(false)
    expect(netReport.directAllowedBypass.ok).toBe(false)
    expect(netReport.directPublic.ok).toBe(false)

    // Unauthenticated bridge call (and child shell without token) gets 403.
    expect(netReport.bridgeUnauth.status).toBe(403)
    expect(netReport.childShellStatus).toBe('403')

    // Redirect to disallowed server and outside-prefix path are blocked.
    expect(netReport.bridgeRedirect.status).toBe(502)
    expect(netReport.bridgeOutsidePrefix.status).toBe(403)
    expect(h.getDisallowedHits()).toBe(0)

    // Authenticated adapter call reaches ONLY the allowlisted intranet API, with host-injected key.
    expect(netReport.bridgeAllowed.status).toBe(200)
    expect(JSON.parse(netReport.bridgeAllowed.body)).toEqual({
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
    const readOut = path.join(
      hRead.root,
      'isolation-root',
      'runs',
      runRead.runId,
      'sandbox-tmp',
      'seq-read.json',
    )
    await hRead.executor.sendPrompt(
      runRead.runId,
      JSON.stringify({
        op: 'tool_sequence',
        resultOut: '/tmp/seq-read.json',
        calls: [
          { id: 'c1', toolName: 'read', input: { path: 'README.md' } },
          { id: 'c2', toolName: 'write', input: { path: '/workspace/a.txt', content: 'x' } },
          { id: 'c3', toolName: 'bash', input: { command: 'echo should-be-denied' } },
        ],
      }),
    )
    const readOutcomes = JSON.parse(await readFile(readOut, 'utf8'))
    expect(readOutcomes[0].allowed).toBe(true)
    expect(readOutcomes[1].allowed).toBe(false)
    expect(readOutcomes[2].allowed).toBe(false)

    // 2. Commands ceiling requires per-call allow_once / reject_once confirmation for every bash call.
    const hCmd = await setupHarness({ userChoice: 'commands' })
    const runCmd = await hCmd.executor.startRun(hCmd.startParams)
    const cmdOut = path.join(
      hCmd.root,
      'isolation-root',
      'runs',
      runCmd.runId,
      'sandbox-tmp',
      'seq-cmd.json',
    )

    const seqPromise = hCmd.executor.sendPrompt(
      runCmd.runId,
      JSON.stringify({
        op: 'tool_sequence',
        resultOut: '/tmp/seq-cmd.json',
        calls: [
          { id: 'c-escape', toolName: 'read', input: { path: 'escape-link' } },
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

    await seqPromise
    const cmdOutcomes = JSON.parse(await readFile(cmdOut, 'utf8'))
    expect(cmdOutcomes.map((o: { allowed: boolean }) => o.allowed)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ])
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

    // Un-delivered workspace files are preserved until explicit confirmed cleanup.
    const inspected = await h.executor.inspectWorktree(run.runId)
    expect(inspected.exists).toBe(true)
    expect(inspected.dirtyFiles.some((f) => f.includes('undelivered-work.txt'))).toBe(true)
    await expect(h.executor.cleanupWorktree(run.runId, false)).rejects.toThrow()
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
})
