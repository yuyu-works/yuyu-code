import { createHash } from 'node:crypto'
import type { MarketServer } from '@shared/marketplace'
import { mcpProjectRevision } from '@shared/mcp-server-edit'
import type { Platform } from '@shared/platform'
import { hostSettingsPart } from '@shared/remote/host-admin'
import type { SettingsFile } from '@shared/settings'
import { mcpTargetOf } from '@shared/yuyu/mcp-key-targets'
import type { MarketKeys } from './market-keys'

export function marketKeyVersion(server: MarketServer): string {
  return createHash('sha256').update(mcpTargetOf(server)).digest('hex')
}

export function settingsWithKeyVersions(file: SettingsFile, platform?: Platform) {
  const part = hostSettingsPart(file, platform)
  const servers = part.marketplace.mcp
  if (servers.length > 0) {
    part.mcpServerRevisions = Object.fromEntries(
      servers.map((server) => [server.id, mcpProjectRevision(server)]),
    )
    part.mcpKeyTargetVersions = Object.fromEntries(
      servers.map((server) => [server.id, marketKeyVersion(server)]),
    )
  }
  return part
}

export function setDeviceKeys(
  keys: Pick<MarketKeys, 'set'>,
  params: Record<string, unknown>,
  deviceId: string,
) {
  const { patch, expectedTargetVersion } = params
  return expectedTargetVersion === undefined
    ? keys.set(patch, deviceId)
    : keys.set(patch, deviceId, expectedTargetVersion)
}
