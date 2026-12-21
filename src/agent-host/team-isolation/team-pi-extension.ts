// Minimal isolated Pi extension for team task runs.
//
// Compared to the personal Pi extension, this team-only extension:
// - Registers ONLY the single policy-allowlisted intranet provider from `KETTU_MODEL_PROVIDERS`.
// - Immediately deletes every Kettu/Yuyu bootstrap env var so child shell tools never inherit
//   the per-run bridge token or permission nonce.
// - Forces `project_trust` to untrusted so repository-local `.pi/extensions` never load.
// - Loads ZERO MCP servers, ZERO personal skills, and ZERO personal memory.
// - Intercepts EVERY tool_call with zero auto-allow bypasses, failing closed if the host gate
//   is unavailable, rejects, or throws.

import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  PERMISSION_ENFORCED_VARIABLE,
  PERMISSION_GATE_SYMBOL_KEY,
  PERMISSION_GATE_VARIABLE,
  PERMISSION_NONCE_VARIABLE,
  PERMISSION_TITLE,
  PROJECT_TRUST_VARIABLE,
  PROVIDERS_VARIABLE,
} from '../pi/extension'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours

export const TEAM_PI_EXTENSION_FILENAME = 'team-pi-extension.mjs'

export const TEAM_PI_EXTENSION_SOURCE = `// Written by ${PRODUCT_NAME}: isolated team execution gate for Pi.
const HELD = Symbol.for('yuyu.team.session')
const GATE_STATE = Symbol.for(${JSON.stringify(PERMISSION_GATE_SYMBOL_KEY)})

function parseProviders(text) {
  try {
    const list = JSON.parse(text || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export default function yuyuTeamIsolated(pi) {
  const env = process.env
  const held = globalThis[HELD] ?? {
    providers: parseProviders(env.${PROVIDERS_VARIABLE}),
    permissionGate: env.${PERMISSION_GATE_VARIABLE} === '1',
    permissionNonce:
      typeof env.${PERMISSION_NONCE_VARIABLE} === 'string'
        ? env.${PERMISSION_NONCE_VARIABLE}
        : '',
  }
  globalThis[HELD] = held

  // Erase bootstrap secrets from process.env before any provider request or tool subprocess runs.
  delete env.${PROVIDERS_VARIABLE}
  delete env.${PERMISSION_GATE_VARIABLE}
  delete env.${PERMISSION_ENFORCED_VARIABLE}
  delete env.${PERMISSION_NONCE_VARIABLE}
  delete env.${PROJECT_TRUST_VARIABLE}
  delete env.YUYU_TEAM_BRIDGE_TOKEN
  delete env.YUYU_TEAM_PROVIDER_BASE_URL
  delete env.YUYU_TEAM_EGRESS_SOCK

  globalThis[GATE_STATE] = Object.freeze({
    active: true,
    enforced: true,
    modes: false,
    teamIsolated: true,
  })

  if (typeof pi.on === 'function') {
    // Always refuse untrusted repository-local extensions in team isolated sessions.
    pi.on('project_trust', () => ({ trusted: 'no', remember: false }))
  }

  if (Array.isArray(held.providers) && typeof pi.registerProvider === 'function') {
    for (const provider of held.providers) {
      if (!provider || typeof provider.providerKey !== 'string') continue
      try {
        pi.registerProvider(provider.providerKey, {
          name: provider.name,
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          api: provider.api,
          ...(provider.headers && typeof provider.headers === 'object'
            ? { headers: provider.headers }
            : {}),
          models: Array.isArray(provider.models) ? provider.models : [],
        })
      } catch (error) {
        console.error('Could not register team provider ' + provider.providerKey + ': ' + error)
      }
    }
  }

  if (typeof pi.on === 'function') {
    pi.on('tool_call', async (event, ctx) => {
      const toolName = typeof event?.toolName === 'string' ? event.toolName : ''
      const parentToolCallId =
        typeof event?.parentToolCallId === 'string' && event.parentToolCallId !== ''
          ? event.parentToolCallId
          : null
      if (
        !held.permissionGate ||
        !held.permissionNonce ||
        !ctx?.hasUI ||
        typeof ctx?.ui?.confirm !== 'function'
      ) {
        return {
          block: true,
          reason: 'Tool call blocked: team isolation permission gate is unavailable',
        }
      }
      try {
        const payload = JSON.stringify({
          nonce: held.permissionNonce,
          toolCallId: typeof event?.toolCallId === 'string' ? event.toolCallId : '',
          toolName,
          input: event?.input ?? {},
          parentToolCallId,
        })
        const allowed = await ctx.ui.confirm(${JSON.stringify(PERMISSION_TITLE)}, payload)
        if (allowed === true) return undefined
        return {
          block: true,
          reason: 'Tool call denied by team isolation permission gate',
        }
      } catch {
        return {
          block: true,
          reason: 'Tool call denied by team isolation permission gate',
        }
      }
    })
  }
}
`

/** Writes the read-only team Pi extension into `runtimeDir`. */
export async function writeTeamPiExtension(runtimeDir: string): Promise<string> {
  await mkdir(runtimeDir, { recursive: true, mode: 0o755 })
  const filePath = path.join(runtimeDir, TEAM_PI_EXTENSION_FILENAME)
  await writeFile(filePath, TEAM_PI_EXTENSION_SOURCE, { encoding: 'utf8', mode: 0o444 })
  await chmod(filePath, 0o444)
  return filePath
}
