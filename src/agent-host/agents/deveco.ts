import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { AgentDefinition } from '../catalog'
import { getEnv } from '../find-command'
import { packageCli } from '../installed-cli'

// DevEco Code in its ACP mode, checked on 0.3.1. It is built on OpenCode, with its commands,
// variables and files under its own names. It carries no added agents: DEVECO_CONFIG_DIR moves only
// its configuration, while its sign-in and sessions stay in ~/.local/share/deveco.
// yuyu: 0.2.6 shares MCP names across sessions in a folder and gives tool calls no session ID, so
// each session keeps a CLI of its own, with its embedded server on loopback.
export const DEVECO: AgentDefinition = {
  id: 'deveco',
  name: 'DevEco Code',
  registryId: 'deveco',
  launch: {
    kind: 'binary',
    command: 'deveco',
    args: ['acp', '--hostname', '127.0.0.1', '--port', '0', '--mdns', 'false'],
    perSession: true,
  },
  // Kettu updates it through npm, so its own updater stays off.
  env: { DEVECO_DISABLE_AUTOUPDATE: '1' },
  // It runs a folder's plugins and MCP servers at `session/new`.
  protocol: 'acp-folders',
  folderConfigOff: { DEVECO_DISABLE_PROJECT_CONFIG: '1' },
  requiresNode: '>=22',
  // The package also names Linux, but its publisher builds no program for it.
  builds: { darwin: ['arm64', 'x64'], win32: ['x64'] },
  install: {
    hint: 'detect.hint.deveco',
    url: 'https://www.npmjs.com/package/@deveco/deveco-code',
    guide: 'https://gitcode.com/openharmony-sig/deveco-code/blob/develop/README.md',
    notice: 'detect.devecoInstallNotice',
  },
  cli: {
    ...packageCli('deveco'),
    installedAt: (env, platform) => {
      const prefix = getEnv(env, 'npm_config_prefix', platform)
      if (platform === 'win32') {
        const appData = getEnv(env, 'APPDATA', platform)
        const bin = prefix || (appData && path.win32.join(appData, 'npm'))
        return bin ? [path.win32.join(bin, 'deveco.cmd')] : []
      }
      return prefix ? [path.posix.join(prefix, 'bin', 'deveco')] : []
    },
  },
  // The method it declares names OpenCode's command, `opencode auth login`.
  terminalLogins: [
    {
      id: 'deveco-login',
      name: 'deveco.auth.huawei',
      description: 'deveco.auth.huaweiDescription',
      args: ['auth', 'login'],
      replaces: ['opencode-login'],
    },
  ],
  limitsReason: 'not-yet-supported',
}

/** Whether the publisher builds a program for the system, whatever its processor. */
export function supportsDevEco(platform: Platform): boolean {
  return DEVECO.builds?.[platform] !== undefined
}
