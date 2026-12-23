// What the tests of company sign-ins share: a company server in memory that renews sign-ins by the
// real one's rules, the browser part of a sign-in, a keychain, and a computer that has signed in.

import { createHash, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import type { SavedInstanceRecord } from '@shared/instances'
import { decode } from '@shared/team-crypto/cbor'
import type { Logger } from '../log'
import type { IdentityCipher } from '../remote-identity'
import { newSessionSeed } from './session-proof'
import { SessionStore } from './session-store'
import { instanceStorageKey, writeInstanceAccountMeta, writeInstanceRegistry } from './storage'
import type { InstanceFetch } from './tls'

const PROOF_DOMAIN = Buffer.from('yuyu-instance/v1/session-proof\0', 'utf8')
const PROOF_SKEW_SECONDS = 120
const ACCESS_SECONDS = 900
/** How long the server takes a used refresh token again, for an app that missed the answer. */
const RETRY_WINDOW_MS = 30_000

export const quietLog: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

export interface SeenRequest {
  /** When it came, in Unix ms. */
  at: number
  method: string
  path: string
  headers: Record<string, string>
  body: string
  /** The form fields of `body`. */
  form: Record<string, string>
}

interface ServerSession {
  accountId: string
  key: Uint8Array | null
  /** Why it is over, in the server's words. */
  over: string | null
  endsAt: number
  name: string | null
  access: Map<string, number>
  refresh: Map<string, { usedAt: number | null; replacedBy: string | null }>
}

const token = (prefix: string): string => prefix + randomBytes(32).toString('base64url')

export function reply(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, { status, headers: { 'x-request-id': 'req-1', ...headers } })
}

export class FakeCompanyServer {
  accountId = 'account-1'
  /** Off for a server that does not renew, which also refuses parameters it does not know. */
  renews = true
  minimumClientVersion = '0.2.0'
  maxAgeSeconds = 7 * 24 * 60 * 60
  offline = false
  idpDown = false
  /** Answers in the server's place, or leaves it to the server with null. */
  answer: ((request: SeenRequest) => Response | null) | null = null
  /** What an answer goes through on its way back, after the server did what was asked. */
  wayBack: ((request: SeenRequest) => Promise<void> | void) | null = null
  readonly seen: SeenRequest[] = []
  readonly sessions: ServerSession[] = []
  private readonly codes = new Map<string, { challenge: string; keyHash: string | null }>()
  private readonly nonces = new Set<string>()
  /** The server as an app keeps it. */
  readonly saved: SavedInstanceRecord

