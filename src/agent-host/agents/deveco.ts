import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { AgentDefinition } from '../catalog'
import { getEnv } from '../find-command'
import { packageCli } from '../installed-cli'

// DevEco Code 0.2.6 shares MCP names across sessions in a folder and gives tool calls no
// session ID. Keep each session in its own CLI and its embedded server on loopback.
export const DEVECO: AgentDefinition = {
  id: 'deveco',
  name: 'DevEco Code',
  registryId: 'deveco-code',
  launch: {
    kind: 'binary',
    command: 'deveco',
    args: ['acp', '--hostname', '127.0.0.1', '--port', '0', '--mdns', 'false'],
    perSession: true,
  },
  protocol: 'acp-folders',
  folderConfigOff: { DEVECO_DISABLE_PROJECT_CONFIG: '1' },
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
  terminalLogins: [
    {
      id: 'deveco-login',
      name: 'deveco.auth.login',
      description: 'deveco.auth.description',
      args: ['auth', 'login'],
    },
  ],
  limitsReason: 'not-yet-supported',
}

// The official package has no Linux build.
export function supportsDevEco(platform: Platform): boolean {
  return platform === 'darwin' || platform === 'win32'
}
