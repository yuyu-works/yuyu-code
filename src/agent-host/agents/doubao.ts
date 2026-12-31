import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { AgentDefinition } from '../catalog'
import { getEnv } from '../find-command'
import { packageCli } from '../installed-cli'

// Doubao CLI in its ACP mode, checked on @bytedance/doubao-cli 2.42.1. The npm package downloads
// its native runtime during postinstall, so Kettu installs it globally through npm rather than as
// an `--ignore-scripts` adapter package.
export const DOUBAO: AgentDefinition = {
  id: 'doubao',
  name: 'Doubao CLI',
  registryId: 'doubao',
  modelApi: { unsupported: 'vendor-cloud' },
  launch: { kind: 'binary', command: 'doubao', args: ['acp', 'serve'] },
  // Suppress the interactive update prompt while running under Kettu.
  env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' },
  requiresNode: '>=18',
  // artifacts.json in @bytedance/doubao-cli 2.42.1 ships native runtimes for these four targets.
  builds: { darwin: ['arm64'], linux: ['arm64', 'x64'], win32: ['x64'] },
  install: {
    hint: 'yuyu:detect.hint.doubao',
    url: 'https://www.doubao.com/work/docs/zh-cn/doubao-cli',
    guide: 'https://www.doubao.com/work/docs/zh-cn/doubao-cli',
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
  installs: { npm: '@bytedance/doubao-cli' },
  // 2.41.1 declares no authMethods; 2.42.1 declares a terminal method that re-invokes `doubao`
  // with DOUBAO_CLI_ACP_LOGIN=1. Running `doubao login` works consistently before and after
  // initialize across both versions.
  terminalLogins: [
    {
      id: 'doubao-login',
      name: 'yuyu:doubao.auth.login',
      description: 'yuyu:doubao.auth.description',
      args: ['login'],
      replaces: ['doubao-login'],
    },
  ],
  limitsReason: 'not-yet-supported',
}

export function supportsDoubao(platform: Platform, arch: string = process.arch): boolean {
  return DOUBAO.builds?.[platform]?.includes(arch) ?? false
}
