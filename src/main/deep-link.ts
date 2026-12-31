// Handles `kettu://` custom protocol registration and sanitized deep-link dispatch in main.

import type { AppCommand } from '@shared/ipc'
import { parseNavigationDeepLink } from '@shared/deep-links'
import { parseMarketplaceLink } from '@shared/marketplace-links'
import {
  parseNativeTeamInviteDeepLink,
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
import { HOSTED_TEAMS, TEAM_INSTANCES } from '@shared/yuyu/features'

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
  /** Enables company server & team invite deep links; defaults to `TEAM_INSTANCES`. */
  teamInstancesEnabled?: boolean
  hostedTeamsEnabled?: boolean
}

export interface DeepLinkDispatcher {
  /** Processes an incoming deep-link URL; returns true when a command was dispatched or queued. */
  handle(rawUrl: string): boolean
  /** Flushes any cold-start deep links once the main window is ready. */
  markReady(): void
}

const MAX_PENDING_COMMANDS = 4
const LEGACY_URL_PREFIX = 'kettu://'
const YUYU_URL_PREFIX = `${YUYU_URL_SCHEME}://`

function isSupportedDeepLink(raw: string): boolean {
  return isYuyuDeepLink(raw) || raw.trim().toLowerCase().startsWith(LEGACY_URL_PREFIX)
}

function normalizeDeepLinkScheme(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.toLowerCase().startsWith(LEGACY_URL_PREFIX)) {
    return `${YUYU_URL_PREFIX}${trimmed.slice(LEGACY_URL_PREFIX.length)}`
  }
  return trimmed
}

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

/**
 * Extracts and reconstructs the target invite URL from either:
 * - `yuyu://team/invite/<instanceId>#<token>[.<v>.<seq>.<hash>]` (native team invite deep link), or
 * - `yuyu://team/invite?url=...#<token>` (wrapped HTTPS invite link).
 */
function resolveTeamInviteDeepLink(
  rawUrl: string,
): { link: string; redacted: string; secrets: string[] } | null {
  const native = parseNativeTeamInviteDeepLink(rawUrl)
  if (native) {
    const secrets = native.secret ? [native.token, native.secret] : [native.token]
    return {
      link: rawUrl.trim(),
      redacted: `yuyu://team/invite/${native.instanceId}`,
      secrets,
    }
  }
  const parsedLink = URL.parse(rawUrl)
  if (!parsedLink || parsedLink.hostname.toLowerCase() !== 'team') return null
  const path = parsedLink.pathname.replace(/\/+$/, '')
  if (path !== '/invite') return null
  let target = parsedLink.searchParams.get('url') ?? ''
  if (target && !target.includes('#') && parsedLink.hash.length > 1) {
    target = `${target}${parsedLink.hash}`
  }
  const invite = parseTeamInviteLink(target)
  if (!invite) return null
  return { link: target, redacted: redactTeamInviteUrl(target), secrets: [invite.token] }
}

