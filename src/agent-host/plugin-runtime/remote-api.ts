// Tier 2 QuickJS 插件远程数据原语 API：
// - `remote.hosts.list`（权限：`remote.hosts`）
// - `remote.forward.listPorts` / `open` / `close` / `list`（权限：`remote.forward`）
// - `remote.inbox.status` / `send`（权限：`remote.stream`）
// - `remote.stream.send`（权限：`remote.stream`，单条消息 UTF-8 JSON 上限 256 KiB）
// 每项调用均由 `PluginHostClient` 强制走 `missingPermission` 鉴权，并在此层完成严格参数校验后桥接至主进程与 `remote-host`。

import { PluginCallError, pluginCallErrorCode } from '@shared/plugin-host'
import {
  PLUGIN_REMOTE_INBOX_MAX_BYTES,
  type PluginRemoteAnswer,
  type PluginRemoteCall,
  type PluginRemoteForwardTunnel,
  type PluginRemoteHostSummary,
  type PluginRemoteInboxSendResult,
  type PluginRemoteInboxStatus,
  type PluginRemotePortSummary,
} from '@shared/plugin-remote'
import { encodeTier2Message, TIER2_MAX_MESSAGE_BYTES } from '@shared/plugin-stream-bus'
import { isValidChannelName } from '@shared/remote/data-lane'
import { sanitizeInboxFilename } from '@shared/remote/inbox'
import { isValidForwardPort } from '@shared/remote/user-forwards'
import { missingPermission, type PluginApiCall } from './call'
import type { PluginFiles } from './files'

const MAX_HOST_ID_CHARS = 128
const MAX_TUNNEL_ID_CHARS = 128

/** 远程数据原语执行器依赖（由 AgentHost 注入，桥接至主进程与 remote-host）。 */
export interface PluginRemoteDeps {
  call(pluginId: string, call: PluginRemoteCall): Promise<PluginRemoteAnswer>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHostId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_HOST_ID_CHARS) {
    throw new PluginCallError('invalid_params', 'hostId must be a non-empty string')
  }
  return value.trim()
}

function parseTunnelId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_TUNNEL_ID_CHARS
  ) {
    throw new PluginCallError('invalid_params', 'tunnelId must be a non-empty string')
  }
  return value.trim()
}

