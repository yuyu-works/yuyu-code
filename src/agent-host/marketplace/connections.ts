// The sign-ins of the Marketplace's OAuth servers: which are connected, the logins on their way,
// a fresh token for the proxy, and keeping each change with main, which stores it encrypted.
// No token leaves this module except toward the server it was issued for, through the proxy.

import { randomUUID } from 'node:crypto'
import {
  EXA_KEYLESS_MCP_URL,
  EXA_MCP_ID,
  EXA_OAUTH_MCP_URL,
  type ConnectStart,
  type MarketConnection,
  type MarketConnections,
  type MarketServer,
  type McpOAuth,
  type McpSpec,
} from '@shared/marketplace'
import { hostFetch } from '../network'
import { HostError } from '../errors'
import { t } from '../i18n'
import { isPublicHost } from '../plugin-runtime/network'
import type { LogFn } from '../storage'
import { logText } from '../localized-error'
import { SignInError, SignInInputError, signInError, renewalMessage } from './sign-in-error'
import { allowsLocalMcpFetch, defaultPublicFetch } from './mcp-fetch'
import {
  browserLogin,
  detectSignIn,
  deviceLogin,
  isCancelled,
  parseSignIn,
  probe,
  RenewalRefused,
  renew,
  timedFetch,
  type BrowserLogin,
  type DeviceLogin,
  type SignIn,
} from './oauth'

/** Renewed this long before it expires. */
export const RENEW_EARLY_MS = 5 * 60_000
/** After a renewal failed on the way, the next one waits this long. */
const RENEW_RETRY_MS = 30_000

/** How a server reaches its agents: directly, through the proxy with a token, or not at all. */
export type Access = 'open' | 'proxy' | null

export interface ConnectionsDeps {
  log: LogFn
  /** The servers the settings keep. */
  servers(): readonly MarketServer[]
  /**
   * The probe sends the same headers as agents. Throws before the probe when a required value
   * is missing or saved keys await confirmation for this address.
   */
  headers(server: MarketServer): Record<string, string>
  /** Asks main to keep a sign-in, or with null to forget it. */
  keep(serverId: string, state: string | null): void
  /** A server's sign-in changed; `loginId` and `error` close the Connect a window started. */
  changed(serverId: string, connection: MarketConnection, loginId?: string, error?: string): void
  fetch?: typeof fetch
  /** Anti-DNS-rebinding public HTTPS fetch used for non-local remote servers. */
  publicFetch?: typeof fetch
  now?: () => number
  /** Waits between device flow polls. */
  sleep?: (ms: number) => Promise<void>
  /** Optional: opens an http(s) authorization URL in the host's default browser. */
  openBrowser?: (url: string) => Promise<boolean>
  /** Optional: brings Kettu back to the foreground after a browser OAuth callback settles. */
  focusWindow?: () => void
}

interface ActiveLogin {
  serverId: string
  superseded?: true
  /** Until connect returns an ID, cancellation belongs to the pending request. */
  cancelStart?: () => void
  login?: BrowserLogin | DeviceLogin
}

function cancelledStart(superseded = false): HostError {
  const code = superseded ? 'conflict' : 'unavailable'
  return new HostError(code, t('marketConnect.landing.headingCancelled'))
}

/** 仅允许通过系统默认浏览器打开 http/https 协议的授权链接。 */
function isHttpUrl(url: string): boolean {
  const parsed = URL.parse(url)
  return parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
}

/** A server that signs in with OAuth. */
type OAuthServer = MarketServer & { spec: Extract<McpSpec, { type: 'http' }> & { oauth: McpOAuth } }

function oauthServer(server: MarketServer | undefined): OAuthServer | null {
  return server && server.spec.type === 'http' && server.spec.oauth ? (server as OAuthServer) : null
}

export class MarketConnectionsService {
  private readonly signs = new Map<string, SignIn>()
  /** The last time main confirmed each server's sign-in, by its `savedAt`. */
  private readonly confirmed = new Map<string, number>()
  /** Sign-ins cleared here that main may not have dropped yet, by when. */
  private readonly cleared = new Map<string, number>()
  private readonly logins = new Map<string, ActiveLogin>()
  private readonly renewing = new Map<string, Promise<void>>()
  /** When a renewal that failed on the way may be tried again, by server id. */
  private readonly retryAt = new Map<string, number>()
  private readonly fetch: typeof fetch
  private readonly publicFetch: typeof fetch
  private readonly now: () => number
  private lastSaved = 0

