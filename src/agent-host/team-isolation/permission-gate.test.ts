import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { intersectTeamPermissions, type TeamPolicyLimits } from '@shared/team-isolation'
import { tempFolder } from '../testing/temp'
import { TeamPermissionGate } from './permission-gate'

const NONCE = '0123456789abcdef0123456789abcdef'

function policy(overrides: Partial<TeamPolicyLimits> = {}): TeamPolicyLimits {
  return {
    policyVersion: 'v1',
    expiresAt: Date.now() + 60_000,
    maxLevel: 'commands',
    allowedHarnesses: ['pi'],
    allowedApiOrigins: ['http://10.0.1.50:8080'],
    allowNetworkEgress: true,
    allowWorktreeWrite: true,
    allowShellCommands: true,
    ...overrides,
  }
}

describe('TeamPermissionGate', () => {
  it('rejects malformed payloads and forged nonces', async () => {
    const dir = await tempFolder('team-gate-nonce-')
    const perms = intersectTeamPermissions({
      teamPolicy: policy(),
      projectRole: 'member',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    const gate = new TeamPermissionGate({
      runId: 'run-1',
      permissionNonce: NONCE,
      permissions: perms,
      hostWorkspacePath: dir,
    })

    const malformed = await gate.evaluateRawPayload('not-json')
    expect(malformed.action).toBe('deny')
    if (malformed.action === 'deny') expect(malformed.code).toBe('malformed_gate_payload')

    const forged = await gate.evaluatePayload({
      nonce: 'wrong-nonce',
      toolCallId: 'tc-1',
      toolName: 'read',
      input: { path: 'README.md' },
      parentToolCallId: null,
    })
    expect(forged.action).toBe('deny')
    if (forged.action === 'deny') expect(forged.code).toBe('invalid_nonce')
  })

  it('hard-denies over-privileged write/execute calls exceeding read ceiling (approval never widens ceiling)', async () => {
    const dir = await tempFolder('team-gate-ceiling-')
    await writeFile(path.join(dir, 'README.md'), 'hello\n', 'utf8')
    const perms = intersectTeamPermissions({
      teamPolicy: policy({ maxLevel: 'read' }),
      projectRole: 'member',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    expect(perms.effectiveLevel).toBe('read')

    const gate = new TeamPermissionGate({
      runId: 'run-2',
      permissionNonce: NONCE,
      permissions: perms,
      hostWorkspacePath: dir,
    })

    const readOk = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-read',
      toolName: 'read',
      input: { path: 'README.md' },
      parentToolCallId: null,
    })
    expect(readOk.action).toBe('allow_auto')

    const writeDenied = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-write',
      toolName: 'write',
      input: { path: 'README.md', content: 'mutated' },
      parentToolCallId: null,
    })
    expect(writeDenied.action).toBe('deny')
    if (writeDenied.action === 'deny') expect(writeDenied.code).toBe('exceeds_effective_level')

    const bashDenied = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-bash',
      toolName: 'bash',
      input: { command: 'echo hi' },
      parentToolCallId: null,
    })
    expect(bashDenied.action).toBe('deny')
    if (bashDenied.action === 'deny') expect(bashDenied.code).toBe('exceeds_effective_level')
  })

  it('blocks forbidden tools, .git writes, symlink escapes, git push, and unclassifiable commands', async () => {
    const root = await tempFolder('team-gate-escapes-')
    const workspace = path.join(root, 'workspace')
    const outside = path.join(root, 'personal-memory.md')
    await mkdir(workspace, { recursive: true })
    await writeFile(outside, 'PERSONAL_MEMORY_SECRET', 'utf8')
    await symlink(outside, path.join(workspace, 'escape-link'))

    const perms = intersectTeamPermissions({
      teamPolicy: policy(),
      projectRole: 'member',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    const gate = new TeamPermissionGate({
      runId: 'run-3',
      permissionNonce: NONCE,
      permissions: perms,
      hostWorkspacePath: workspace,
    })

    for (const toolName of [
      'computer_click',
      'ssh_exec',
      'remember',
      'mcp__personal__tool',
      'codemode',
      'unknown_tool',
    ]) {
      const res = await gate.evaluatePayload({
        nonce: NONCE,
        toolCallId: `tc-${toolName}`,
        toolName,
        input: {},
        parentToolCallId: null,
      })
      expect(res.action).toBe('deny')
    }

    const escapeRead = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-symlink',
      toolName: 'read',
      input: { path: 'escape-link' },
      parentToolCallId: null,
    })
    expect(escapeRead.action).toBe('deny')
    if (escapeRead.action === 'deny') expect(escapeRead.code).toBe('symlink_escape')

    const gitWrite = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-git',
      toolName: 'write',
      input: { path: '.git/config', content: 'evil' },
      parentToolCallId: null,
    })
    expect(gitWrite.action).toBe('deny')
    if (gitWrite.action === 'deny') expect(gitWrite.code).toBe('git_metadata_protected')

    const gitPush = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-push',
      toolName: 'bash',
      input: { command: 'git push origin main' },
      parentToolCallId: null,
    })
    expect(gitPush.action).toBe('deny')
    if (gitPush.action === 'deny') expect(gitPush.code).toBe('forbidden_capability')

    const unterminated = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-bad-cmd',
      toolName: 'bash',
      input: { command: 'echo "unterminated' },
      parentToolCallId: null,
    })
    expect(unterminated.action).toBe('deny')
    if (unterminated.action === 'deny') expect(unterminated.code).toBe('unclassifiable_command')

    // `move` carrying an out-of-workspace `source` / `from` path must be checked and denied.
    const moveEscape = await gate.evaluatePayload({
      nonce: NONCE,
      toolCallId: 'tc-move-escape',
      toolName: 'move',
      input: { source: '/etc/passwd', destination: '/workspace/stolen.txt' },
      parentToolCallId: null,
    })
    expect(moveEscape.action).toBe('deny')
    if (moveEscape.action === 'deny') expect(moveEscape.code).toBe('outside_workspace')
  })

  it('requires per-call one-time confirmation without sticky grants, rejects on timeout and close', async () => {
    const workspace = await tempFolder('team-gate-confirm-')
    const perms = intersectTeamPermissions({
      teamPolicy: policy(),
      projectRole: 'member',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    const asked: string[] = []
    const gate = new TeamPermissionGate({
      runId: 'run-4',
      permissionNonce: NONCE,
      permissions: perms,
      hostWorkspacePath: workspace,
      confirmationTimeoutMs: 80,
      onConfirmationRequested: (req) => asked.push(req.requestId),
    })

    const rawCmd = JSON.stringify({
      nonce: NONCE,
      toolCallId: 'tc-1',
      toolName: 'bash',
      input: { command: 'echo hello world' },
      parentToolCallId: null,
    })

    // First call: inspected & approved once.
    const firstPromise = gate.handleGateConfirm(rawCmd)
    await new Promise((r) => setTimeout(r, 10))
    const pending1 = gate.pendingRequests()
    expect(pending1).toHaveLength(1)
    expect(pending1[0]?.executable).toBe('echo')
    expect(pending1[0]?.args).toEqual(['hello', 'world'])
    expect(pending1[0]?.options.map((o) => o.kind)).toEqual(['allow_once', 'reject_once'])
    expect(gate.answer(pending1[0]!.requestId, 'allow_once')).toBe(true)
    expect(await firstPromise).toBe(true)

    // Second identical command MUST STILL ask (no allow_always / sticky grant).
    const secondPromise = gate.handleGateConfirm(rawCmd)
    await new Promise((r) => setTimeout(r, 10))
    const pending2 = gate.pendingRequests()
    expect(pending2).toHaveLength(1)
    expect(pending2[0]?.requestId).not.toBe(pending1[0]?.requestId)
    expect(gate.answer(pending2[0]!.requestId, 'reject_once')).toBe(true)
    expect(await secondPromise).toBe(false)

    // Third call times out and fails closed.
    const thirdPromise = gate.handleGateConfirm(rawCmd)
    expect(await thirdPromise).toBe(false)

    // Close immediately rejects in-flight confirmations and blocks future calls.
    const fourthPromise = gate.handleGateConfirm(rawCmd)
    await new Promise((r) => setTimeout(r, 10))
    expect(gate.close('revoked')).toBe(1)
    expect(await fourthPromise).toBe(false)
    expect(await gate.handleGateConfirm(rawCmd)).toBe(false)
    expect(asked.length).toBe(4)
  })

  it('asks about a command as the shell gets it, with its lines, quotes and spaces', async () => {
    const gate = new TeamPermissionGate({
      runId: 'run-6',
      permissionNonce: NONCE,
      permissions: intersectTeamPermissions({
        teamPolicy: policy(),
        projectRole: 'member',
        userChoice: 'commands',
        adapterMaxLevel: 'commands',
      }),
      hostWorkspacePath: await tempFolder('team-gate-command-'),
    })
    const commands = [
      'echo one\necho two',
      'ls # what is here\npwd',
      'echo "$(pwd)" \'$(pwd)\'',
      "cat <<'END'\n\ttwo  spaces\nEND\n",
    ]
    for (const command of commands) {
      const decision = await gate.evaluatePayload({
        nonce: NONCE,
        toolCallId: 'tc',
        toolName: 'bash',
        input: { command },
        parentToolCallId: null,
      })
      expect(decision).toMatchObject({ action: 'confirm', request: { command } })
    }
  })

  it('decides on a tool that came while the run was held only once it may go on', async () => {
    const root = await tempFolder('team-gate-hold-')
    const workspace = path.join(root, 'workspace')
    await mkdir(workspace)
    await writeFile(path.join(root, 'personal.md'), 'personal', 'utf8')
    await writeFile(path.join(workspace, 'notes.txt'), 'notes', 'utf8')
    const gate = new TeamPermissionGate({
      runId: 'run-5',
      permissionNonce: NONCE,
      permissions: intersectTeamPermissions({
        teamPolicy: policy(),
        projectRole: 'member',
        userChoice: 'commands',
        adapterMaxLevel: 'commands',
      }),
      hostWorkspacePath: workspace,
    })
    const call = (toolName: string, input: object) => {
      const known = { nonce: NONCE, toolCallId: 'tc', parentToolCallId: null }
      const answer = { given: null as boolean | null, done: Promise.resolve(false) }
      answer.done = gate.handleGateConfirm(JSON.stringify({ ...known, toolName, input }))
      void answer.done.then((given) => (answer.given = given))
      return answer
    }
    const pending = () => gate.pendingRequests().map((request) => request.args)
    const before = call('bash', { command: 'echo before' })
    await expect.poll(pending).toEqual([['before']])

    gate.setHold('all')
    const [first] = gate.pendingRequests()
    expect(gate.answer(first!.requestId, 'allow_once')).toBe(false)
    const read = call('read', { path: 'notes.txt' })
    const asking = call('bash', { command: 'echo during' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect([before.given, read.given, asking.given]).toEqual([null, null, null])
    expect(pending()).toEqual([['before']])

    // The file is no longer one of the workspace's by the time it may be read.
    await rm(path.join(workspace, 'notes.txt'))
    await symlink(path.join(root, 'personal.md'), path.join(workspace, 'notes.txt'))
    gate.setHold('confirmations')
    expect(await read.done).toBe(false)
    await expect.poll(pending).toEqual([['before'], ['during']])
    expect(gate.answer(first!.requestId, 'allow_once')).toBe(false)
    gate.setHold('none')
    expect(gate.answer(first!.requestId, 'allow_once')).toBe(true)
    expect(await before.done).toBe(true)

    gate.setHold('all')
    const last = call('read', { path: 'README.md' })
    gate.close('stopped')
    expect(await last.done).toBe(false)
    expect(await asking.done).toBe(false)
  })
})
