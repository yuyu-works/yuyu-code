import { describe, expect, it } from 'vitest'
import {
  assertSanitizedTeamEnv,
  buildSanitizedTeamEnv,
  SANDBOX_HOME_DIR,
  SANDBOX_PI_AGENT_DIR,
} from './env-sanitizer'

describe('team isolation environment sanitizer', () => {
  it('builds a clean allowlisted environment with zero inherited host variables or bootstrap secrets', () => {
    const env = buildSanitizedTeamEnv({
      bootstrapEnv: {
        YUYU_TEAM_EGRESS_SOCK: '/run/yuyu-egress/api.sock',
      },
    })
    expect(env.HOME).toBe(SANDBOX_HOME_DIR)
    expect(env.PI_CODING_AGENT_DIR).toBe(SANDBOX_PI_AGENT_DIR)
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1')
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null')
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0')
    expect(env.SSH_AUTH_SOCK).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.KETTU_MODEL_PROVIDERS).toBeUndefined()
    expect(env.KETTU_PERMISSION_NONCE).toBeUndefined()
    expect(() =>
      assertSanitizedTeamEnv(env, {
        hostHomeDir: '/home/alice',
        forbiddenPathSubstrings: ['/home/alice/.yuyu'],
        forbiddenSecrets: ['sk-real-secret-token'],
      }),
    ).not.toThrow()
  })

  it('rejects disallowed variables and secret-bearing bootstrap env keys at build time', () => {
    expect(() =>
      buildSanitizedTeamEnv({
        bootstrapEnv: { SSH_AUTH_SOCK: '/tmp/ssh-agent.sock' },
      }),
    ).toThrow(/Disallowed bootstrap/)
    expect(() =>
      buildSanitizedTeamEnv({
        bootstrapEnv: { KETTU_MCP_SERVERS: '[]' },
      }),
    ).toThrow(/Disallowed bootstrap/)
    expect(() =>
      buildSanitizedTeamEnv({
        bootstrapEnv: { KETTU_MODEL_PROVIDERS: '[]' },
      }),
    ).toThrow(/Disallowed bootstrap/)
    expect(() =>
      buildSanitizedTeamEnv({
        bootstrapEnv: { KETTU_PERMISSION_NONCE: 'abc123' },
      }),
    ).toThrow(/Disallowed bootstrap/)
  })

  it('detects forbidden variables, host paths, and real credentials after launch-spec merge', () => {
    const clean = buildSanitizedTeamEnv()
    expect(() => assertSanitizedTeamEnv({ ...clean, ANTHROPIC_API_KEY: 'sk-ant' })).toThrow(
      /Forbidden environment variable/,
    )
    expect(() => assertSanitizedTeamEnv({ ...clean, LD_PRELOAD: '/tmp/evil.so' })).toThrow(
      /Forbidden environment variable/,
    )
    expect(() => assertSanitizedTeamEnv({ ...clean, NODE_OPTIONS: '--require=/x' })).toThrow(
      /Forbidden environment variable/,
    )
    expect(() => assertSanitizedTeamEnv({ ...clean, KETTU_MODEL_PROVIDERS: '[]' })).toThrow(
      /Forbidden environment variable/,
    )
    expect(() => assertSanitizedTeamEnv({ ...clean, KETTU_PERMISSION_NONCE: 'nonce' })).toThrow(
      /Forbidden environment variable/,
    )
    expect(() => assertSanitizedTeamEnv({ ...clean, CUSTOM_PERSONAL_VAR: '1' })).toThrow(
      /Unlisted environment variable/,
    )
    expect(() =>
      assertSanitizedTeamEnv(
        { ...clean, YUYU_TEAM_EGRESS_SOCK: '/home/alice/.yuyu/memory/api.sock' },
        { hostHomeDir: '/home/alice' },
      ),
    ).toThrow(/Host path leaked/)
    expect(() =>
      assertSanitizedTeamEnv(
        { ...clean, YUYU_TEAM_EGRESS_SOCK: '/run/sk-secret-9999/api.sock' },
        { forbiddenSecrets: ['sk-secret-9999'] },
      ),
    ).toThrow(/Credential value leaked/)
  })
})