  constructor(
    readonly origin = 'https://work.corp.example',
    public instanceId = '0190f3a4-5b6c-7d8e-9fa0-b1c2d3e4f506',
  ) {
    this.saved = {
      id: this.instanceId,
      storageKey: instanceStorageKey(this.origin, this.instanceId),
      origin: this.origin,
      name: 'Work',
      mode: 'self-hosted',
      egress: 'internal',
      recovery: 'company-optional',
      minimumClientVersion: this.minimumClientVersion,
      identityProviders: [
        { type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' },
      ],
      endpoints: {
        account: this.origin,
        token: '/api/oauth/token',
        revoke: '/api/oauth/revoke',
        me: '/api/v1/me',
      },
      modules: ['account'],
      certificate: null,
      policy: null,
      lastPolicyVersion: 0,
      managedLocked: false,
      addedAt: 1,
      lastVerifiedAt: 1,
    }
  }

  /** Requests to a path, in the order they came. */
  to(path: string): SeenRequest[] {
    return this.seen.filter((request) => request.path === path)
  }

  renewals(): SeenRequest[] {
    return this.to('/api/oauth/token').filter(
      (request) => request.form.grant_type === 'refresh_token',
    )
  }

  /**
   * What the browser does with the address the app opened: signs in, and gets where it goes next.
   * That says which server answered, which is this one unless `iss` names others, and why it let
   * nobody in, for an `error`.
   */
  signIn(
    startUrl: string,
    { iss = [this.origin], error }: { iss?: readonly string[]; error?: string } = {},
  ): string {
    const params = new URL(startUrl).searchParams
    const known = ['client_id', 'client_version', 'redirect_uri', 'code_challenge_method']
    known.push('code_challenge', 'state', ...(this.renews ? ['bind_pk_sha256'] : []))
    for (const name of params.keys()) if (!known.includes(name)) throw new Error(`Unknown ${name}`)
    const code = token('code-')
    this.codes.set(code, {
      challenge: params.get('code_challenge')!,
      keyHash: params.get('bind_pk_sha256'),
    })
    const back = new URL(params.get('redirect_uri')!)
    const answer = new URLSearchParams(error ? { error } : { code })
    for (const server of iss) answer.append('iss', server)
    answer.append('state', params.get('state')!)
    back.search = answer.toString()
    return back.toString()
  }

  /** A sign-in as it is after the browser part, for the app that has `seed`. */
  issue(seed: Uint8Array): { refreshToken: string; endsAt: number } {
    const session = this.newSession(ed25519.getPublicKey(seed))
    const refreshToken = token('ycr_')
    session.refresh.set(refreshToken, { usedAt: null, replacedBy: null })
    return { refreshToken, endsAt: session.endsAt }
  }

  /** Makes every access token out there one the server does not know. */
  dropAccess(): void {
    for (const session of this.sessions) session.access.clear()
  }

  readonly fetch: InstanceFetch = async (url, init) => {
    const signal = init?.signal
    signal?.throwIfAborted()
    if (this.offline) throw new Error('connect ECONNREFUSED')
    const body = init?.body == null ? '' : (init.body as string | URLSearchParams).toString()
    const request: SeenRequest = {
      at: Date.now(),
      method: init?.method ?? 'GET',
      path: new URL(url).pathname,
      headers: Object.fromEntries(new Headers(init?.headers)),
      body,
      form: Object.fromEntries(new URLSearchParams(body)),
    }
    this.seen.push(request)
    const response = this.answer?.(request) ?? this.route(request)
    await Promise.race([
      this.wayBack?.(request),
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true }),
      ),
    ])
    return response
  }

  private route(request: SeenRequest): Response {
    switch (`${request.method} ${request.path}`) {
      case 'GET /api/v1/instance':
        return reply(200, {
          schemaVersion: 1,
          instanceId: this.instanceId,
          mode: this.saved.mode,
          name: 'Work',
          identityProviders: this.saved.identityProviders,
          endpoints: this.saved.endpoints,
          minimumClientVersion: this.minimumClientVersion,
          modules: ['account'],
          egress: 'internal',
          recovery: this.saved.recovery,
          ...(this.renews
            ? {
                session: {
                  renewal: 'idp',
                  accessTtlSeconds: ACCESS_SECONDS,
                  idleTtlSeconds: 86_400,
                  maxAgeSeconds: this.maxAgeSeconds,
                },
              }
            : {}),
        })
      case 'POST /api/oauth/token':
        return request.form.grant_type === 'refresh_token'
          ? this.renew(request)
          : this.exchange(request)
      case 'POST /api/oauth/revoke': {
        const given = request.form.token ?? ''
        const session = this.sessions.find((s) => s.access.has(given) || s.refresh.has(given))
        if (session) session.over ??= 'signed_out'
        return reply(200, {})
      }
    }
    const session = this.bearerSession(request)
    if (!session) return reply(401, { error: 'invalid_token' })
    switch (`${request.method} ${request.path}`) {
      case 'GET /api/v1/me':
        return reply(200, {
          instanceId: this.instanceId,
          account: { id: session.accountId, instanceAdmin: false, name: 'Lin', email: '' },
        })
      case 'PATCH /api/v1/me/clients/current':
        session.name = (JSON.parse(request.body) as { name: string }).name
        return reply(200, {})
      case 'POST /api/v1/team-invites/preview':
        return reply(200, {
          teamId: '11111111-1111-4111-8111-111111111111',
          teamName: 'Payments',
          expiresAt: '2030-01-01T00:00:00Z',
        })
    }
    return reply(404, { error: 'not_found' })
  }

  private bearerSession(request: SeenRequest): ServerSession | undefined {
    const bearer = request.headers.authorization?.replace(/^Bearer /, '') ?? ''
    return this.sessions.find((s) => s.over === null && (s.access.get(bearer) ?? 0) > Date.now())
  }

  private newSession(key: Uint8Array | null): ServerSession {
    const session: ServerSession = {
      accountId: this.accountId,
      key,
      over: null,
      endsAt: Date.now() + this.maxAgeSeconds * 1000,
      name: null,
      access: new Map(),
      refresh: new Map(),
    }
    this.sessions.push(session)
    return session
  }

  private grant(session: ServerSession, renewable: boolean): Response {
    const left = Math.floor((session.endsAt - Date.now()) / 1000)
    const seconds = Math.min(ACCESS_SECONDS, left)
    const access = token('yca_')
    session.access.set(access, Date.now() + seconds * 1000)
    const refresh = token('ycr_')
    if (renewable) session.refresh.set(refresh, { usedAt: null, replacedBy: null })
    return reply(200, {
      access_token: access,
      token_type: 'Bearer',
      expires_in: seconds,
      ...(renewable ? { refresh_token: refresh, session_expires_in: left } : {}),
    })
  }

  private exchange(request: SeenRequest): Response {
    const code = this.codes.get(request.form.code ?? '')
    const challenge = createHash('sha256').update(request.form.code_verifier ?? '')
    if (!code || code.challenge !== challenge.digest('base64url')) {
      return reply(400, { error: 'invalid_grant', reason: 'expired' })
    }
    const key = code.keyHash ? Buffer.from(request.form.bind_pk ?? '', 'base64') : null
    if (key) {
      const isBound = createHash('sha256').update(key).digest('base64url') === code.keyHash
      const refused = isBound ? this.refuseProof(request, key) : this.proofError('signature')
      if (refused) return refused
    }
    this.codes.delete(request.form.code!)
    return this.grant(this.newSession(key), key !== null && !this.idpDown)
  }

  private renew(request: SeenRequest): Response {
    const given = request.form.refresh_token ?? ''
    const session = this.sessions.find((s) => s.refresh.has(given))
    if (!session?.key) return reply(400, { error: 'invalid_grant', reason: 'expired' })
    const held = session.refresh.get(given)!
    const unused = held.replacedBy && session.refresh.get(held.replacedBy)!.usedAt === null
    if (session.over === null && held.usedAt !== null) {
      if (!unused || Date.now() >= held.usedAt + RETRY_WINDOW_MS) {
        session.over = 'refresh_token_reused'
      }
    }
    if (session.over === null && Date.now() >= session.endsAt) session.over = 'expired'
    if (session.over !== null) return reply(400, { error: 'invalid_grant', reason: session.over })
    const refused = this.refuseProof(request, session.key)
    if (refused) return refused
    if (this.idpDown) return reply(503, { error: 'idp_unavailable' }, { 'retry-after': '30' })
    if (held.replacedBy) session.refresh.get(held.replacedBy)!.usedAt = Date.now()
    const response = this.grant(session, true)
    held.usedAt ??= Date.now()
    held.replacedBy = [...session.refresh.keys()].at(-1)!
    return response
  }

  private proofError(reason: string): Response {
    return reply(400, {
      error: 'invalid_session_proof',
      reason,
      ...(reason === 'clock_skew' ? { serverTime: Math.floor(Date.now() / 1000) } : {}),
    })
  }

  private refuseProof(request: SeenRequest, key: Uint8Array): Response | null {
    const [payload, signature] = (request.headers['yuyu-session-proof'] ?? '.')
      .split('.')
      .map((part) => Buffer.from(part, 'base64')) as [Buffer, Buffer]
    if (
      signature.length !== 64 ||
      !ed25519.verify(signature, Buffer.concat([PROOF_DOMAIN, payload]), key)
    ) {
      return this.proofError('signature')
    }
    const proof = decode(payload, true) as Map<number, unknown>
    const said = [proof.get(0), proof.get(3)].map((value) =>
      Buffer.from(value as Uint8Array).toString('hex'),
    )
    if (
      said[0] !== this.instanceId.replaceAll('-', '') ||
      proof.get(1) !== request.method ||
      proof.get(2) !== request.path ||
      said[1] !== createHash('sha256').update(request.body).digest('hex')
    ) {
      return this.proofError('signature')
    }
    if (Math.abs(Number(proof.get(4)) - Date.now() / 1000) > PROOF_SKEW_SECONDS) {
      return this.proofError('clock_skew')
    }
    const nonce = Buffer.from(proof.get(5) as Uint8Array).toString('hex')
    if (this.nonces.has(nonce)) return this.proofError('replayed')
    this.nonces.add(nonce)
    return null
  }
}

