import { createHash, randomUUID } from 'node:crypto'
import type { MarketServer } from '@shared/marketplace'
import { mcpProjectRevision } from '@shared/mcp-server-edit'
import type { Platform } from '@shared/platform'
import { hostSettingsPart } from '@shared/remote/host-admin'
import type { SettingsFile } from '@shared/settings'
import { mcpTargetOf } from '@shared/yuyu/mcp-key-targets'
import type { MarketKeys } from './market-keys'

/** Opaque per-store generations. A restart or reinstall also invalidates old forms. */
export class MarketKeyVersions {
  private readonly destinations = new Map<string, string>()

  target(server: MarketServer): string {
    const marker = this.destinations.get(server.id) ?? randomUUID()
    this.destinations.set(server.id, marker)
    return createHash('sha256').update(marker).update(mcpTargetOf(server)).digest('hex')
  }

  moved(id: string): void {
    this.destinations.delete(id)
  }
}

export function settingsWithKeyVersions(
  file: SettingsFile,
  platform: Platform | undefined,
  keys: Pick<MarketKeys, 'versions'>,
) {
  const part = hostSettingsPart(file, platform)
  const servers = part.marketplace.mcp
  if (servers.length > 0) {
    part.mcpServerRevisions = Object.fromEntries(
      servers.map((server) => [server.id, mcpProjectRevision(server)]),
    )
    part.mcpKeyTargetVersions = Object.fromEntries(
      servers.map((server) => [server.id, keys.versions.target(server)]),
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
