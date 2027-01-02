import path from 'node:path'
import type { Platform } from '@shared/platform'
import { deleteEnv, getEnv, type Env } from '../find-command'
import { neutralCodexCwd } from './neutral-cwd'

// openai/codex rust-v0.180.0: rmcp-client/src/utils.rs (create_env_for_mcp_server),
// protocol/src/shell_environment.rs and network-proxy/src/certs.rs.
const UNIX = [
  'HOME',
  'LOGNAME',
  'PATH',
  'SHELL',
  'USER',
  '__CF_USER_TEXT_ENCODING',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'TZ',
]
const WINDOWS = [
  'PATH',
  'PATHEXT',
  'SHELL',
  'COMSPEC',
  'SYSTEMROOT',
  'WINDIR',
  'SYSTEMDRIVE',
  'USERNAME',
  'USERDOMAIN',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'PROGRAMDATA',
  'LOCALAPPDATA',
  'APPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'POWERSHELL',
  'PWSH',
]
const CERTS = [
  'CODEX_CA_CERTIFICATE',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'NODE_EXTRA_CA_CERTS',
  'GIT_SSL_CAINFO',
  'CARGO_HTTP_CAINFO',
  'PIP_CERT',
  'BUNDLE_SSL_CA_CERT',
  'npm_config_cafile',
  'NPM_CONFIG_CAFILE',
]
const RESERVED = [
  'CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN',
  'NODE_REPL_AUTH_TOKEN',
  'CODEX_GUARDIAN_DECISIONS_API_KEY',
  'OPENAI_FEDERATION_RULE_ID',
  'OPENAI_IDENTITY_TOKEN_FILE',
  'OPENAI_IDENTITY_TOKEN_SOURCE',
  'OPENAI_SPIFFE_AUDIENCE',
  'OPENAI_SPIFFE_ID',
  'OPENAI_WORKLOAD_IDENTITY_CONTEXT',
]

export function stdioEnv(
  host: Env,
  env: Record<string, string>,
  names: string[],
  platform: Platform,
): Record<string, string> {
  const result: Record<string, string> = Object.create(null)
  const windows = platform === 'win32'
  for (const name of [...(windows ? WINDOWS : UNIX), ...names]) {
    const value = getEnv(host, name, platform)
    if (typeof value === 'string') result[name] = value
  }
  for (const name of CERTS) {
    const value = getEnv(host, name, platform)
    if (!value) continue
    deleteEnv(result, name, platform)
    const p = windows ? path.win32 : path.posix
    result[name] = p.isAbsolute(value) ? value : p.resolve(neutralCodexCwd(), value)
  }
  for (const [name, value] of Object.entries(env)) {
    if (windows || CERTS.includes(name.toUpperCase())) deleteEnv(result, name, 'win32')
    result[name] = value
  }
  for (const name of RESERVED) deleteEnv(result, name, 'win32')
  return result
}