/** Extracts and registers any embedded deep-link secrets before logging starts. */
export function registerDeepLinkArgvSecrets(
  argv: readonly string[],
  registerSecret: (secret: string) => void,
): void {
  for (const arg of argv) {
    if (typeof arg !== 'string' || !isSupportedDeepLink(arg)) continue
    const normalized = normalizeDeepLinkScheme(arg)
    for (const secret of extractDeepLinkSecrets(normalized)) {
      registerSecret(secret)
    }
    const invite = resolveTeamInviteDeepLink(normalized)
    if (invite) {
      for (const secret of invite.secrets) registerSecret(secret)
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
      if (!isSupportedDeepLink(rawUrl)) return false
      const normalizedUrl = normalizeDeepLinkScheme(rawUrl)

      // Register any embedded API key or team invite token/verification secret before logging.
      for (const secret of extractDeepLinkSecrets(normalizedUrl)) {
        options.registerSecret(secret)
      }
      const inviteLink = resolveTeamInviteDeepLink(normalizedUrl)
      if (inviteLink) {
        for (const secret of inviteLink.secrets) options.registerSecret(secret)
      }

      const safeUrl = redactYuyuDeepLink(normalizedUrl)
      const teamEnabled = options.teamInstancesEnabled ?? TEAM_INSTANCES

      if (teamEnabled) {
        // Handle `yuyu://server` company server links: pass only the normalized origin so external
        // deep links can never prefill or bypass out-of-band certificate fingerprint verification.
        const serverImport = parseServerConfigImport(normalizedUrl)
        if (serverImport) {
          options.log.info('Received company server deep link', {
            origin: serverImport.origin,
          })
          dispatch({ kind: 'open-team-server-add', initialUrl: serverImport.origin })
          return true
        }
      }
      if (teamEnabled || (options.hostedTeamsEnabled ?? HOSTED_TEAMS)) {
        // Handle team invite deep links (native 4-part/1-part or wrapped HTTPS); secrets redacted.
        if (inviteLink) {
          options.log.info('Received team invite deep link', {
            url: inviteLink.redacted,
          })
          dispatch({ kind: 'open-team-invite', initialLink: inviteLink.link })
          return true
        }
      }

      const listing = parseMarketplaceLink(rawUrl)
      if (listing !== null) {
        options.log.info('Received Marketplace listing deep link', { url: safeUrl })
        dispatch({ kind: 'open-marketplace-listing', address: listing })
        return true
      }

      if (
        rawUrl.toLowerCase().startsWith(YUYU_URL_PREFIX) &&
        (URL.parse(rawUrl)?.hostname.toLowerCase() === 'marketplace' ||
          /^yuyu:\/\/marketplace[:/?#]/i.test(rawUrl))
      ) {
        dispatch({ kind: 'marketplace-link-invalid' })
        return true
      }

      const navigation = parseNavigationDeepLink(normalizedUrl)
      if (navigation.ok) {
        if (navigation.target.kind === 'session') {
          options.log.info('Received session navigation deep link', {
            url: safeUrl,
            hasHost: Boolean(navigation.target.hostId),
          })
          dispatch({
            kind: 'open-session',
            sessionId: navigation.target.sessionId,
            ...(navigation.target.hostId ? { hostId: navigation.target.hostId } : {}),
            fromDeepLink: true,
          })
          return true
        }
        if (navigation.target.kind === 'artifact') {
          options.log.info('Received artifact navigation deep link', {
            url: safeUrl,
            hasPlace: navigation.target.place !== null,
          })
          dispatch({
            kind: 'open-artifact',
            artifactId: navigation.target.artifactId,
            ...(navigation.target.place ? { place: navigation.target.place } : {}),
            fromDeepLink: true,
          })
          return true
        }
        if (navigation.target.kind === 'request') {
          options.log.info('Received request navigation deep link', {
            url: safeUrl,
            hasHost: Boolean(navigation.target.hostId),
          })
          dispatch({
            kind: 'open-request',
            requestId: navigation.target.requestId,
            ...(navigation.target.hostId ? { hostId: navigation.target.hostId } : {}),
            fromDeepLink: true,
          })
          return true
        }
        options.log.info('Received project navigation deep link', {
          url: safeUrl,
          by: navigation.target.path ? 'path' : 'id',
          hasHost: Boolean(navigation.target.hostId),
        })
        dispatch({
          kind: 'open-project-target',
          ...(navigation.target.path ? { path: navigation.target.path } : {}),
          ...(navigation.target.id ? { id: navigation.target.id } : {}),
          ...(navigation.target.hostId ? { hostId: navigation.target.hostId } : {}),
        })
        return true
      }

      if (navigation.reason !== 'not_navigation_link') {
        options.log.warn('Rejected invalid navigation deep link', {
          url: safeUrl,
          reason: navigation.reason,
        })
        return false
      }

      const parsed = parseProviderImportLink(normalizedUrl)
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
