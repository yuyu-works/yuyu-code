import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { AgentDefinition } from '../catalog'
import { getEnv } from '../find-command'
import { packageCli } from '../installed-cli'

// ByteDance's official Doubao CLI (`@bytedance/doubao-cli`) in ACP v1 mode, checked on 2.41.1.
// Its ACP server declares no in-protocol auth methods; sign in with `doubao login` in a terminal
// and restart the ACP process when credentials change.
export const DOUBAO: AgentDefinition = {
  id: 'doubao',
  name: 'Doubao CLI',
  registryId: 'doubao',
  launch: {
    kind: 'binary',
    command: 'doubao',
    args: ['acp', 'serve'],
  },
  env: {
    // Keep the wrapper's interactive update check off when spawned as a managed ACP process.
    DOUBAO_CLI_NO_UPDATE_CHECK: '1',
  },
  install: {
    hint: 'yuyu:detect.hint.doubao',
    url: 'https://www.npmjs.com/package/@bytedance/doubao-cli',
    guide: 'https://www.npmjs.com/package/@bytedance/doubao-cli',
    notice: 'yuyu:detect.doubaoInstallNotice',
  },
  cli: {
    ...packageCli('doubao'),
    installedAt: (env, platform) => {
      const prefix = getEnv(env, 'npm_config_prefix', platform)
      if (platform === 'win32') {
        const appData = getEnv(env, 'APPDATA', platform)
        const bin = prefix || (appData && path.win32.join(appData, 'npm'))
        return bin ? [path.win32.join(bin, 'doubao.cmd')] : []
      }
      return prefix ? [path.posix.join(prefix, 'bin', 'doubao')] : []
    },
  },
  terminalLogins: [
    {
      id: 'doubao-login',
      name: 'yuyu:doubao.auth.login',
      description: 'yuyu:doubao.auth.description',
      args: ['login'],
    },
  ],
  modelApi: { unsupported: 'vendor-models-only' },
  limitsReason: 'not-yet-supported',
}

// The official `@bytedance/doubao-cli` package ships native runtimes for macOS ARM64,
// Windows x64 and Linux x64.
export function supportsDoubao(platform: Platform, arch: string = process.arch): boolean {
  return (
    (platform === 'darwin' && arch === 'arm64') ||
    (platform === 'win32' && arch === 'x64') ||
    (platform === 'linux' && arch === 'x64')
  )
}
