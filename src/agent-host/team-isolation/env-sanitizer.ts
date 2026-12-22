// Strict allowlist environment sanitizer for isolated team executions.
// Drops every host personal variable, credential, agent socket, and dynamic loader override,
// forbids bootstrap secrets from entering process.env, and re-verifies the final merged
// environment before spawn.

export const SANDBOX_HOME_DIR = '/sandbox-home'
export const SANDBOX_TMP_DIR = '/tmp'
export const SANDBOX_WORKSPACE_DIR = '/workspace'
export const SANDBOX_SKILLS_DIR = '/team-skills'
export const SANDBOX_EGRESS_DIR = '/run/yuyu-egress'
export const SANDBOX_EGRESS_SOCK = `${SANDBOX_EGRESS_DIR}/api.sock`
export const SANDBOX_PI_AGENT_DIR = `${SANDBOX_HOME_DIR}/.pi/agent`
export const SANDBOX_RUNTIME_DIR = '/sandbox-runtime'

/**
 * Controlled non-secret variables permitted inside an isolated team sandbox process.
 * Bootstrap credentials (`bridgeToken`, `permissionNonce`) are NEVER passed via environment
 * variables or argv; they travel exclusively over a one-shot anonymous pipe on fd 3.
 */
const ALLOWED_TEAM_ENV_KEYS: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PI_CODING_AGENT_DIR',
  'LANG',
  'LC_ALL',
  'TERM',
  'NO_COLOR',
  'TZ',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_GLOBAL',
  'GIT_TERMINAL_PROMPT',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_PAGER',
  'GIT_OPTIONAL_LOCKS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0',
  'YUYU_TEAM_ISOLATED',
  'YUYU_TEAM_EGRESS_SOCK',
])

const FORBIDDEN_ENV_PREFIXES: readonly string[] = [
  'AWS_',
  'ANTHROPIC_',
  'OPENAI_',
  'GEMINI_',
  'GOOGLE_',
  'GH_',
  'GITHUB_',
  'GITLAB_',
  'SSH_',
  'GPG_',
  'DOCKER_',
  'KUBE',
  'LD_',
  'DYLD_',
  'ELECTRON_',
  'CLAUDE_',
  'CODEX_',
  'OPENCODE_',
  'YUYU_SYNC_',
]

const FORBIDDEN_ENV_EXACT: ReadonlySet<string> = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NPM_TOKEN',
  'KETTU_MCP_SERVERS',
  'KETTU_MODEL_PROVIDERS',
  'KETTU_PERMISSION_NONCE',
  'KETTU_PERMISSION_GATE',
  'KETTU_PERMISSION_ENFORCED',
  'KETTU_PROJECT_TRUST',
  'KETTU_USER_DATA',
  'YUYU_ISOLATED_USER_DATA',
])

export interface SanitizedTeamEnvOptions {
  /** Additional PATH entries inside the pivoted sandbox (e.g. `/usr/local/bin`). */
  extraPathEntries?: readonly string[]
  /** Controlled non-secret variables for sandbox bootstrap. */
  bootstrapEnv?: Readonly<Record<string, string>>
  /** Optional timezone string copied if safe (e.g. `UTC`). */
  tz?: string
}

/**
 * Constructs a completely clean, allowlisted environment for the sandboxed team adapter.
 * No host `process.env` variables or bootstrap secrets are inherited.
 */
export function buildSanitizedTeamEnv(
  options: SanitizedTeamEnvOptions = {},
): Record<string, string> {
  const pathParts = ['/usr/local/bin', '/usr/bin', '/bin']
  for (const entry of options.extraPathEntries ?? []) {
    const clean = entry.trim()
    if (!clean || !clean.startsWith('/') || clean.includes(':') || clean.includes('\0')) continue
    if (!pathParts.includes(clean)) pathParts.push(clean)
  }

  const base: Record<string, string> = {
    PATH: pathParts.join(':'),
    HOME: SANDBOX_HOME_DIR,
    USER: 'nobody',
    LOGNAME: 'nobody',
    XDG_CONFIG_HOME: `${SANDBOX_HOME_DIR}/.config`,
    XDG_DATA_HOME: `${SANDBOX_HOME_DIR}/.local/share`,
    XDG_CACHE_HOME: `${SANDBOX_HOME_DIR}/.cache`,
    XDG_STATE_HOME: `${SANDBOX_HOME_DIR}/.local/state`,
    TMPDIR: SANDBOX_TMP_DIR,
    TEMP: SANDBOX_TMP_DIR,
    TMP: SANDBOX_TMP_DIR,
    PI_CODING_AGENT_DIR: SANDBOX_PI_AGENT_DIR,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    TZ: options.tz && /^[A-Za-z0-9_/+:-]{1,64}$/.test(options.tz) ? options.tz : 'UTC',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: '/bin/false',
    GIT_ASKPASS: '/bin/false',
    GIT_PAGER: 'cat',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'safe.directory',
    GIT_CONFIG_VALUE_0: SANDBOX_WORKSPACE_DIR,
    YUYU_TEAM_ISOLATED: '1',
  }

  for (const [key, value] of Object.entries(options.bootstrapEnv ?? {})) {
    if (!ALLOWED_TEAM_ENV_KEYS.has(key)) {
      throw new Error(`Disallowed bootstrap environment variable for team sandbox: ${key}`)
    }
    if (value.includes('\0')) {
      throw new Error(`Invalid NUL byte in team sandbox environment variable: ${key}`)
    }
    base[key] = value
  }

  return base
}

