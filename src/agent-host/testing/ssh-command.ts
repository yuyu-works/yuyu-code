import { expect, vi } from 'vitest'
import type { SessionManager } from '../sessions'
import { SSH_EXEC, SshTools } from '../ssh/tools'

/** Exercise the real tool and its lease checks, with no transport or credentials. */
export function sshCommand(sessions: SessionManager) {
  const server = {
    id: 'test',
    alias: 'stage',
    host: 'stage.invalid',
    port: 22,
    username: 'test',
    groups: [],
    tier: 'standard' as const,
    note: '',
    hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:test', verifiedAt: 1 },
    updatedAt: 1,
  }
  const ask = vi.fn(() => null)
  const tools = new SshTools({
    hostName: () => 'Test',
    vault: () => ({ enabled: true, servers: [server], credentials: [], plainTextSecrets: false }),
    secrets: () => ({ byId: {}, plainText: false }),
    sessionMode: (id) => sessions.sshSessionMode(id),
    askAccess: ask,
    settleAccess: () => {},
    askExec: ask,
    recordExecDirect: () => 'direct',
    updateExec: () => {},
    askRollout: async () => ({ decision: 'stop' }),
    recordAlert: () => {},
    audit: () => {},
  })
  const exec = vi.spyOn(tools.pool, 'exec').mockResolvedValue({
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: 1,
  })
  return async (sessionId: string, expected: 'run' | 'deny' | 'lease') => {
    exec.mockClear()
    ask.mockClear()
    const result = await tools.call(
      SSH_EXEC,
      { servers: [server.alias], command: 'uptime' },
      { sessionId, project: '' },
    )
    expect(exec).toHaveBeenCalledTimes(expected === 'run' ? 1 : 0)
    expect(ask).not.toHaveBeenCalled()
    expect(!!result.isError).toBe(expected !== 'run')
    if (expected === 'deny')
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('Unattended'),
      })
    if (expected === 'lease')
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('No active'),
      })
  }
}
