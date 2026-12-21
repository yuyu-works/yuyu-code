// Handles `kettu://` custom protocol registration and sanitized deep-link dispatch in main.

import type { AppCommand } from '@shared/ipc'
import {
  parseServerConfigImport,
  parseTeamInviteLink,
  redactTeamInviteUrl,
} from '@shared/instances'
import {
  YUYU_URL_SCHEME,
  extractDeepLinkSecrets,
  isYuyuDeepLink,
  parseProviderImportLink,
  redactYuyuDeepLink,
} from '@shared/provider-links'

export interface ProtocolClientApp {
  isPackaged: boolean
  setAsDefaultProtocolClient(protocol: string): boolean
}

export interface DeepLinkLogger {
  info(message: string, meta?: Record<string, unknown>): void
  warn(message: string, meta?: Record<string, unknown>): void
}

export interface DeepLinkDispatcherOptions {
  isQuitting: () => boolean
  registerSecret: (secret: string) => void
  sendCommand: (command: AppCommand) => void
  log: DeepLinkLogger
}

export interface DeepLinkDispatcher {
  /** Processes an incoming deep-link URL; returns true when a command was dispatched or queued. */
  handle(rawUrl: string): boolean
  /** Flushes any cold-start deep links once the main window is ready. */
  markReady(): void
}

const MAX_PENDING_COMMANDS = 4

/**
 * Registers Kettu as the OS handler for `kettu://` in packaged builds.
 * Development runs intentionally skip registration so `pnpm dev` does not hijack the installed app.
 */
export function registerYuyuProtocolClient(app: ProtocolClientApp, log?: DeepLinkLogger): boolean {
  if (!app.isPackaged) return false
  try {
    const ok = app.setAsDefaultProtocolClient(YUYU_URL_SCHEME)
    if (!ok) {
      log?.warn('Could not register custom URL protocol client', { scheme: YUYU_URL_SCHEME })
    }
    return ok
  } catch (error) {
    log?.warn('Failed to register custom URL protocol client', {
      scheme: YUYU_URL_SCHEME,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

/** Extracts and registers any embedded deep-link secrets before logging starts. */
export function registerDeepLinkArgvSecrets(
  argv: readonly string[],
  registerSecret: (secret: string) => void,
): void {
  for (const arg of argv) {
    if (typeof arg !== 'string' || !isYuyuDeepLink(arg)) continue
    for (const secret of extractDeepLinkSecrets(arg)) {
      registerSecret(secret)
    }
  }
}

/**
 * Creates the main-process deep-link dispatcher.
 * Security invariant: secrets are registered with the redactor first, and only the redacted
 * `kettu://<host><path>` summary is ever logged.
 */
export function createDeepLinkDispatcher(options: DeepLinkDispatcherOptions): DeepLinkDispatcher {
  let ready = false
  let pending: AppCommand[] = []

  const dispatch = (command: AppCommand): void => {
    if (options.isQuitting()) return
    if (!ready) {
      pending = [...pending.slice(-(MAX_PENDING_COMMANDS - 1)), command]
      return
    }
    options.sendCommand(command)
  }

  return {
    handle(rawUrl: string): boolean {
      if (!isYuyuDeepLink(rawUrl)) return false

      // Register any embedded API key with the log redactor before doing anything else.
      for (const secret of extractDeepLinkSecrets(rawUrl)) {
        options.registerSecret(secret)
      }

      const safeUrl = redactYuyuDeepLink(rawUrl)

      // Handle `yuyu://server` or `yuyu://server/add?...` company server configuration links.
      const serverImport = parseServerConfigImport(rawUrl)
      if (serverImport) {
        options.log.info('Received company server deep link', {
          origin: serverImport.origin,
          hasFingerprint: Boolean(serverImport.fingerprint),
        })
        dispatch({ kind: 'open-team-server-add', initialUrl: rawUrl })
        return true
      }

      // Handle `yuyu://team/invite?url=https://.../team/invite#<token>` links; redact fragment secret first.
      const parsedLink = URL.parse(rawUrl)
      if (parsedLink && parsedLink.hostname.toLowerCase() === 'team') {
        const path = parsedLink.pathname.replace(/\/+$/, '')
        if (path === '/invite') {
          const target = parsedLink.searchParams.get('url') ?? ''
          const invite = parseTeamInviteLink(target)
          if (invite) {
            options.registerSecret(invite.token)
            options.log.info('Received team invite deep link', {
              url: redactTeamInviteUrl(target),
            })
            dispatch({ kind: 'open-team-invite', initialLink: target })
            return true
          }
        }
      }

      const parsed = parseProviderImportLink(rawUrl)
      if (parsed.ok) {
        options.log.info('Received provider import deep link', {
          url: safeUrl,
          mode: parsed.draft.presetId ? 'preset' : 'custom',
          hasKey: Boolean(parsed.draft.apiKey),
        })
        dispatch({ kind: 'import-provider', draft: parsed.draft })
        return true
      }

      if (parsed.reason === 'not_provider_import') {
        options.log.info('Ignored unsupported deep link path', { url: safeUrl })
        return false
      }

      options.log.warn('Rejected invalid provider import deep link', {
        url: safeUrl,
        reason: parsed.reason,
      })
      dispatch({ kind: 'import-provider-invalid', reason: parsed.reason })
      return true
    },

    markReady(): void {
      if (ready) return
      ready = true
      if (options.isQuitting()) {
        pending = []
        return
      }
      const queued = pending
      pending = []
      for (const command of queued) {
        options.sendCommand(command)
      }
    },
  }
}