export interface VerifyTeamEnvContext {
  /** Host user's real home directory path (must never appear in sandbox env values). */
  hostHomeDir?: string | null
  /** Sensitive host paths (e.g. personal memory dir, host data dir) that must not leak. */
  forbiddenPathSubstrings?: readonly string[]
  /** Secret values (e.g. local API key, bridgeToken, permissionNonce) that must never appear in env. */
  forbiddenSecrets?: readonly string[]
}

/**
 * Verifies the final merged environment immediately before spawning an isolated team process.
 * Throws if any forbidden variable, non-allowlisted key, host personal path, or secret survived
 * launch-spec merging.
 */
export function assertSanitizedTeamEnv(
  finalEnv: Readonly<Record<string, string | undefined>>,
  context: VerifyTeamEnvContext = {},
): void {
  if (finalEnv.HOME !== SANDBOX_HOME_DIR) {
    throw new Error(`Team sandbox HOME must be ${SANDBOX_HOME_DIR}, got ${String(finalEnv.HOME)}`)
  }
  if (finalEnv.PI_CODING_AGENT_DIR !== SANDBOX_PI_AGENT_DIR) {
    throw new Error(
      `Team sandbox PI_CODING_AGENT_DIR must be ${SANDBOX_PI_AGENT_DIR}, got ${String(finalEnv.PI_CODING_AGENT_DIR)}`,
    )
  }
  if (finalEnv.GIT_CONFIG_NOSYSTEM !== '1' || finalEnv.GIT_CONFIG_GLOBAL !== '/dev/null') {
    throw new Error('Team sandbox Git isolation env vars must disable global and system configs.')
  }
  if (
    finalEnv.GIT_CONFIG_COUNT !== '1' ||
    finalEnv.GIT_CONFIG_KEY_0 !== 'safe.directory' ||
    finalEnv.GIT_CONFIG_VALUE_0 !== SANDBOX_WORKSPACE_DIR
  ) {
    throw new Error(
      'Team sandbox Git inline config may only trust the isolated /workspace directory.',
    )
  }

  const forbiddenPaths = [
    ...(context.hostHomeDir ? [context.hostHomeDir] : []),
    ...(context.forbiddenPathSubstrings ?? []),
  ].filter((value) => value.trim().length > 1)

  const forbiddenSecrets = (context.forbiddenSecrets ?? []).filter((value) => value.length >= 4)

  for (const [key, value] of Object.entries(finalEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (
      FORBIDDEN_ENV_EXACT.has(key) ||
      FORBIDDEN_ENV_EXACT.has(upper) ||
      FORBIDDEN_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
    ) {
      throw new Error(`Forbidden environment variable leaked into team sandbox: ${key}`)
    }
    if (!ALLOWED_TEAM_ENV_KEYS.has(key)) {
      throw new Error(`Unlisted environment variable leaked into team sandbox: ${key}`)
    }
    if (value.includes('\0')) {
      throw new Error(`NUL byte found in team sandbox environment variable: ${key}`)
    }
    for (const hostPath of forbiddenPaths) {
      if (value.includes(hostPath)) {
        throw new Error(`Host path leaked into team sandbox environment variable: ${key}`)
      }
    }
    for (const secret of forbiddenSecrets) {
      if (value.includes(secret)) {
        throw new Error(`Credential value leaked into team sandbox environment variable: ${key}`)
      }
    }
  }
}