  constructor(private readonly deps: ConnectionsDeps) {
    this.fetch = deps.fetch ?? hostFetch
    this.publicFetch =
      deps.publicFetch ?? (deps.fetch && deps.fetch !== hostFetch ? deps.fetch : defaultPublicFetch)
    this.now = deps.now ?? Date.now
  }

  private fetcherFor(allowLocalFetch: boolean): typeof fetch {
    return timedFetch(allowLocalFetch ? this.fetch : this.publicFetch)
  }

  /**
   * `host:market-keys`' sign-ins, the whole of what main keeps. A copy older than this host's, or
   * one this host cleared since, does not replace it; one main no longer has goes, unless it is a
   * change main has not confirmed yet.
   */
  load(kept: Record<string, string> | undefined): void {
    if (kept === undefined) return
    const ids = new Set([...Object.keys(kept), ...this.signs.keys(), ...this.cleared.keys()])
    for (const id of ids) {
      const text = Object.hasOwn(kept, id) ? kept[id] : undefined
      const theirs = text === undefined ? null : parseSignIn(text)
      if (text !== undefined && !theirs)
        this.deps.log('warn', `The sign-in kept for ${id} is unreadable`)
      const mine = this.signs.get(id)
      if (theirs) {
        this.confirmed.set(id, theirs.savedAt)
        this.lastSaved = Math.max(this.lastSaved, theirs.savedAt)
        const clearedAt = this.cleared.get(id)
        if (clearedAt !== undefined && clearedAt >= theirs.savedAt) continue
        this.cleared.delete(id)
        if (!mine || theirs.savedAt > mine.savedAt) this.signs.set(id, theirs)
        continue
      }
      this.cleared.delete(id)
      if (mine && mine.savedAt <= (this.confirmed.get(id) ?? -1)) {
        this.signs.delete(id)
        this.confirmed.delete(id)
      }
    }
  }

  /** Where each OAuth server of the settings stands. */
  view(): MarketConnections {
    const out: MarketConnections = {}
    for (const server of this.deps.servers()) {
      if (oauthServer(server)) out[server.id] = this.connection(server)
    }
    return out
  }

  /** How the server reaches agents now. */
  access(server: MarketServer): Access {
    const found = oauthServer(server)
    if (!found) return null
    const sign = this.current(found)
    if (!sign || sign.reconnect) return null
    return sign.kind === 'open' ? 'open' : 'proxy'
  }

  /** How a URL the user is adding signs in, asked with the headers they typed. */
  async detect(url: string, headers: Record<string, string>): Promise<McpOAuth | null> {
    try {
      const parsed = URL.parse(url)
      const allowLocalFetch =
        parsed !== null && (parsed.protocol === 'http:' || !isPublicHost(parsed.hostname))
      return await detectSignIn(url, headers, this.fetcherFor(allowLocalFetch), { allowLocalFetch })
    } catch (error) {
      throw new HostError('unavailable', signInError(error).message)
    }
  }

  /** Starts signing in to a server of the settings; a sign-in already on its way for it ends. */
  async connect(serverId: string, options?: { openOnHost?: boolean }): Promise<ConnectStart> {
    const server = oauthServer(this.deps.servers().find((item) => item.id === serverId))
    if (!server) throw new HostError('not_found', t('marketConnect.noServer'))
    for (const [loginId, held] of this.logins) {
      if (held.serverId !== serverId) continue
      held.superseded = true
      this.cancel(loginId)
    }
    const loginId = randomUUID()
    const { url } = server.spec
    const cancelled = Promise.withResolvers<never>()
    const held: ActiveLogin = { serverId, cancelStart: () => cancelled.reject(cancelledStart()) }
    this.logins.set(loginId, held)
    try {
      const start = await Promise.race([
        this.startLogin(server, loginId, options?.openOnHost === true),
        cancelled.promise,
      ])
      if (!this.logins.has(loginId)) throw cancelledStart()
      delete held.cancelStart
      // A browser callback can settle while the host is still opening the page.
      // Publish even that result after the reply carrying its ID.
      setImmediate(() => {
        if (!this.logins.has(loginId)) return
        if (held.login) {
          this.follow(loginId, held, held.login)
        } else {
          this.logins.delete(loginId)
          const sign: SignIn = { v: 1, url, savedAt: this.stamp(), kind: 'open', account: null }
          this.save(serverId, sign, loginId)
        }
      })
      return start
    } catch (error) {
      if (!this.logins.delete(loginId)) throw cancelledStart(held.superseded)
      const message = signInError(error).message
      this.deps.changed(serverId, this.connection(server))
      throw new HostError('unavailable', message)
    }
  }

