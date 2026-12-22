// Minimal isolated Pi extension for team task runs.
//
// Security properties:
// - Reads bootstrap credentials (`providers` with per-run bridge token, `permissionNonce`)
//   EXCLUSIVELY once from anonymous pipe fd 3 and immediately closes fd 3; never reads or leaves
//   secrets in `process.env` (`/proc/<pid>/environ`), `argv`, or `globalThis`.
// - Keeps `permissionNonce` strictly inside a private module closure.
// - Forces `project_trust` to untrusted so repository-local `.pi/extensions` never load.
// - Loads ZERO MCP servers, ZERO personal skills, and ZERO personal memory.
// - Intercepts EVERY `tool_call` with zero auto-allow bypasses, failing closed if the host gate
//   is unavailable, rejects, or throws.

import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PERMISSION_GATE_SYMBOL_KEY, PERMISSION_TITLE } from '../pi/extension'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours

export const TEAM_PI_EXTENSION_FILENAME = 'team-pi-extension.mjs'
export const TEAM_BOOTSTRAP_FD = 3

export const TEAM_PI_EXTENSION_SOURCE = `// Written by ${PRODUCT_NAME}: isolated team execution gate for Pi.
import fs from 'node:fs'

const GATE_STATE = Symbol.for(${JSON.stringify(PERMISSION_GATE_SYMBOL_KEY)})

let bootstrapConsumed = false
let privateState = null

function readBootstrapOnce() {
  if (bootstrapConsumed) return privateState
  bootstrapConsumed = true
  try {
    const raw = fs.readFileSync(${TEAM_BOOTSTRAP_FD}, 'utf8')
    try {
      fs.closeSync(${TEAM_BOOTSTRAP_FD})
    } catch {}
    const parsed = JSON.parse(raw || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      privateState = {
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        permissionGate: parsed.permissionGate === true,
        permissionNonce:
          typeof parsed.permissionNonce === 'string' ? parsed.permissionNonce : '',
      }
    }
  } catch {
    try {
      fs.closeSync(${TEAM_BOOTSTRAP_FD})
    } catch {}
    privateState = null
  }
  return privateState
}

export default function yuyuTeamIsolated(pi) {
  const held = readBootstrapOnce()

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

  if (held && Array.isArray(held.providers) && typeof pi.registerProvider === 'function') {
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
        !held ||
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