/** Builds the Tier 2 plugin remote data API map; preserves exact `permission` even when unbridged. */
export function remoteCalls(
  deps?: PluginRemoteDeps,
  files?: PluginFiles,
): Record<string, PluginApiCall> {
  const invoke = async (
    pluginId: string,
    call: PluginRemoteCall,
    name: string,
  ): Promise<unknown> => {
    if (!deps) {
      throw new PluginCallError('unavailable', `${name} is unavailable in this host`)
    }
    const answer = await deps.call(pluginId, call)
    if (!answer.ok) {
      throw new PluginCallError(
        pluginCallErrorCode(answer.code),
        // Plugins written before `error.code` read the code off the front of the message.
        `${answer.code}: ${answer.message}`,
      )
    }
    return answer.result
  }

  return {
    'remote.hosts.list': {
      permission: 'remote.hosts',
      run: ({ pluginId }) =>
        invoke(pluginId, { kind: 'hosts.list' }, 'remote.hosts.list') as Promise<
          PluginRemoteHostSummary[]
        >,
    },
    'remote.forward.listPorts': {
      permission: 'remote.forward',
      run: async ({ pluginId }, [hostId]) =>
        (await invoke(
          pluginId,
          { kind: 'forward.listPorts', hostId: parseHostId(hostId) },
          'remote.forward.listPorts',
        )) as PluginRemotePortSummary[],
    },
    'remote.forward.open': {
      permission: 'remote.forward',
      run: async ({ pluginId }, [params]) => {
        if (!isRecord(params)) {
          throw new PluginCallError(
            'invalid_params',
            'remote.forward.open expects an options object',
          )
        }
        const hostId = parseHostId(params.hostId)
        if (!isValidForwardPort(params.remotePort)) {
          throw new PluginCallError(
            'invalid_params',
            'remotePort must be an integer between 1 and 65535',
          )
        }
        let localPort: number | undefined
        if (params.localPort !== undefined) {
          if (
            typeof params.localPort !== 'number' ||
            !Number.isInteger(params.localPort) ||
            params.localPort < 0 ||
            params.localPort > 65535
          ) {
            throw new PluginCallError(
              'invalid_params',
              'localPort must be 0 or an integer between 1 and 65535',
            )
          }
          if (params.localPort > 0) localPort = params.localPort
        }
        return (await invoke(
          pluginId,
          {
            kind: 'forward.open',
            hostId,
            remotePort: params.remotePort,
            ...(localPort !== undefined ? { localPort } : {}),
          },
          'remote.forward.open',
        )) as PluginRemoteForwardTunnel
      },
    },
    'remote.forward.close': {
      permission: 'remote.forward',
      run: async ({ pluginId }, [tunnelId]) =>
        invoke(
          pluginId,
          { kind: 'forward.close', tunnelId: parseTunnelId(tunnelId) },
          'remote.forward.close',
        ),
    },
    'remote.forward.list': {
      permission: 'remote.forward',
      run: async ({ pluginId }) =>
        (await invoke(
          pluginId,
          { kind: 'forward.list' },
          'remote.forward.list',
        )) as PluginRemoteForwardTunnel[],
    },
    'remote.inbox.status': {
      permission: 'remote.stream',
      run: async ({ pluginId }) =>
        (await invoke(
          pluginId,
          { kind: 'inbox.status' },
          'remote.inbox.status',
        )) as PluginRemoteInboxStatus,
    },
    'remote.inbox.send': {
      permission: 'remote.stream',
      run: async ({ pluginId, permissions }, [params]) => {
        // Validate authorization, parameters, bridge availability, and handle ownership before
        // consuming the one-time handle so invalid or unauthorized calls never burn a valid handle.
        const missing = missingPermission('remote.stream', permissions)
        if (missing) {
          throw new PluginCallError(
            'permission_denied',
            `remote.inbox.send requires the ${missing} permission`,
          )
        }
        if (!isRecord(params)) {
          throw new PluginCallError('invalid_params', 'remote.inbox.send expects an options object')
        }
        if ('filePath' in params && params.filePath !== undefined) {
          throw new PluginCallError(
            'invalid_params',
            'remote.inbox.send does not accept local file paths; pass a plugin-owned file handle instead',
          )
        }
        const hostId = parseHostId(params.hostId)
        const fileName = sanitizeInboxFilename(params.fileName)
        if (!fileName) {
          throw new PluginCallError('invalid_params', 'fileName must be a valid safe file name')
        }
        if (!deps || !files) {
          throw new PluginCallError('unavailable', 'remote.inbox.send is unavailable in this host')
        }
        if (typeof params.handle !== 'string' || !files.has(pluginId, params.handle)) {
          throw new PluginCallError(
            'not_found',
            'A file handle is unknown, already used or expired',
          )
        }
        const bytes = files.take(pluginId, params.handle)
        if (!bytes) {
          throw new PluginCallError(
            'not_found',
            'A file handle is unknown, already used or expired',
          )
        }
        if (bytes.byteLength === 0 || bytes.byteLength > PLUGIN_REMOTE_INBOX_MAX_BYTES) {
          throw new PluginCallError(
            'too_large',
            `File payload must be 1 byte to ${PLUGIN_REMOTE_INBOX_MAX_BYTES} bytes`,
          )
        }
        const dataBase64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
          'base64',
        )
        return (await invoke(
          pluginId,
          {
            kind: 'inbox.send',
            hostId,
            fileName,
            dataBase64,
          },
          'remote.inbox.send',
        )) as PluginRemoteInboxSendResult
      },
    },
    'remote.stream.send': {
      permission: 'remote.stream',
      run: async ({ pluginId }, [params]) => {
        if (!isRecord(params)) {
          throw new PluginCallError(
            'invalid_params',
            'remote.stream.send expects an options object',
          )
        }
        const hostId = parseHostId(params.hostId)
        if (!isValidChannelName(params.channel)) {
          throw new PluginCallError(
            'invalid_params',
            `Invalid channel name: ${String(params.channel)}`,
          )
        }
        // 在 agent-host 侧提前校验可序列化性与 256 KiB UTF-8 JSON 硬上限，避免超大载荷跨进程复制。
        try {
          encodeTier2Message(params.payload)
        } catch (error) {
          throw new PluginCallError(
            params.payload === undefined ? 'invalid_params' : 'too_large',
            error instanceof Error
              ? error.message
              : `Payload must be JSON-serializable within ${TIER2_MAX_MESSAGE_BYTES} bytes`,
            { cause: error },
          )
        }
        return invoke(
          pluginId,
          {
            kind: 'stream.send',
            hostId,
            channel: params.channel,
            payload: params.payload,
          },
          'remote.stream.send',
        )
      },
    },
  }
}