/** A keychain that hides what it is given. It can be missing, as on Linux, or refuse to open. */
export function fakeKeychain(): { cipher: IdentityCipher; missing: boolean; locked: boolean } {
  const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  const keychain = {
    missing: false,
    locked: false,
    cipher: {
      available: async () => !keychain.missing,
      plainText: () => keychain.missing,
      encrypt: async (text: string) => flip(Buffer.from(text, 'utf8')),
      decrypt: async (bytes: Buffer) => {
        if (keychain.locked) throw new Error('The keychain is locked')
        return { result: flip(bytes).toString('utf8'), shouldReEncrypt: false }
      },
    },
  }
  return keychain
}

/** What a run of the app that signed in left on the computer. */
export async function leaveSignedIn(
  server: FakeCompanyServer,
  userDataPath: string,
  cipher: IdentityCipher,
): Promise<{ seed: Uint8Array; refreshToken: string }> {
  const { saved, accountId } = server
  const seed = newSessionSeed()
  const { refreshToken, endsAt } = server.issue(seed)
  await writeInstanceRegistry(userDataPath, {
    version: 1,
    activeInstanceId: saved.id,
    instances: [saved],
  })
  await writeInstanceAccountMeta(userDataPath, saved.storageKey, {
    version: 1,
    instanceId: saved.id,
    origin: saved.origin,
    accountId,
    instanceAdmin: false,
    name: 'Lin',
    email: null,
    signedInAt: 1,
  })
  const store = new SessionStore({ userDataPath, cipher, log: quietLog })
  await store.save(saved, { accountId, seed, refreshToken, endsAt })
  return { seed, refreshToken }
}

/** Every file under `dir`, as it is and as the keychain opens it. */
export async function everythingIn(dir: string, cipher: IdentityCipher): Promise<string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
  const texts = await Promise.all(
    files.map(async (file) => {
      const text = readFileSync(file, 'utf8')
      const sealed = /"sealed":"([^"]+)"/.exec(text)?.[1]
      const opened = sealed ? (await cipher.decrypt(Buffer.from(sealed, 'base64'))).result : ''
      return `${file}\n${text}\n${opened}`
    }),
  )
  return texts.join('\n')
}