  private async startLogin(
    server: OAuthServer,
    loginId: string,
    openOnHost: boolean,
  ): Promise<ConnectStart> {
    const allowLocalFetch = allowsLocalMcpFetch(server)
    const fetcher = this.fetcherFor(allowLocalFetch)
    const { url } = server.spec
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
    const options = { url, fetch: fetcher, now: this.now, allowLocalFetch }
    let login: BrowserLogin | DeviceLogin
    if (server.spec.oauth.flow === 'device') {
      login = await deviceLogin({
        ...options,
        ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
    try {
      if (server.spec.oauth.flow === 'device') {
        const login = await deviceLogin({
          url,
          fetch: fetcher,
          now: this.now,
          allowLocalFetch,
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
        })
        this.follow(loginId, { serverId, kind: 'device', login })
        const { userCode, verificationUri, expiresAt } = login
        return { loginId, kind: 'device', userCode, verificationUri, expiresAt }
      }
      const asked = await probe(url, this.deps.headers(server), fetcher, { allowLocalFetch })
      if (asked.kind === 'open') {
        const sign: SignIn = { v: 1, url, savedAt: this.stamp(), kind: 'open', account: null }
        // After the answer, so the window knows the login this closes.
        setImmediate(() => this.save(serverId, sign, loginId))
        return { loginId, kind: 'open' }
      }
      const login = await browserLogin({
        url,
        probe: asked,
        fetch: fetcher,
        now: this.now,
        allowLocalFetch,
        serverTitle: server.title,
        onCallbackSettled: () => this.deps.focusWindow?.(),
=======
    try {
      if (server.spec.oauth.flow === 'device') {
        const login = await deviceLogin({
          url,
          fetch: fetcher,
          now: this.now,
          allowLocalFetch,
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
        })
        this.follow(loginId, { serverId, kind: 'device', login })
        const { userCode, verificationUri, expiresAt } = login
        return { loginId, kind: 'device', userCode, verificationUri, expiresAt }
      }
      const probeUrl =
        server.id === EXA_MCP_ID && server.source === 'registry' && url === EXA_KEYLESS_MCP_URL
          ? EXA_OAUTH_MCP_URL
          : url
      const asked = await probe(probeUrl, this.deps.headers(server), fetcher, { allowLocalFetch })
      if (asked.kind === 'open') {
        const sign: SignIn = { v: 1, url, savedAt: this.stamp(), kind: 'open', account: null }
        // After the answer, so the window knows the login this closes.
        setImmediate(() => this.save(serverId, sign, loginId))
        return { loginId, kind: 'open' }
      }
      const login = await browserLogin({
        url,
        probe: asked,
        fetch: fetcher,
        now: this.now,
        allowLocalFetch,
        serverTitle: server.title,
        onCallbackSettled: () => this.deps.focusWindow?.(),
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
      })
    } else {
      let headers: Record<string, string>
      try {
        headers = this.deps.headers(server)
      } catch (error) {
        if (error instanceof SignInInputError) throw error
        throw new SignInError('marketConnect.settings')
      }
      const asked = await probe(url, headers, fetcher, { allowLocalFetch })
      if (!this.logins.has(loginId)) throw cancelledStart()
      if (asked.kind === 'open') return { loginId, kind: 'open' }
      login = await browserLogin({
        ...options,
        probe: asked,
        serverTitle: server.title,
        onCallbackSettled: () => {
          if (this.logins.has(loginId)) this.deps.focusWindow?.()
        },
      })
    }
    // Observe early rejection even if cancellation means follow will never run.
    void login.done.catch(() => {})
    const held = this.logins.get(loginId)
    if (!held) {
      login.cancel()
      throw cancelledStart()
    }
    held.login = login
    if ('userCode' in login) {
      const { userCode, verificationUri, expiresAt } = login
      return { loginId, kind: 'device', userCode, verificationUri, expiresAt }
    }
    return {
      loginId,
      kind: 'browser',
      url: login.url,
      expiresAt: login.expiresAt,
      ...(openOnHost ? { openedOnHost: await this.tryOpenBrowser(login.url) } : {}),
    }
  }

  /**
   * 仅按当前活跃的浏览器 OAuth `loginId` 在宿主机本地浏览器重新打开授权页；
   * 绝不接受客户端传入任意 URL，对未知、已结束或非浏览器登录返回 `not_found`。
   */
  async openConnect(loginId: string): Promise<{ opened: boolean }> {
    const held = this.logins.get(loginId)
    if (!held?.login || held.cancelStart || !('url' in held.login)) {
      throw new HostError('not_found', t('marketConnect.noLogin'))
    }
    const opened = await this.tryOpenBrowser(held.login.url)
    return { opened }
  }

  /** 校验 http/https 后尝试通过宿主机回调打开浏览器，失败时记日志并返回 false 而不中断登录。 */
  private async tryOpenBrowser(url: string): Promise<boolean> {
    if (!this.deps.openBrowser || !isHttpUrl(url)) return false
    try {
      return (await this.deps.openBrowser(url)) === true
    } catch (error) {
      this.deps.log(
        'warn',
        `Could not open sign-in URL in host browser: ${logText(signInError(error))}`,
      )
      return false
    }
  }

  cancel(loginId: string): void {
    const held = this.logins.get(loginId)
    if (!held) return
    this.logins.delete(loginId)
    held.login?.cancel()
    if (held.cancelStart) return held.cancelStart()
    // The device poll may still be asleep when the next login finishes.
    this.reportLoginError(held, loginId)
  }

  /** Forgets a server's sign-in, here and with main; its agents lose it with their next attach. */
  disconnect(serverId: string): void {
    for (const [loginId, held] of this.logins) {
      if (held.serverId === serverId) this.cancel(loginId)
    }
    this.signs.delete(serverId)
    this.cleared.set(serverId, this.stamp())
    this.deps.keep(serverId, null)
    const server = this.deps.servers().find((item) => item.id === serverId)
    this.deps.changed(serverId, server ? this.connection(server) : { state: 'disconnected' })
  }

  /**
   * A token for a request to `server`, as the one who sends it knows the server: the kept one,
   * renewed first when it expires within five minutes, or kept until it expires while renewing
   * fails on the way. Null when the server is not connected at that address, needs signing in
   * again or has only an expired token.
   */
  async token(server: MarketServer): Promise<string | null> {
    const found = oauthServer(server)
    const sign = found && this.current(found)
    if (!found || !sign?.tokens || sign.reconnect) return null
    const { access, expiresAt, refresh } = sign.tokens
    if (!refresh || expiresAt === undefined || expiresAt - this.now() >= RENEW_EARLY_MS) {
      return access
    }
    const renewed = await this.renewed(found, access)
    if (renewed !== null) return renewed
    return this.signs.get(server.id) === sign && expiresAt > this.now() ? access : null
  }

  /**
   * The server refused `used`: renews it once, or hands out the token another request renewed
   * meanwhile. Null when it cannot be renewed, which leaves the server to be connected again.
   */
  async refused(server: MarketServer, used: string): Promise<string | null> {
    const found = oauthServer(server)
    if (!found) return null
    return this.newer(found, used) ?? this.renewed(found, used)
  }

  /** The token of the sign-in for the server's address, once it is another than `used`. */
  private newer(server: OAuthServer, used: string): string | null {
    const sign = this.current(server)
    if (!sign?.tokens || sign.reconnect) return null
    return sign.tokens.access === used ? null : sign.tokens.access
  }

  private async renewed(server: OAuthServer, used: string): Promise<string | null> {
    let running = this.renewing.get(server.id)
    if (!running) {
      running = this.renewNow(server, used).finally(() => this.renewing.delete(server.id))
      this.renewing.set(server.id, running)
    }
    await running
    // The user may have signed in at another address meanwhile, which is not where this one goes.
    return this.newer(server, used)
  }

  /**
   * Renews the token when it can be renewed now. Only a refusal leaves the server to be connected
   * again; a renewal that failed on the way, such as on a network or service error, keeps the
   * sign-in and is tried again after a while.
   */
  private async renewNow(server: OAuthServer, used: string): Promise<void> {
    const serverId = server.id
    const sign = this.current(server)
    if (!sign?.tokens || sign.tokens.access !== used) return
    if ((this.retryAt.get(serverId) ?? 0) > this.now()) return
    const allowLocalFetch = allowsLocalMcpFetch(server)
    try {
      const next = await renew(sign, this.fetcherFor(allowLocalFetch), () => this.stamp(), {
        allowLocalFetch,
      })
      if (this.signs.get(serverId) === sign) this.save(serverId, next)
    } catch (error) {
      if (this.signs.get(serverId) !== sign) return
      const logged = logText(signInError(error))
      if (error instanceof RenewalRefused) {
        this.deps.log('warn', `The token for ${serverId} could not be renewed: ${logged}`)
        this.save(serverId, { ...sign, savedAt: this.stamp(), reconnect: logged })
      } else {
        this.retryAt.set(serverId, this.now() + RENEW_RETRY_MS)
        this.deps.log('warn', `Renewing the token for ${serverId} failed; trying again: ${logged}`)
      }
    }
  }

  private follow(loginId: string, held: ActiveLogin, login: BrowserLogin | DeviceLogin): void {
    login.done.then(
      (sign) => {
        if (!this.logins.delete(loginId)) return
        this.save(held.serverId, { ...sign, savedAt: this.stamp() }, loginId)
      },
      (error: unknown) => {
        if (this.logins.delete(loginId)) this.reportLoginError(held, loginId, error)
      },
    )
  }

  private reportLoginError(held: ActiveLogin, loginId: string, error?: unknown): void {
    const { serverId, superseded } = held
    const cancelled = error === undefined || isCancelled(error)
    const failure = cancelled ? null : signInError(error)
    const message = failure?.message ?? t('marketConnect.landing.headingCancelled')
    if (failure) this.deps.log('warn', `Signing in to ${serverId} failed: ${logText(failure)}`)
    // Older clients treat "connected" as success even with an error. Report this attempt's
    // result without borrowing or clearing a previously saved connection.
    const connection: MarketConnection = { state: 'error', message }
    if (superseded) connection.superseded = true
    this.deps.changed(serverId, connection, loginId, message)
    // The attempt ended. Publish the saved account separately, including to older clients.
    const server = this.deps.servers().find((item) => item.id === serverId)
    this.deps.changed(serverId, server ? this.connection(server) : { state: 'disconnected' })
  }

  /** Keeps a sign-in here and with main, and tells the clients. */
  private save(serverId: string, sign: SignIn, loginId?: string): void {
    this.signs.set(serverId, sign)
    this.retryAt.delete(serverId)
    this.cleared.delete(serverId)
    this.deps.keep(serverId, JSON.stringify(sign))
    const server = this.deps.servers().find((item) => item.id === serverId)
    if (server) this.deps.changed(serverId, this.connection(server), loginId)
  }

  /** The sign-in for the server's present address. */
  private current(server: OAuthServer): SignIn | null {
    const sign = this.signs.get(server.id)
    return sign && sign.url === server.spec.url ? sign : null
  }

  private connection(server: MarketServer): MarketConnection {
    const found = oauthServer(server)
    const sign = found ? this.current(found) : null
    if (sign?.reconnect) return { state: 'needs-reconnect', reason: renewalMessage(sign.reconnect) }
    if (sign) return { state: 'connected', account: sign.account }
    return { state: 'disconnected' }
  }

  /** A time for a change, later than every change before it. */
  private stamp(): number {
    this.lastSaved = Math.max(this.now(), this.lastSaved + 1)
    return this.lastSaved
  }
}
