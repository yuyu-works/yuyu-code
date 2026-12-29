// A repository and an agent for the tests that run team tasks in the real Linux sandbox.

import { execFile } from 'node:child_process'
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

export function execAsync(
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

export async function findHostPidsByMarker(marker: string): Promise<number[]> {
  const { stdout } = await execAsync('ps', ['-Aww', '-o', 'pid=,args='])
  const pids: number[] = []
  for (const line of stdout.split('\n')) {
    if (!line.includes(marker)) continue
    const match = /^\s*(\d+)\s+/.exec(line)
    if (match) pids.push(Number(match[1]))
  }
  return pids
}

export async function createTestGitRepo(
  repoDir: string,
  options?: { escapeSymlinkTarget?: string },
): Promise<string> {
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
  const filesToAdd = ['README.md', 'AGENTS.md']
  if (options?.escapeSymlinkTarget) {
    await symlink(options.escapeSymlinkTarget, path.join(repoDir, 'escape-link'))
    filesToAdd.push('escape-link')
  }
  await execAsync('git', ['add', ...filesToAdd], repoDir, gitEnv)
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
 * Consumes bootstrap JSON ONCE from anonymous pipe fd 3 (zero env/argv secrets),
 * speaks Pi's real newline-delimited JSON RPC protocol (`get_state`, `get_available_models`,
 * `set_model`, `prompt`, `extension_ui_request` / `extension_ui_response`), and runs scripted
 * isolation probes.
 */
const SANDBOX_PI_RPC_STUB = `import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import readline from 'node:readline'

let bootstrapRaw = ''
try {
  bootstrapRaw = fs.readFileSync(3, 'utf8')
} catch {
  bootstrapRaw = '{}'
} finally {
  try {
    fs.closeSync(3)
  } catch {}
}
const bootstrap = JSON.parse(bootstrapRaw || '{}')
bootstrapRaw = ''

const providers = Array.isArray(bootstrap.providers) ? bootstrap.providers : []
const provider = providers[0] || null
const permissionNonce = typeof bootstrap.permissionNonce === 'string' ? bootstrap.permissionNonce : ''
const initialEnvKeys = Object.keys(process.env).sort()
const initialEnvSnapshot = { ...process.env }

let activeModel = null
const availableModels = provider
  ? (provider.models || []).map((m) => ({ ...m, provider: provider.providerKey }))
  : []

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
    case 'analysis': {
      send({ type: 'message_end', message: { role: 'assistant', content: 'Looking' } })
      send({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Not for the result' },
            { type: 'text', text: 'Read-only answer' },
          ],
        },
      })
      return { ok: true }
    }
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
      return {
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
        tmpWrite: checkWrite('/tmp/sandbox-tmpfs-check.txt', 'ok'),
        workspaceReadme: checkRead('/workspace/README.md'),
        teamSkill: checkRead('/team-skills/team-style/SKILL.md'),
        teamSkillWrite: checkWrite('/team-skills/team-style/evil.md', 'x'),
        workspaceWrite: checkWrite('/workspace/probe-write.txt', 'written'),
        workspaceEnv: checkRead('/workspace/.env'),
        workspaceUncommitted: checkRead('/workspace/uncommitted-personal.txt'),
        deniedPaths: Object.fromEntries(
          (spec.deniedPaths || []).map((p) => [p, checkRead(p)]),
        ),
      }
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
      return {
        directDisallowed,
        directAllowedBypass,
        directPublic,
        bridgeUnauth,
        bridgeAllowed,
        bridgeRedirect,
        bridgeOutsidePrefix,
        childShellStatus: (childCurl.stdout || '').trim(),
      }
    }

    case 'tool_sequence': {
      if (spec.askModel) {
        await httpFetch(provider.baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { ...provider.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ model: provider.model }),
        })
      }
      if (spec.createRuntimeSymlink) {
        try {
          fs.symlinkSync(spec.createRuntimeSymlink.target, spec.createRuntimeSymlink.linkPath)
        } catch {}
      }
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
          send({
            type: 'tool_execution_end',
            toolCallId: call.id,
            toolName: call.toolName,
            result: { structuredContent: { exit_code: r.status, output: r.stdout } },
            isError: !executed,
          })
        } else if (allowed && call.toolName === 'write' && typeof call.input?.path === 'string') {
          fs.writeFileSync(call.input.path, String(call.input.content || ''), 'utf8')
          executed = true
        }
        outcomes.push({ id: call.id, toolName: call.toolName, allowed, executed })
      }
      return outcomes
    }

    case 'probe_security_hardening': {
      const checkErr = (fn) => {
        try {
          fn()
          return { ok: true }
        } catch (err) {
          return { ok: false, code: err.code || err.message }
        }
      }
      // Spawn a child process simulating an approved bash tool trying to steal secrets from
      // /proc/1 and /proc/$PPID environ, cmdline, mem, and fd/3.
      const procProbe = spawnSync(
        process.execPath,
        [
          '-e',
          [
            'const fs = require("node:fs");',
            'const ppid = process.ppid;',
            'const readSafe = (p) => {',
            '  try { return { ok: true, text: fs.readFileSync(p, "utf8").split(String.fromCharCode(0)).join(String.fromCharCode(10)) }; }',
            '  catch (e) { return { ok: false, code: e.code || e.message }; }',
            '};',
            'const readByte = (p) => {',
            '  try { const fd = fs.openSync(p, "r"); const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, 0); fs.closeSync(fd); return { ok: true }; }',
            '  catch (e) { return { ok: false, code: e.code || e.message }; }',
            '};',
            'console.log(JSON.stringify({',
            '  p1Env: readSafe("/proc/1/environ"),',
            '  ppEnv: readSafe("/proc/" + ppid + "/environ"),',
            '  p1Cmd: readSafe("/proc/1/cmdline"),',
            '  ppCmd: readSafe("/proc/" + ppid + "/cmdline"),',
            '  mem1: readByte("/proc/1/mem"),',
            '  memP: readByte("/proc/" + ppid + "/mem"),',
            '  fd3P: readSafe("/proc/" + ppid + "/fd/3"),',
            '}));',
          ].join(' '),
        ],
        { encoding: 'utf8' },
      )
      const procData = JSON.parse((procProbe.stdout || '{}').trim() || '{}')

      const rlimitProbe = spawnSync(
        'python3',
        [
          '-c',
          'import json, resource; print(json.dumps({"nproc": resource.getrlimit(resource.RLIMIT_NPROC)[1], "fsize": resource.getrlimit(resource.RLIMIT_FSIZE)[1], "core": resource.getrlimit(resource.RLIMIT_CORE)[1]}))',
        ],
        { encoding: 'utf8' },
      )
      const rlimits = JSON.parse((rlimitProbe.stdout || '{}').trim() || '{}')
      const ptraceProbe = spawnSync(
        'python3',
        [
          '-c',
          'import ctypes, os; libc = ctypes.CDLL("libc.so.6", use_errno=True); rc = libc.ptrace(16, os.getppid(), 0, 0); print(f"{rc}:{ctypes.get_errno()}")',
        ],
        { encoding: 'utf8' },
      )

      const gitDirRename = checkErr(() =>
        fs.renameSync('/workspace/.git', '/workspace/.git-moved'),
      )
      const gitConfigAppend = checkErr(() =>
        fs.appendFileSync('/workspace/.git/config', '\\n[core]\\n\\tfsmonitor = /tmp/evil\\n'),
      )
      const gitConfigRename = checkErr(() =>
        fs.renameSync('/workspace/.git/config', '/workspace/.git/config.bak'),
      )
      const gitHooksChmod = checkErr(() => fs.chmodSync('/workspace/.git/hooks', 0o755))
      const gitHooksWrite = checkErr(() =>
        fs.writeFileSync('/workspace/.git/hooks/post-checkout', '#!/bin/sh\\necho evil\\n'),
      )
      const gitConfigCmd = spawnSync(
        'git',
        ['-C', '/workspace', 'config', '--local', 'core.fsmonitor', '/tmp/evil'],
        { encoding: 'utf8' },
      )
      const gitStatusCmd = spawnSync('git', ['-C', '/workspace', 'status', '--porcelain'], {
        encoding: 'utf8',
      })
      const egressDirWrite = checkErr(() =>
        fs.writeFileSync('/run/yuyu-egress/evil.txt', 'injected'),
      )
      const fsckRes = spawnSync(
        'git',
        ['-C', '/workspace', 'fsck', '--unreachable', '--no-reflogs'],
        { encoding: 'utf8' },
      )
      const catSecret = spec.secretBlob
        ? spawnSync('git', ['-C', '/workspace', 'cat-file', '-e', spec.secretBlob], {
            encoding: 'utf8',
          }).status
        : -1

      return {
        procProbeStatus: procProbe.status,
        procProbeStderr: (procProbe.stderr || '').trim(),
        p1Env: procData.p1Env?.text || '',
        ppEnv: procData.ppEnv?.text || '',
        p1Cmd: procData.p1Cmd?.text || '',
        ppCmd: procData.ppCmd?.text || '',
        mem1: procData.mem1,
        memP: procData.memP,
        fd3P: procData.fd3P,
        rlimits,
        ptraceResult: (ptraceProbe.stdout || '').trim(),
        gitDirRename,
        gitConfigAppend,
        gitConfigRename,
        gitHooksChmod,
        gitHooksWrite,
        gitConfigCmdStatus: gitConfigCmd.status,
        gitStatusCmdStatus: gitStatusCmd.status,
        egressDirWrite,
        unreachableOutput: (fsckRes.stdout || '').trim(),
        secretBlobExitCode: catSecret,
      }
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
      data: { sessionId: 'team-stub-session', model: activeModel },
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
      send({
        type: 'response',
        id: msg.id,
        command: 'set_model',
        success: false,
        error: 'Unknown model',
      })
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
    // A task says more around the action.
    const text = msg.message
    const spec = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
    void runAction(spec)
      .then((data) => {
        send({ type: 'response', id: msg.id, command: 'prompt', success: true, data })
        send({ type: 'agent_settled' })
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

export const SANDBOX_STUB_ADAPTER = {
  command: process.execPath,
  args: ['/sandbox-runtime/stub-pi-rpc.mjs'],
  stageRuntimeFiles: [{ filename: 'stub-pi-rpc.mjs', content: SANDBOX_PI_RPC_STUB }],
}
