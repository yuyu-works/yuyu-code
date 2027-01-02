import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js'
import { decode, encode, fields } from '@shared/team-crypto/cbor'
import { apply, checkEnvelopes, initial, objectKey, type State } from '@shared/team-crypto/chain'
import { parseCommit } from '@shared/team-crypto/commit'
import {
  fingerprint,
  parseScanCode,
  scanAnswer,
  verifyEnrollment,
} from '@shared/team-crypto/identity'
import { objectDigest } from '@shared/team-crypto/object'
import { deviceID, digest, generateDevice, message, scopeValues } from '@shared/team-crypto/suite'
import {
  buildProjectMemberGrantOrRoleCommit,
  buildPureRotationCommit,
  buildTeamAddMemberAndDeviceCommit,
  buildTeamAddOwnDeviceCommit,
  buildTeamGenesisCommit,
  bytesToUuid,
  fromBase64,
  generateUuidV4,
  restoreStep,
  restoreWaitsFor,
  rolledBackItems,
  toBase64,
  uuidToBytes,
  type SigningDevice,
  type TeamRolledBackItem,
} from '@shared/teams'
import * as jsonFile from '../json-file'
import type { IdentityCipher } from '../remote-identity'
import { publicationVersion } from './form-drafts'
import {
  parseCreateProjectInput,
  parsePublishResourceInput,
  parseTeamFormRequest,
} from './ipc-validate'
import { TaskStore, type StoredSubmission } from '../team-tasks/storage'
import {
  TeamManager,
  type TeamAccount,
  type TeamManagerOptions,
  type TeamTransportContext,
} from './manager'
import {
  readTeamSecrets,
  readTeamState,
  teamDirPath,
  writeTeamSecrets,
  writeTeamState,
  type StoredTeamDeviceKey,
} from './storage'
import { noteDigests } from './withdrawals'

// Every step here signs, checks and encrypts for real, which a busy machine takes its time for.
vi.setConfig({ testTimeout: 30_000 })

const STORAGE_KEY = 'a'.repeat(32)

function fakeCipher(available = true, plainText = false): IdentityCipher {
  return {
    available: async () => available,
    plainText: () => plainText,
    async encrypt(value: string) {
      if (!available || plainText) throw new Error('System keyring unavailable')
      return Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8')
    },
    async decrypt(value: Buffer) {
      if (!available || plainText) throw new Error('System keyring unavailable')
      const text = value.toString('utf8')
      return {
        result: Buffer.from(text.slice(4), 'base64').toString('utf8'),
        shouldReEncrypt: false,
      }
    },
  }
}

function rejectUnknownFields(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed)
  return Object.keys(body).every((k) => set.has(k))
}

type FakeTeam = NonNullable<ReturnType<FakeTeamServer['teams']['get']>>

/**
 * In-memory fake team server enforcing exact server routes, response shapes,
 * and `DisallowUnknownFields` request-body schemas.
 */
class FakeTeamServer {
  readonly instanceId = generateUuidV4()
  readonly origin = 'https://yuyu.shanque.example'
  private receiptSeed = randomBytes(32)
  /** As its discovery document names them. */
  receiptKeys: { receiptPk: string; receiptVerifyKeys: string[] } = {
    receiptPk: toBase64(ed25519.getPublicKey(this.receiptSeed)),
    receiptVerifyKeys: [],
  }
  readonly users = new Map<string, { id: string; name: string }>()
  readonly disabledAccounts = new Set<string>()
  now: () => number = Date.now
  envelopePageSize = 500
  inviteChainPageSize = 500
  failWithdrawalFetch = false
  /** Older servers also required the new version to follow the last stored body. */
  legacyObjectVersions = false
  /** Require a verified original or explicit review when a list has a missing publication. */
  listGaps = false
  /** Its administrator is restoring it from a backup, so it takes records back and nothing else. */
  restoring = false
  /** How far computers have shown each record to go, and who has compared one to its end. */
  private shown: Array<{
    record: string
    accountId: string
    seq: number
    hash: string
    compared: boolean
  }> = []
  rollbackResourceVersion: { resourceId: string; version: number } | null = null
  tamperSasChallengeNonce: string | null = null
  confirmOpenInviteCalls = 0
  /** The alarms that computers had recorded, as they sent them. */
  readonly alarms: Array<Record<string, unknown>> = []
  /** Those that run the company's server, who can read the record of every project. */
  readonly administrators = new Set<string>()
  /** Company recovery as its discovery document names it, when it offers that. */
  companyRecovery: Partial<Pick<TeamTransportContext, 'recovery' | 'companyRecoveryKey'>> = {}
  readonly teams = new Map<
    string,
    {
      id: string
      name: string
      ownerId: string
      recoveryMode: 'members-only' | 'company'
      restoreReplayMode: boolean
      state: State
      commits: Array<{
        seq: number
        hash: string
        body: string
        signature: string
        receipt: string
      }>
      members: Map<
        string,
        { accountId: string; role: 'owner' | 'admin' | 'member'; status: string; joinedAt?: string }
      >
      envelopes: Array<{
        scopeProjectId: string
        epoch: number
        deviceId: string
        senderDeviceId: string
        envelope: string
      }>
      requests: Map<
        string,
        {
          requestId: string
          accountId: string
          deviceId: string
          kind: number
          body: string
          signature: string
          nonceCommit: string
          revealedNonce?: string
          inviteId?: string
          expiresAt: string
          status: 'pending' | 'approved'
          challenges: Array<{
            approverAccountId: string
            approverDeviceId: string
            signPk: string
            kemPk: string
            nonce: string
            expiresAt: string
          }>
        }
      >
      invites: Map<
        string,
        {
          id: string
          token: string
          inviterId: string
          accountId: string | null
          projectId: string | null
          claimedBy: string | null
          confirmed: boolean
          revoked: boolean
          expiresAt: string
        }
      >
      transferAccepts: Map<string, Record<string, unknown>>
      rekeyTasks: Array<{
        id: string
        projectId?: string
        reason: string
        targetAccountId?: string
        targetDeviceId?: string
        projectAnchors?: Array<{ projectId: string; seq: number; hash: string }>
        createdAt: string
        doneSeq?: number
      }>
      projects: Map<
        string,
        {
          id: string
          code: string
          state: State
          commits: Array<{
            seq: number
            hash: string
            body: string
            signature: string
            receipt: string
          }>
          members: Map<string, { accountId: string; role: 'lead' | 'member' }>
          lastEmptyRecoveryBackfillCount: number
        }
      >
      resourceKinds: Map<string, 1 | 2>
      wraps: Map<string, Array<{ record: string; signature: string }>>
      objects: Map<
        string,
        Array<{
          version: number
          header: string
          ciphertext: string
          signature: string
          createdAt: string
        }>
      >
    }
  >()

  /** Goes on with a new receipt key, as planned: the one from before still counts for old records. */
  changeReceiptKey(): void {
    const { receiptPk, receiptVerifyKeys } = this.receiptKeys
    this.receiptSeed = randomBytes(32)
    this.receiptKeys = {
      receiptPk: toBase64(ed25519.getPublicKey(this.receiptSeed)),
      receiptVerifyKeys: [receiptPk, ...receiptVerifyKeys],
    }
  }

  /** Returns what puts the server back to how it is now. */
  backUp(): () => void {
    const kept = structuredClone([...this.teams])
    return () => {
      this.teams.clear()
      for (const [id, team] of structuredClone(kept)) this.teams.set(id, team)
    }
  }

  /** Goes back to a backup as the instructions say, with every team waiting for its records. */
  restore(goBack: () => void): void {
    goBack()
    this.restoring = true
    for (const team of this.teams.values()) team.restoreReplayMode = true
  }

  /** Ends the restore of a team, unless its records are not whole. Then it says which ones. */
  exitRestore(teamId: string): string[] {
    const team = this.teams.get(teamId)!
    const open: string[] = []
    for (const chain of [team, ...team.projects.values()]) {
      const shown = this.shown.filter((s) => s.record === `${teamId}/${chain.id}`)
      const last = chain.commits.length - 1
      const name = chain === team ? 'team' : (chain as { code: string }).code
      const came = new Set(shown.filter((s) => s.compared).map((s) => s.accountId))
      const members = chain === team ? [] : [...(chain as { members: FakeTeam['members'] }).members]
      const leads = members.filter(([, m]) => (m.role as string) === 'lead').map(([id]) => id)
      const ownerIn = chain === team || members.some(([id]) => id === team.ownerId)
      const missing = Math.max(last, ...shown.map((s) => s.seq)) - last
      if (shown.some((s) => s.seq <= last && chain.commits[s.seq]!.hash !== s.hash)) {
        open.push(`${name}: conflict`)
      } else if (missing > 0) {
        open.push(`${name}: ${missing} missing`)
      } else if (
        !(ownerIn && came.has(team.ownerId)) &&
        (chain === team ||
          (members.length > 0 && !(leads.length && leads.every((l) => came.has(l)))))
      ) {
        open.push(`${name}: not compared`)
      }
    }
    if (open.length === 0) team.restoreReplayMode = false
    return open
  }

  /** The team as its record had it after one of its commits. */
  private teamAt(team: FakeTeam, seq: number): State {
    const from = { instance: uuidToBytes(this.instanceId), team: uuidToBytes(team.id) }
    return team.commits
      .slice(0, seq + 1)
      .reduce(
        (state, { body, signature }) =>
          apply(state, { body: fromBase64(body), signature: fromBase64(signature) }),
        initial(from, 2),
      )
  }

  /**
   * Adds the commits that a record lacks, all of them or none. How far the record went is noted
   * even when they are refused, and also which commit contradicts it.
   */
  private replay(
    accountId: string,
    team: FakeTeam,
    projectId: string | undefined,
    list: Array<{ body: string; signature: string; receipt: string }>,
  ): Response {
    if (!team.restoreReplayMode) return this.json(409, { error: 'not_in_restore_mode' })
    if (list.length === 0 || list.length > 500) return this.json(400, { error: 'invalid_request' })
    const project = projectId ? team.projects.get(projectId)! : undefined
    const chain = project ?? team
    const commits = [...chain.commits]
    let { state } = chain
    let refused = false
    const rows = list.map((item) => {
      const body = fromBase64(item.body)
      const { seq, ops, teamHead } = parseCommit(body)
      return { ...item, seq, ops, teamHead, hash: toBase64(digest('commit-hash', body)) }
    })
    if (
      rows.some(
        (r) => r.receipt !== this.signReceipt(team.id, projectId, r.seq, fromBase64(r.hash)),
      )
    ) {
      return this.json(400, { error: 'invalid_commit' })
    }
    const added: typeof rows = []
    const shown = [rows.at(-1)!]
    for (const row of rows) {
      const { seq, hash, body, signature, receipt, teamHead } = row
      if (commits[seq]?.hash === hash) continue
      if (commits[seq] || seq !== commits.length) {
        if (commits[seq]) shown.push(row)
        refused = true
        break
      }
      const commit = { body: fromBase64(body), signature: fromBase64(signature) }
      state = apply(state, commit, project && this.teamAt(team, teamHead![0]))
      commits.push({ seq, hash, body, signature, receipt })
      added.push(row)
    }
    const compared = !refused && list.length < 500
    for (const { seq, hash } of shown) {
      const record = `${team.id}/${chain.id}`
      const whole = compared && seq === commits.length - 1
      this.shown.push({ record, accountId, seq, hash, compared: whole })
    }
    if (refused) return this.json(409, { error: 'chain_conflict' })
    chain.commits = commits
    chain.state = state
    for (const op of added.flatMap((row) => row.ops)) {
      const id = 'target' in op && op.target ? bytesToUuid(op.target) : ''
      if (op.code === 2) {
        team.members.set(id, { accountId: id, role: 'member', status: 'active' })
      } else if (op.code === 3) {
        team.members.delete(id)
        for (const { members } of team.projects.values()) members.delete(id)
      } else if (op.code === 5) {
        team.members.get(team.ownerId)!.role = 'member'
        team.members.get(id)!.role = 'owner'
        team.ownerId = id
      } else if (op.code === 22) {
        project!.members.set(id, { accountId: id, role: op.role === 1 ? 'lead' : 'member' })
      } else if (op.code === 23) {
        project!.members.delete(id)
      }
    }
    const { seq, hash } = commits.at(-1)!
    return this.json(200, { head: { seq, hash }, applied: added.length })
  }

  signReceipt(
    teamId: string,
    projectId: string | undefined,
    seq: number,
    hash: Uint8Array,
  ): string {
    const scope = {
      instance: uuidToBytes(this.instanceId),
      team: uuidToBytes(teamId),
      ...(projectId ? { project: uuidToBytes(projectId) } : {}),
    }
    const sig = ed25519.sign(
      message('receipt', encode(fields(...scopeValues(scope), seq, hash))),
      this.receiptSeed,
    )
    return toBase64(sig)
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }

  /** Files keys that a device wrapped again, each with the version of the record it opens. */
  private storeWraps(team: FakeTeam, scope: string, body: Record<string, unknown>): Response {
    if (!rejectUnknownFields(body, ['wraps'])) return this.json(400, { error: 'invalid_request' })
    const incoming = (body.wraps as Array<{ record: string; signature: string }>) ?? []
    for (const wrap of incoming) {
      const record = decode(fromBase64(wrap.record)) as Map<number, unknown>
      const id = bytesToUuid(record.get(5) as Uint8Array)
      const key = `${scope}:${Number(record.get(4))}:${id}:${Number(record.get(6))}`
      team.wraps.set(key, [...(team.wraps.get(key) ?? []), wrap])
    }
    return this.json(200, { stored: incoming.length })
  }

  /** A stored record, its latest version unless one is named, with the keys wrapped for it. */
  private readRecord(team: FakeTeam, key: string, version?: string): Response {
    const versions = team.objects.get(key) ?? []
    const found = version
      ? versions.find((v) => v.version === Number(version))
      : versions[versions.length - 1]
    if (!found) return this.json(404, { error: 'not_found' })
    const wraps = team.wraps.get(`${key}:${found.version}`)
    return this.json(200, { id: key.split(':').pop(), ...found, ...(wraps ? { wraps } : {}) })
  }

  /** Restoring a backup can leave gaps in the bodies even after replaying the entire chain. */
  private publishRecord(
    team: FakeTeam,
    type: 1 | 2 | 4 | 5,
    id: string,
    body: Record<string, unknown>,
    projectId?: string,
    create = false,
  ): Response {
    const allowed = ['header', 'ciphertext', 'signature', 'commit']
    if (create) allowed.push('id')
    if (this.listGaps && (type === 4 || type === 5)) allowed.push('restoredGap')
    if (!rejectUnknownFields(body, allowed)) return this.json(400, { error: 'invalid_request' })
    const chain = projectId ? team.projects.get(projectId)! : team
    const key = `${projectId ? 'proj:' + projectId : 'team'}:${type}:${id}`
    const list = team.objects.get(key) ?? []
    const rawHeader = fromBase64(String(body.header))
    const header = decode(rawHeader) as Map<number, unknown>
    const version = Number(header.get(6))
    const previous = list.at(-1)?.version ?? 0
    const publication = objectKey(type, uuidToBytes(id))
    const store = () => {
      list.push({
        version,
        header: String(body.header),
        ciphertext: String(body.ciphertext),
        signature: String(body.signature),
        createdAt: new Date().toISOString(),
      })
      team.objects.set(key, list)
    }
    if (this.listGaps && (type === 4 || type === 5)) {
      const published = chain.state.publications.get(publication)
      if (published && previous < published.version) {
        const publishedVersion = published.version
        if (version === publishedVersion) {
          const signer = team.state.devices.get(bytesToHex(published.signer))
          const ciphertext = fromBase64(String(body.ciphertext))
          const input = message('object-sig', rawHeader, sha256(ciphertext))
          if (
            'commit' in body ||
            'restoredGap' in body ||
            !signer ||
            bytesToHex(objectDigest(rawHeader, ciphertext)) !== bytesToHex(published.digest) ||
            !ed25519.verify(fromBase64(String(body.signature)), input, signer.sign)
          ) {
            return this.json(400, { error: 'invalid_object' })
          }
          store()
          return this.json(200, { id, version })
        }
        const gap = body.restoredGap as { publishedVersion: number } | undefined
        if (gap?.publishedVersion !== publishedVersion || version !== publishedVersion + 1) {
          return this.json(409, {
            error: 'version_conflict',
            publishedVersion,
            storedVersion: previous,
          })
        }
        if (!body.commit || !rejectUnknownFields(gap, ['publishedVersion'])) {
          return this.json(400, { error: 'invalid_request' })
        }
      } else if ('restoredGap' in body) {
        return this.json(409, { error: 'version_conflict' })
      }
    }
    if (version <= previous || (this.legacyObjectVersions && version !== previous + 1)) {
      return this.json(409, { error: 'version_conflict' })
    }
    const c = body.commit as { body: string; signature: string }
    const rawBody = fromBase64(c.body)
    const next = apply(
      chain.state,
      { body: rawBody, signature: fromBase64(c.signature) },
      projectId ? team.state : undefined,
    )
    if (next.publications.get(publication)?.version !== version) {
      return this.json(400, { error: 'invalid_commit' })
    }
    const hash = digest('commit-hash', rawBody)
    const seq = next.head![0]
    const receipt = this.signReceipt(team.id, projectId, seq, hash)
    chain.state = next
    chain.commits.push({ seq, hash: toBase64(hash), body: c.body, signature: c.signature, receipt })
    store()
    return this.json(create ? 201 : 200, { id, version, seq, receipt })
  }

  private applyAttachedProjectGrant(
    team: FakeTeam,
    targetAccountId: string,
    projectCommit: { body: string; signature: string },
    projectEnvelopes: Array<{ deviceId: string; envelope: string }>,
  ) {
    const rawBody = fromBase64(projectCommit.body)
    const parsed = parseCommit(rawBody)
    const projectId = bytesToUuid(parsed.project!)
    const proj = team.projects.get(projectId)
    if (!proj) throw new Error('project_not_found')
    const next = apply(
      proj.state,
      { body: rawBody, signature: fromBase64(projectCommit.signature) },
      team.state,
    )
    const hash = digest('commit-hash', rawBody)
    const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
    proj.state = next
    proj.commits.push({
      seq: next.head![0],
      hash: toBase64(hash),
      body: projectCommit.body,
      signature: projectCommit.signature,
      receipt,
    })
    proj.members.set(targetAccountId, { accountId: targetAccountId, role: 'member' })
    const senderDev = bytesToUuid(parsed.signer)
    for (const e of projectEnvelopes) {
      team.envelopes.push({
        scopeProjectId: proj.id,
        epoch: next.epoch,
        deviceId: e.deviceId,
        senderDeviceId: senderDev,
        envelope: e.envelope,
      })
    }
    return { projectSeq: next.head![0], projectEpoch: next.epoch, projectReceipt: receipt }
  }

  fetcherFor(accountId: string): (url: string, init?: RequestInit) => Promise<Response> {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      const parsed = new URL(url)
      const path = parsed.pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}

      // List teams (cloud teamView)
      if (method === 'GET' && path === '/api/v1/teams') {
        const list = [...this.teams.values()]
          .filter((t) => t.members.get(accountId)?.status === 'active')
          .map((t) => ({
            id: t.id,
            name: t.name,
            recovery: t.recoveryMode,
            policyVersion: 1,
            role: t.members.get(accountId)?.role ?? 'member',
            generation: 1,
            restoreReplayMode: t.restoreReplayMode || this.restoring,
          }))
        return this.json(200, { teams: list })
      }
      const waiting = this.teams.get(path.split('/')[4] ?? '')?.restoreReplayMode
      const writes = method !== 'GET' && !path.startsWith('/api/v1/team-invites/')
      if (
        writes &&
        (this.restoring || waiting) &&
        !/\/(?:chain\/replay|security-alarms)$/.test(path)
      ) {
        return this.json(409, { error: 'restore_replay_mode' })
      }

      // Create team (cloud teamInput: id, name, recovery, teamCommit, teamEnvelopes)
      if (method === 'POST' && path === '/api/v1/teams') {
        if (!rejectUnknownFields(body, ['id', 'name', 'recovery', 'teamCommit', 'teamEnvelopes'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        if (!body.id || !body.name) return this.json(400, { error: 'invalid_request' })
        const teamId = String(body.id)
        if (this.teams.has(teamId)) return this.json(409, { error: 'team_conflict' })
        const name = String(body.name)
        const commitObj = body.teamCommit as { body: string; signature: string }
        const rawBody = fromBase64(commitObj.body)
        const rawSig = fromBase64(commitObj.signature)
        const base = initial(
          { instance: uuidToBytes(this.instanceId), team: uuidToBytes(teamId) },
          2,
        )
        const next = apply(base, { body: rawBody, signature: rawSig })
        const hash = digest('commit-hash', rawBody)
        const receipt = this.signReceipt(teamId, undefined, 0, hash)
        const rec = {
          id: teamId,
          name,
          ownerId: accountId,
          recoveryMode: (next.recovery === 2 ? 'company' : 'members-only') as
            'members-only' | 'company',
          restoreReplayMode: false,
          state: next,
          commits: [
            {
              seq: 0,
              hash: toBase64(hash),
              body: commitObj.body,
              signature: commitObj.signature,
              receipt,
            },
          ],
          members: new Map([[accountId, { accountId, role: 'owner' as const, status: 'active' }]]),
          envelopes: [] as Array<{
            scopeProjectId: string
            epoch: number
            deviceId: string
            senderDeviceId: string
            envelope: string
          }>,
          requests: new Map(),
          invites: new Map(),
          transferAccepts: new Map(),
          rekeyTasks: [],
          projects: new Map(),
          resourceKinds: new Map<string, 1 | 2>(),
          wraps: new Map(),
          objects: new Map(),
        }
        const envs = (body.teamEnvelopes as Array<{ deviceId: string; envelope: string }>) ?? []
        const parsedC = parseCommit(rawBody)
        const senderDev = bytesToUuid(parsedC.signer)
        for (const e of envs) {
          rec.envelopes.push({
            scopeProjectId: '',
            epoch: next.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        this.teams.set(teamId, rec)
        return this.json(201, {
          id: teamId,
          name,
          recovery: rec.recoveryMode,
          policyVersion: 1,
          role: 'owner',
          generation: 1,
          teamSeq: 0,
          teamEpoch: 1,
          receipt,
        })
      }

      // Invite preview / chain / claim, in the server's shapes
      if (method === 'POST' && path === '/api/v1/team-invites/preview') {
        if (!rejectUnknownFields(body, ['token'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const token = String(body.token)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token && !inv.revoked && !inv.confirmed) {
              return this.json(200, {
                instanceId: this.instanceId,
                teamId: t.id,
                name: t.name,
                recovery: t.recoveryMode,
                policyVersion: 1,
                inviterId: inv.inviterId,
                projectCode: inv.projectId ? (t.projects.get(inv.projectId)?.code ?? '') : '',
                requiresConfirmation: inv.accountId === null,
              })
            }
          }
        }
        return this.json(404, { error: 'not_found' })
      }
      if (method === 'POST' && path === '/api/v1/team-invites/chain') {
        if (!rejectUnknownFields(body, ['token', 'fromSeq'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const token = String(body.token)
        const fromSeq = Number(body.fromSeq ?? 0)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token && !inv.revoked) {
              const head = t.commits[t.commits.length - 1]!
              const matching = t.commits.filter((c) => c.seq >= fromSeq)
              const page = matching.slice(0, this.inviteChainPageSize)
              return this.json(200, {
                teamId: t.id,
                head: { seq: head.seq, hash: head.hash },
                commits: page,
                hasMore: matching.length > this.inviteChainPageSize,
              })
            }
          }
        }
        return this.json(404, { error: 'not_found' })
      }
      if (method === 'POST' && path === '/api/v1/team-invites/claim') {
        if (!rejectUnknownFields(body, ['token'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const token = String(body.token)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token && !inv.revoked && !inv.claimedBy) {
              inv.claimedBy = accountId
              const targeted = inv.accountId !== null
              if (targeted) {
                inv.confirmed = true
                t.members.set(accountId, { accountId, role: 'member', status: 'active' })
                if (inv.projectId) {
                  t.projects.get(inv.projectId)?.members.set(accountId, {
                    accountId,
                    role: 'member',
                  })
                }
                return this.json(200, { teamId: t.id, inviteId: inv.id, status: 'active' })
              }
              return this.json(200, { teamId: t.id, inviteId: inv.id, status: 'pending' })
            }
          }
        }
        return this.json(404, { error: 'not_found' })
      }

      // Team-scoped routes
      const mTeam = /^\/api\/v1\/teams\/([^/]+)(\/.*)?$/.exec(path)
      if (!mTeam) return this.json(404, { error: 'not_found' })
      const team = this.teams.get(mTeam[1]!)
      if (!team) return this.json(404, { error: 'not_found' })
      const sub = mTeam[2] ?? ''
      const me = team.members.get(accountId)
      const manager = me?.status === 'active' && me.role !== 'member'
      if (me?.status !== 'active') {
        const asking = [...team.invites.values()].some(
          (inv) => !inv.accountId && inv.claimedBy === accountId && !inv.confirmed && !inv.revoked,
        )
        if (!asking || !/^\/(chain\/from|devices\/requests)(\/|$)/.test(sub)) {
          if (team.restoreReplayMode && sub.startsWith('/chain/from/')) {
            return this.json(409, { error: 'restore_replay_mode' })
          }
          return this.json(404, { error: 'not_found' })
        }
      }

      if (method === 'GET' && sub === '/members') {
        return this.json(200, {
          members: [...team.members.values()]
            .filter((m) => m.status === 'active' || manager)
            .map((m) => ({
              accountId: m.accountId,
              displayName: this.users.get(m.accountId)?.name ?? m.accountId.slice(0, 8),
              role: m.role,
              status: m.status,
              ...(this.disabledAccounts.has(m.accountId) ? { accountStatus: 'disabled' } : {}),
              generation: 1,
              joinedAt: '2026-12-01T08:00:00Z',
            })),
        })
      }

      if (method === 'POST' && sub === '/leave') {
        if (init?.body !== '{}') return this.json(400, { error: 'invalid_request' })
        if (me?.role === 'owner') return this.json(409, { error: 'team_owner' })
        team.members.delete(accountId)
        for (const project of team.projects.values()) project.members.delete(accountId)
        return this.json(200, { accountId, role: 'member', status: 'removed' })
      }

      const mMemberPatch = /^\/members\/([^/]+)$/.exec(sub)
      if (method === 'PATCH' && mMemberPatch) {
        if (
          !rejectUnknownFields(body, ['force', 'role', 'status', 'teamCommit', 'teamEnvelopes'])
        ) {
          return this.json(400, { error: 'invalid_request' })
        }
        const targetId = mMemberPatch[1]!
        const m = team.members.get(targetId)
        if (!m) return this.json(404, { error: 'not_found' })
        if (body.teamCommit) {
          const tc = body.teamCommit as { body: string; signature: string }
          const rawBody = fromBase64(tc.body)
          const next = apply(team.state, { body: rawBody, signature: fromBase64(tc.signature) })
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
          team.state = next
          team.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: tc.body,
            signature: tc.signature,
            receipt,
          })
          const parsedC = parseCommit(rawBody)
          const senderDev = bytesToUuid(parsedC.signer)
          for (const e of (body.teamEnvelopes as Array<{ deviceId: string; envelope: string }>) ??
            []) {
            team.envelopes.push({
              scopeProjectId: '',
              epoch: next.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
        }
        if (typeof body.role === 'string') m.role = body.role as 'admin' | 'member'
        if (typeof body.status === 'string') {
          m.status = body.status
          if (body.status === 'removed' || body.status === 'suspended') {
            for (const proj of team.projects.values()) {
              if (proj.members.has(targetId)) {
                proj.members.delete(targetId)
                team.rekeyTasks.push({
                  id: generateUuidV4(),
                  projectId: proj.id,
                  reason: `member_${body.status}`,
                  targetAccountId: targetId,
                  createdAt: new Date().toISOString(),
                })
              }
            }
          }
        }
        return this.json(200, {
          accountId: targetId,
          role: m.role,
          status: m.status,
          generation: 2,
        })
      }

      // Invites, in the server's shapes: accountId / id / inviterId / claimedBy
      if (method === 'POST' && sub === '/invites') {
        if (!rejectUnknownFields(body, ['accountId', 'projectId'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const id = generateUuidV4()
        const token = Buffer.from(randomBytes(32)).toString('base64url')
        const inv = {
          id,
          token,
          inviterId: accountId,
          accountId: typeof body.accountId === 'string' ? body.accountId : null,
          projectId: typeof body.projectId === 'string' ? body.projectId : null,
          claimedBy: null,
          confirmed: false,
          revoked: false,
          expiresAt: new Date(this.now() + 48 * 3600_000).toISOString(),
        }
        team.invites.set(id, inv)
        return this.json(201, {
          id,
          link: `${this.origin}/team/invite#${token}`,
          expiresAt: inv.expiresAt,
        })
      }

      if (method === 'GET' && sub === '/invites') {
        return this.json(200, {
          invites: [...team.invites.values()]
            .filter((inv) => !inv.confirmed && !inv.revoked)
            .map((inv) => ({
              id: inv.id,
              inviterId: inv.inviterId,
              ...(inv.accountId ? { accountId: inv.accountId } : {}),
              ...(inv.projectId ? { projectId: inv.projectId } : {}),
              ...(inv.claimedBy ? { claimedBy: inv.claimedBy } : {}),
              expiresAt: inv.expiresAt,
            })),
        })
      }

      const mInviteConfirm = /^\/invites\/([^/]+)\/confirm$/.exec(sub)
      if (method === 'POST' && mInviteConfirm) {
        if (
          !rejectUnknownFields(body, [
            'accountId',
            'teamCommit',
            'teamEnvelopes',
            'backfillEnvelopes',
            'projectCommit',
            'projectEnvelopes',
          ])
        ) {
          return this.json(400, { error: 'invalid_request' })
        }
        const inv = team.invites.get(mInviteConfirm[1]!)
        if (!inv || inv.accountId !== null || inv.claimedBy !== body.accountId) {
          return this.json(404, { error: 'not_found' })
        }
        this.confirmOpenInviteCalls++
        const tc = body.teamCommit as { body: string; signature: string }
        const rawBody = fromBase64(tc.body)
        const next = apply(team.state, { body: rawBody, signature: fromBase64(tc.signature) })
        const hash = digest('commit-hash', rawBody)
        const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
        team.state = next
        team.commits.push({
          seq: next.head![0],
          hash: toBase64(hash),
          body: tc.body,
          signature: tc.signature,
          receipt,
        })
        inv.confirmed = true
        const targetUid = String(body.accountId)
        team.members.set(targetUid, { accountId: targetUid, role: 'member', status: 'active' })
        for (const r of team.requests.values()) {
          if (r.accountId === targetUid) r.status = 'approved'
        }
        const parsedC = parseCommit(rawBody)
        const senderDev = bytesToUuid(parsedC.signer)
        for (const e of (body.teamEnvelopes as Array<{ deviceId: string; envelope: string }>) ??
          []) {
          team.envelopes.push({
            scopeProjectId: '',
            epoch: next.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        const out: Record<string, unknown> = {
          teamId: team.id,
          status: 'active',
          teamSeq: next.head![0],
          teamEpoch: next.epoch,
          teamReceipt: receipt,
        }
        if (body.projectCommit) {
          Object.assign(
            out,
            this.applyAttachedProjectGrant(
              team,
              targetUid,
              body.projectCommit as { body: string; signature: string },
              (body.projectEnvelopes as Array<{ deviceId: string; envelope: string }>) ?? [],
            ),
          )
        }
        return this.json(200, out)
      }

      const mChainFrom = /^\/chain\/from\/(\d+)$/.exec(sub)
      if (method === 'GET' && mChainFrom) {
        const from = Number(mChainFrom[1])
        const head = team.commits[team.commits.length - 1]!
        return this.json(200, {
          head: { seq: head.seq, hash: head.hash },
          commits: team.commits.filter((c) => c.seq >= from),
          hasMore: false,
        })
      }

      if (method === 'POST' && sub === '/chain/anchors') {
        const anchors = [...team.projects.values()]
          .map((p) => {
            const head = p.commits[p.commits.length - 1]!
            return { projectId: p.id, seq: head.seq, hash: head.hash }
          })
          .sort((a, b) => a.projectId.localeCompare(b.projectId))
        return this.json(200, { anchors })
      }

      if (method === 'POST' && sub === '/chain') {
        const commitObj = body.commit as { body: string; signature: string }
        const rawBody = fromBase64(commitObj.body)
        const rawSig = fromBase64(commitObj.signature)
        const parsedC = parseCommit(rawBody)
        const recovering =
          team.state.devices.get(bytesToHex(parsedC.signer))?.kind === 3 &&
          team.rekeyTasks.some((t) => !t.projectId && !t.doneSeq && t.reason === 'member_removed')
        const next = apply(team.state, { body: rawBody, signature: rawSig })
        const envelopes = (body.envelopes as Array<{ deviceId: string; envelope: string }>) ?? []
        const excluded = new Set<string>()
        if (recovering) {
          // The chain still includes the departed member. Check the complete set, but do
          // not store interim envelopes for that member or keep the lost device's keys.
          const supplied = new Map<string, Uint8Array>()
          for (const e of envelopes) {
            supplied.set(bytesToHex(uuidToBytes(e.deviceId)), fromBase64(e.envelope))
          }
          checkEnvelopes(next, supplied)
          for (const [id, d] of next.devices) {
            if (d.kind > 2) continue
            const account = bytesToUuid(Buffer.from(d.account, 'hex'))
            const deviceId = bytesToUuid(Buffer.from(id, 'hex'))
            if (d.revoked || !team.members.has(account)) excluded.add(deviceId)
            if (!d.revoked || team.state.devices.get(id)?.revoked || account !== team.ownerId) {
              continue
            }
            for (const project of team.projects.values()) {
              if (!project.members.has(account)) continue
              team.rekeyTasks.push({
                id: generateUuidV4(),
                projectId: project.id,
                reason: 'device_revoked',
                targetDeviceId: deviceId,
                createdAt: new Date().toISOString(),
              })
            }
          }
          team.envelopes = team.envelopes.filter((e) => !excluded.has(e.deviceId))
        }
        const hash = digest('commit-hash', rawBody)
        const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
        team.state = next
        team.commits.push({
          seq: next.head![0],
          hash: toBase64(hash),
          body: commitObj.body,
          signature: commitObj.signature,
          receipt,
        })
        const senderDev = bytesToUuid(parsedC.signer)
        for (const e of envelopes) {
          if (excluded.has(e.deviceId)) continue
          team.envelopes.push({
            scopeProjectId: '',
            epoch: next.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        for (const e of (body.backfillEnvelopes as Array<{
          epoch: number
          deviceId: string
          envelope: string
        }>) ?? []) {
          team.envelopes.push({
            scopeProjectId: '',
            epoch: e.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        const events = new Set(parsedC.events.map(bytesToUuid))
        for (const task of team.rekeyTasks) {
          if (!task.projectId && events.has(task.id)) task.doneSeq = next.head![0]
        }
        return this.json(200, {
          seq: next.head![0],
          hash: toBase64(hash),
          epoch: next.epoch,
          receipt,
          ...(recovering ? { pendingRekeys: team.rekeyTasks.filter((t) => !t.doneSeq) } : {}),
        })
      }

      if (method === 'POST' && sub === '/chain/replay') {
        return this.replay(accountId, team, undefined, body.commits as never)
      }

      // Device enrollment & SAS commitment-reveal
      if (method === 'POST' && sub === '/devices/requests') {
        const rawBody = fromBase64(String(body.body))
        const parsedReq = verifyEnrollment({
          body: rawBody,
          signature: fromBase64(String(body.signature)),
        })
        const requestId = bytesToUuid(parsedReq.request)
        const devId = bytesToUuid(deviceID(parsedReq))
        const own = [...team.state.devices.values()].filter(
          (d) => d.account === accountId.replace(/-/g, '') && d.kind <= 2 && !d.revoked,
        )
        if (own.length >= 20) return this.json(409, { error: 'quota_exceeded' })
        const expiresAt = new Date(this.now() + 48 * 3600_000).toISOString()
        team.requests.set(requestId, {
          requestId,
          accountId,
          deviceId: devId,
          kind: parsedReq.kind,
          body: String(body.body),
          signature: String(body.signature),
          nonceCommit: toBase64(parsedReq.commitment),
          inviteId: parsedReq.invite ? bytesToUuid(parsedReq.invite) : undefined,
          expiresAt,
          status: 'pending',
          challenges: [],
        })
        return this.json(201, { requestId, deviceId: devId, expiresAt })
      }

      if (method === 'GET' && sub === '/devices/requests') {
        return this.json(200, {
          requests: [...team.requests.values()]
            .filter((r) => r.status === 'pending' && Date.parse(r.expiresAt) > this.now())
            .filter((r) => manager || r.accountId === accountId)
            .map((r) => ({
              requestId: r.requestId,
              accountId: r.accountId,
              deviceId: r.deviceId,
              kind: r.kind,
              body: r.body,
              signature: r.signature,
              revealedNonce: r.revealedNonce,
              inviteId: r.inviteId,
              expiresAt: r.expiresAt,
            })),
        })
      }

      const mReq = /^\/devices\/requests\/([^/]+)(\/sas|\/reveal|\/approve)?$/.exec(sub)
      if (mReq) {
        const req = team.requests.get(mReq[1]!)
        if (!req || (req.accountId !== accountId && !manager)) {
          return this.json(404, { error: 'not_found' })
        }
        const action = mReq[2] ?? ''
        const live = (row: { expiresAt: string }) => Date.parse(row.expiresAt) > this.now()
        const open = req.status === 'pending' && live(req)
        if (method === 'GET' && action === '') {
          const revoked = (id: string) => team.state.devices.get(id.replace(/-/g, ''))?.revoked
          const challenges = req.challenges
            .filter((c) => req.status === 'approved' || !revoked(c.approverDeviceId))
            .map((c) => ({
              ...c,
              nonce: this.tamperSasChallengeNonce ?? c.nonce,
              expired: !live(c),
            }))
          return this.json(200, {
            requestId: req.requestId,
            accountId: req.accountId,
            deviceId: req.deviceId,
            kind: req.kind,
            body: req.body,
            signature: req.signature,
            status: req.status === 'pending' && !open ? 'expired' : req.status,
            expiresAt: req.expiresAt,
            revealedNonce: req.revealedNonce,
            inviteId: req.inviteId,
            challenges,
          })
        }
        if (method === 'POST' && action === '/sas') {
          if (!open || req.revealedNonce) return this.json(409, { error: 'team_conflict' })
          const approverDeviceId = String(body.approverDeviceId)
          const dev = team.state.devices.get(approverDeviceId.replace(/-/g, ''))
          if (!dev || dev.revoked) return this.json(403, { error: 'forbidden' })
          const sent = req.challenges.find((c) => c.approverDeviceId === approverDeviceId)
          if (sent) {
            return sent.nonce === String(body.nonce) && live(sent)
              ? this.json(200, { expiresAt: sent.expiresAt })
              : this.json(409, { error: 'team_conflict' })
          }
          const expiresAt = new Date(this.now() + 600_000).toISOString()
          req.challenges.push({
            approverAccountId: accountId,
            approverDeviceId,
            signPk: toBase64(dev.sign),
            kemPk: toBase64(dev.kem),
            nonce: String(body.nonce),
            expiresAt,
          })
          return this.json(200, { expiresAt })
        }
        if (method === 'POST' && action === '/reveal') {
          if (!open || req.revealedNonce || !req.challenges.some(live)) {
            return this.json(409, { error: 'team_conflict' })
          }
          req.revealedNonce = String(body.nonce)
          return this.json(200, { revealed: true })
        }
        if (method === 'POST' && action === '/approve') {
          if (
            !rejectUnknownFields(body, [
              'teamCommit',
              'teamEnvelopes',
              'backfillEnvelopes',
              'projectCommit',
              'projectEnvelopes',
            ])
          ) {
            return this.json(400, { error: 'invalid_request' })
          }
          if (!open) return this.json(409, { error: 'team_conflict' })
          // Someone who only claimed an open invite is let in by confirming the invite.
          if (team.members.get(req.accountId)?.status !== 'active') {
            return this.json(403, { error: 'commit_forbidden' })
          }
          const tc = body.teamCommit as { body: string; signature: string }
          const rawBody = fromBase64(tc.body)
          const next = apply(team.state, { body: rawBody, signature: fromBase64(tc.signature) })
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
          team.state = next
          team.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: tc.body,
            signature: tc.signature,
            receipt,
          })
          req.status = 'approved'
          const parsedC = parseCommit(rawBody)
          const senderDev = bytesToUuid(parsedC.signer)
          for (const e of (body.teamEnvelopes as Array<{ deviceId: string; envelope: string }>) ??
            []) {
            team.envelopes.push({
              scopeProjectId: '',
              epoch: next.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
          for (const e of (body.backfillEnvelopes as Array<{
            epoch: number
            deviceId: string
            envelope: string
          }>) ?? []) {
            team.envelopes.push({
              scopeProjectId: '',
              epoch: e.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
          const out: Record<string, unknown> = {
            teamSeq: next.head![0],
            teamEpoch: next.epoch,
            teamReceipt: receipt,
          }
          if (body.projectCommit) {
            Object.assign(
              out,
              this.applyAttachedProjectGrant(
                team,
                req.accountId,
                body.projectCommit as { body: string; signature: string },
                (body.projectEnvelopes as Array<{ deviceId: string; envelope: string }>) ?? [],
              ),
            )
          }
          return this.json(200, out)
        }
      }

      // Envelopes (with configurable pagination testing nextEpoch)
      const mEnv = /^\/devices\/([^/]+)\/envelopes\/from\/(\d+)$/.exec(sub)
      if (method === 'GET' && mEnv) {
        const devId = mEnv[1]!
        const fromEpoch = Number(mEnv[2])
        const envs = team.envelopes
          .filter((e) => e.scopeProjectId === '' && e.deviceId === devId && e.epoch >= fromEpoch)
          .sort((a, b) => a.epoch - b.epoch)
          .map((e) => ({ epoch: e.epoch, senderDeviceId: e.senderDeviceId, envelope: e.envelope }))
        if (envs.length > this.envelopePageSize) {
          const overflowEpoch = envs[this.envelopePageSize]!.epoch
          let cut = this.envelopePageSize
          while (cut > 0 && envs[cut - 1]!.epoch === overflowEpoch) cut--
          return this.json(200, { envelopes: envs.slice(0, cut), nextEpoch: overflowEpoch })
        }
        return this.json(200, { envelopes: envs })
      }
      if (method === 'POST' && sub === '/envelopes') {
        const senderDeviceId = String(body.senderDeviceId)
        const list =
          (body.envelopes as Array<{ epoch: number; deviceId: string; envelope: string }>) ?? []
        for (const item of list) {
          team.envelopes.push({
            scopeProjectId: '',
            epoch: item.epoch,
            deviceId: item.deviceId,
            senderDeviceId,
            envelope: item.envelope,
          })
        }
        return this.json(200, { stored: list.length })
      }

      if (method === 'POST' && sub === '/security-alarms') {
        this.alarms.push(body)
        return this.json(200, { recorded: true })
      }

      if (method === 'GET' && sub === '/model-origins') {
        const origin = 'https://ai.shanque.example'
        return this.json(200, { modelOrigins: [{ origin }], policyVersion: 3 })
      }

      // Rekey tasks
      if (method === 'GET' && sub === '/rekey') {
        return this.json(200, { tasks: team.rekeyTasks.filter((t) => !t.doneSeq) })
      }

      // Transfer accept & transfer
      if (sub === '/transfer/accept') {
        if (method === 'POST') {
          const expiresAt = new Date(this.now() + 24 * 3600_000).toISOString()
          team.transferAccepts.set(accountId, { ...body, accountId, expiresAt })
          return this.json(200, { expiresAt })
        }
        if (method === 'GET') {
          return this.json(200, { accepts: [...team.transferAccepts.values()] })
        }
        if (method === 'DELETE') {
          team.transferAccepts.delete(accountId)
          return this.json(200, { revoked: true })
        }
      }
      if (method === 'POST' && sub === '/transfer') {
        const tc = body.teamCommit as { body: string; signature: string }
        const rawBody = fromBase64(tc.body)
        const next = apply(team.state, { body: rawBody, signature: fromBase64(tc.signature) })
        const hash = digest('commit-hash', rawBody)
        const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
        team.state = next
        team.ownerId = String(body.accountId)
        team.commits.push({
          seq: next.head![0],
          hash: toBase64(hash),
          body: tc.body,
          signature: tc.signature,
          receipt,
        })
        team.transferAccepts.clear()
        const parsedC = parseCommit(rawBody)
        const senderDev = bytesToUuid(parsedC.signer)
        for (const e of (body.teamEnvelopes as Array<{ deviceId: string; envelope: string }>) ??
          []) {
          team.envelopes.push({
            scopeProjectId: '',
            epoch: next.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        for (const e of (body.backfillEnvelopes as Array<{
          epoch: number
          deviceId: string
          envelope: string
        }>) ?? []) {
          team.envelopes.push({
            scopeProjectId: '',
            epoch: e.epoch,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        return this.json(200, {
          ownerId: team.ownerId,
          teamSeq: next.head![0],
          teamEpoch: next.epoch,
          receipt,
        })
      }

      // Team resources (cloud metadata list + separate object fetch + strict POST/PUT body!)
      if (method === 'GET' && sub === '/resources') {
        const items: Array<{ id: string; kind: 1 | 2; version: number }> = []
        for (const [k, vers] of team.objects.entries()) {
          if (k.startsWith('team:3:') && vers.length > 0) {
            const id = k.slice('team:3:'.length)
            items.push({
              id,
              kind: team.resourceKinds.get(id) ?? 1,
              version: vers[vers.length - 1]!.version,
            })
          }
        }
        return this.json(200, { resources: items })
      }
      if (method === 'POST' && sub === '/resources') {
        if (!rejectUnknownFields(body, ['id', 'kind', 'header', 'ciphertext', 'signature'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const id = String(body.id)
        const kind = body.kind === 2 ? 2 : 1
        team.resourceKinds.set(id, kind)
        const key = `team:3:${id}`
        const list = team.objects.get(key) ?? []
        const version = list.length + 1
        list.push({
          version,
          header: String(body.header),
          ciphertext: String(body.ciphertext),
          signature: String(body.signature),
          createdAt: new Date().toISOString(),
        })
        team.objects.set(key, list)
        return this.json(201, { id, version })
      }
      const mTeamRes = /^\/resources\/([^/]+)(?:\/versions\/(\d+))?$/.exec(sub)
      if (mTeamRes) {
        const id = mTeamRes[1]!
        const key = `team:3:${id}`
        const list = team.objects.get(key) ?? []
        if (method === 'GET') {
          const requestedVer =
            mTeamRes[2] !== undefined
              ? Number(mTeamRes[2])
              : this.rollbackResourceVersion?.resourceId === id
                ? this.rollbackResourceVersion.version
                : undefined
          return this.readRecord(team, key, requestedVer?.toString())
        }
        if (method === 'PUT' && !mTeamRes[2]) {
          if (!rejectUnknownFields(body, ['header', 'ciphertext', 'signature'])) {
            return this.json(400, { error: 'invalid_request' })
          }
          const version = list.length + 1
          list.push({
            version,
            header: String(body.header),
            ciphertext: String(body.ciphertext),
            signature: String(body.signature),
            createdAt: new Date().toISOString(),
          })
          team.objects.set(key, list)
          return this.json(200, { id, version })
        }
      }

      // Team withdrawals (type 5)
      const mTeamW = /^\/withdrawals(?:\/versions\/(\d+))?$/.exec(sub)
      if (mTeamW) {
        if (method === 'GET') {
          if (this.failWithdrawalFetch) return this.json(404, { error: 'not_found' })
          return this.readRecord(team, `team:5:${team.id}`, mTeamW[1])
        }
        if (method === 'PUT' && !mTeamW[1]) return this.publishRecord(team, 5, team.id, body)
      }

      if (method === 'POST' && sub === '/objects/wraps') return this.storeWraps(team, 'team', body)

      // Projects, in the server's flat shape
      if (method === 'GET' && sub === '/projects') {
        return this.json(200, {
          projects: [...team.projects.values()]
            .filter((p) => p.members.has(accountId))
            .map((p) => ({
              id: p.id,
              code: p.code,
              role: p.members.get(accountId)?.role ?? 'member',
            })),
        })
      }
      if (method === 'POST' && sub === '/projects') {
        if (
          !rejectUnknownFields(body, [
            'id',
            'header',
            'ciphertext',
            'signature',
            'genesisCommit',
            'projectEnvelopes',
            'publishCommit',
          ])
        ) {
          return this.json(400, { error: 'invalid_request' })
        }
        const projectId = String(body.id)
        const c0 = body.genesisCommit as { body: string; signature: string }
        const c1 = body.publishCommit as { body: string; signature: string }
        const base = initial(
          {
            instance: uuidToBytes(this.instanceId),
            team: uuidToBytes(team.id),
            project: uuidToBytes(projectId),
          },
          2,
        )
        const raw0 = fromBase64(c0.body)
        const s0 = apply(base, { body: raw0, signature: fromBase64(c0.signature) }, team.state)
        const h0 = digest('commit-hash', raw0)
        const r0 = this.signReceipt(team.id, projectId, 0, h0)
        const raw1 = fromBase64(c1.body)
        const s1 = apply(s0, { body: raw1, signature: fromBase64(c1.signature) }, team.state)
        const h1 = digest('commit-hash', raw1)
        const r1 = this.signReceipt(team.id, projectId, 1, h1)
        team.projects.set(projectId, {
          id: projectId,
          code: `P-${team.projects.size + 1}`,
          state: s1,
          commits: [
            { seq: 0, hash: toBase64(h0), body: c0.body, signature: c0.signature, receipt: r0 },
            { seq: 1, hash: toBase64(h1), body: c1.body, signature: c1.signature, receipt: r1 },
          ],
          members: new Map([[accountId, { accountId, role: 'lead' }]]),
          lastEmptyRecoveryBackfillCount: 0,
        })
        team.objects.set(`proj:${projectId}:1:${projectId}`, [
          {
            version: 1,
            header: String(body.header),
            ciphertext: String(body.ciphertext),
            signature: String(body.signature),
            createdAt: new Date().toISOString(),
          },
        ])
        const parsed0 = parseCommit(raw0)
        const senderDev = bytesToUuid(parsed0.signer)
        for (const e of (body.projectEnvelopes as Array<{ deviceId: string; envelope: string }>) ??
          []) {
          team.envelopes.push({
            scopeProjectId: projectId,
            epoch: 1,
            deviceId: e.deviceId,
            senderDeviceId: senderDev,
            envelope: e.envelope,
          })
        }
        return this.json(201, {
          id: projectId,
          version: 1,
          projectSeq: 1,
          projectEpoch: 1,
          receipts: [r0, r1],
        })
      }

      // Project-scoped routes (type-specific object reads & flat writes)
      const mProj = /^\/projects\/([^/]+)(\/.*)?$/.exec(sub)
      if (mProj) {
        const proj = team.projects.get(mProj[1]!)
        if (!proj) return this.json(404, { error: 'not_found' })
        const pSub = mProj[2] ?? ''
        // For others it is not there. The team's owner still gets at one that has no lead any more.
        const led = [...proj.members.values()].some(
          (m) => m.role === 'lead' && team.members.get(m.accountId)?.status === 'active',
        )
        const reads = this.administrators.has(accountId) && pSub.startsWith('/chain/from/')
        if (!proj.members.has(accountId) && !reads && (led || me?.role !== 'owner')) {
          return this.json(404, { error: 'not_found' })
        }

        if (method === 'GET' && pSub === '/members') {
          return this.json(200, { members: [...proj.members.values()] })
        }
        if (method === 'POST' && pSub === '/leave') {
          if (init?.body !== '{}') return this.json(400, { error: 'invalid_request' })
          if (!proj.members.delete(accountId)) return this.json(404, { error: 'not_found' })
          return this.json(200, { accountId })
        }

        // Type 1: Project metadata
        if (method === 'PUT' && !pSub) return this.publishRecord(team, 1, proj.id, body, proj.id)
        const mProjMeta = /^(?:\/versions\/(\d+))?$/.exec(pSub)
        if (method === 'GET' && mProjMeta) {
          const list = team.objects.get(`proj:${proj.id}:1:${proj.id}`) ?? []
          const found = mProjMeta[1]
            ? list.find((v) => v.version === Number(mProjMeta[1]))
            : list[list.length - 1]
          if (!found) return this.json(404, { error: 'not_found' })
          const wraps = team.wraps.get(`proj:${proj.id}:1:${proj.id}:${found.version}`) ?? []
          return this.json(200, {
            id: proj.id,
            code: proj.code,
            role: proj.members.get(accountId)?.role ?? '',
            ...found,
            ...(wraps.length > 0 ? { wraps } : {}),
          })
        }

        if (method === 'POST' && pSub === '/objects/wraps') {
          return this.storeWraps(team, `proj:${proj.id}`, body)
        }

        // Project members PUT / DELETE
        const mPMember = /^\/members\/([^/]+)$/.exec(pSub)
        if (mPMember && (method === 'PUT' || method === 'DELETE')) {
          const allowed = [
            'projectCommit',
            'projectEnvelopes',
            ...(method === 'PUT' ? ['role'] : []),
          ]
          if (!rejectUnknownFields(body, allowed)) {
            return this.json(400, { error: 'invalid_request' })
          }
          const targetId = mPMember[1]!
          const pc = body.projectCommit as { body: string; signature: string }
          const rawBody = fromBase64(pc.body)
          const next = apply(
            proj.state,
            { body: rawBody, signature: fromBase64(pc.signature) },
            team.state,
          )
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
          proj.state = next
          proj.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: pc.body,
            signature: pc.signature,
            receipt,
          })
          const role = body.role === 'lead' ? 'lead' : 'member'
          if (method === 'PUT') proj.members.set(targetId, { accountId: targetId, role })
          else proj.members.delete(targetId)
          const senderDev = bytesToUuid(parseCommit(rawBody).signer)
          for (const e of (body.projectEnvelopes as Array<{
            deviceId: string
            envelope: string
          }>) ?? []) {
            team.envelopes.push({
              scopeProjectId: proj.id,
              epoch: next.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
          return this.json(200, {
            accountId: targetId,
            role,
            projectSeq: next.head![0],
            projectEpoch: next.epoch,
            receipt,
          })
        }

        if (method === 'POST' && pSub === '/chain/replay') {
          return this.replay(accountId, team, proj.id, body.commits as never)
        }
        const mPChain = /^\/chain\/from\/(\d+)$/.exec(pSub)
        if (method === 'GET' && mPChain) {
          const from = Number(mPChain[1])
          const head = proj.commits[proj.commits.length - 1]!
          return this.json(200, {
            head: { seq: head.seq, hash: head.hash },
            commits: proj.commits.filter((c) => c.seq >= from),
            hasMore: false,
          })
        }
        if (method === 'POST' && pSub === '/chain') {
          const commitObj = body.commit as { body: string; signature: string }
          const rawBody = fromBase64(commitObj.body)
          const next = apply(
            proj.state,
            { body: rawBody, signature: fromBase64(commitObj.signature) },
            team.state,
          )
          const parsedC = parseCommit(rawBody)
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
          const backfill =
            (body.backfillEnvelopes as Array<{
              epoch: number
              deviceId: string
              envelope: string
            }>) ?? []
          // As the server does: the last commits of an empty project's recovery bring every old epoch.
          const signerDev = proj.state.devices.get(Buffer.from(parsedC.signer).toString('hex'))
          if (signerDev?.kind === 4 && !next.recovering) {
            const heldEpochs = new Set(
              team.envelopes
                .filter(
                  (e) => e.scopeProjectId === proj.id && e.deviceId === bytesToUuid(parsedC.signer),
                )
                .map((e) => e.epoch),
            )
            const backfilledEpochs = new Set(backfill.map((b) => b.epoch))
            for (const ep of heldEpochs) {
              if (!backfilledEpochs.has(ep)) {
                return this.json(409, { error: 'team_conflict' })
              }
            }
            proj.lastEmptyRecoveryBackfillCount = backfill.length
          }
          proj.state = next
          proj.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: commitObj.body,
            signature: commitObj.signature,
            receipt,
          })
          const senderDev = bytesToUuid(parsedC.signer)
          for (const e of (body.envelopes as Array<{ deviceId: string; envelope: string }>) ?? []) {
            team.envelopes.push({
              scopeProjectId: proj.id,
              epoch: next.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
          for (const e of backfill) {
            team.envelopes.push({
              scopeProjectId: proj.id,
              epoch: e.epoch,
              deviceId: e.deviceId,
              senderDeviceId: senderDev,
              envelope: e.envelope,
            })
          }
          // Close satisfied project rekey tasks & update members map if op 22/23 occurred.
          for (const op of parsedC.ops) {
            if (op.code === 22) {
              const aid = bytesToUuid(op.target)
              proj.members.set(aid, { accountId: aid, role: op.role === 1 ? 'lead' : 'member' })
            } else if (op.code === 23) {
              proj.members.delete(bytesToUuid(op.target))
            }
          }
          const events = new Set(parsedC.events.map(bytesToUuid))
          for (const task of team.rekeyTasks) {
            if (task.projectId === proj.id && events.has(task.id)) task.doneSeq = next.head![0]
          }
          return this.json(200, {
            seq: next.head![0],
            hash: toBase64(hash),
            epoch: next.epoch,
            receipt,
          })
        }

        const mPEnv = /^\/devices\/([^/]+)\/envelopes\/from\/(\d+)$/.exec(pSub)
        if (method === 'GET' && mPEnv) {
          const envs = team.envelopes
            .filter(
              (e) =>
                e.scopeProjectId === proj.id &&
                e.deviceId === mPEnv[1] &&
                e.epoch >= Number(mPEnv[2]),
            )
            .sort((a, b) => a.epoch - b.epoch)
            .map((e) => ({
              epoch: e.epoch,
              senderDeviceId: e.senderDeviceId,
              envelope: e.envelope,
            }))
          if (envs.length > this.envelopePageSize) {
            const overflowEpoch = envs[this.envelopePageSize]!.epoch
            let cut = this.envelopePageSize
            while (cut > 0 && envs[cut - 1]!.epoch === overflowEpoch) cut--
            return this.json(200, { envelopes: envs.slice(0, cut), nextEpoch: overflowEpoch })
          }
          return this.json(200, { envelopes: envs })
        }
        if (method === 'POST' && pSub === '/envelopes') {
          const senderDeviceId = String(body.senderDeviceId)
          const list =
            (body.envelopes as Array<{ epoch: number; deviceId: string; envelope: string }>) ?? []
          for (const item of list) {
            team.envelopes.push({
              scopeProjectId: proj.id,
              epoch: item.epoch,
              deviceId: item.deviceId,
              senderDeviceId,
              envelope: item.envelope,
            })
          }
          return this.json(200, { stored: list.length })
        }

        // Type 2: Repositories
        if (method === 'POST' && pSub === '/repositories') {
          return this.publishRecord(team, 2, String(body.id), body, proj.id, true)
        }
        const mRepo = /^\/repositories\/([^/]+)(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mRepo && method === 'GET') {
          return this.readRecord(team, `proj:${proj.id}:2:${mRepo[1]}`, mRepo[2])
        }
        if (mRepo && method === 'PUT' && !mRepo[2]) {
          return this.publishRecord(team, 2, mRepo[1]!, body, proj.id)
        }

        // Types 4 and 5: Project activations and withdrawals
        const mList = /^\/(activations|withdrawals)(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mList) {
          const type = mList[1] === 'activations' ? 4 : 5
          if (method === 'GET') {
            if (type === 5 && this.failWithdrawalFetch) {
              return this.json(404, { error: 'not_found' })
            }
            return this.readRecord(team, `proj:${proj.id}:${type}:${proj.id}`, mList[2])
          }
          if (method === 'PUT' && !mList[2]) {
            return this.publishRecord(team, type, proj.id, body, proj.id)
          }
        }

        // Type 3: Project resources
        if (method === 'GET' && pSub === '/resources') {
          const items: Array<{ id: string; kind: 1 | 2; version: number }> = []
          for (const [k, vers] of team.objects.entries()) {
            if (k.startsWith(`proj:${proj.id}:3:`) && vers.length > 0) {
              const id = k.slice(`proj:${proj.id}:3:`.length)
              items.push({
                id,
                kind: team.resourceKinds.get(id) ?? 1,
                version: vers[vers.length - 1]!.version,
              })
            }
          }
          return this.json(200, { resources: items })
        }
        if (method === 'POST' && pSub === '/resources') {
          if (!rejectUnknownFields(body, ['id', 'kind', 'header', 'ciphertext', 'signature'])) {
            return this.json(400, { error: 'invalid_request' })
          }
          const id = String(body.id)
          const kind = body.kind === 2 ? 2 : 1
          team.resourceKinds.set(id, kind)
          const key = `proj:${proj.id}:3:${id}`
          const list = team.objects.get(key) ?? []
          const version = list.length + 1
          list.push({
            version,
            header: String(body.header),
            ciphertext: String(body.ciphertext),
            signature: String(body.signature),
            createdAt: new Date().toISOString(),
          })
          team.objects.set(key, list)
          return this.json(201, { id, version })
        }
        const mProjRes = /^\/resources\/([^/]+)(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mProjRes) {
          const id = mProjRes[1]!
          const key = `proj:${proj.id}:3:${id}`
          const list = team.objects.get(key) ?? []
          if (method === 'GET') {
            const requestedVer =
              mProjRes[2] !== undefined
                ? Number(mProjRes[2])
                : this.rollbackResourceVersion?.resourceId === id
                  ? this.rollbackResourceVersion.version
                  : undefined
            return this.readRecord(team, key, requestedVer?.toString())
          }
          if (method === 'PUT' && !mProjRes[2]) {
            if (!rejectUnknownFields(body, ['header', 'ciphertext', 'signature'])) {
              return this.json(400, { error: 'invalid_request' })
            }
            const version = list.length + 1
            list.push({
              version,
              header: String(body.header),
              ciphertext: String(body.ciphertext),
              signature: String(body.signature),
              createdAt: new Date().toISOString(),
            })
            team.objects.set(key, list)
            return this.json(200, { id, version })
          }
        }
      }

      return this.json(404, { error: 'not_found' })
    }
  }
}

describe('TeamManager end-to-end protocol workflows against strict cloud-compatible server', () => {
  let ownerDir: string
  let memberDir: string
  let secondDevDir: string
  let server: FakeTeamServer
  let drop: {
    path: RegExp
    how: 'network' | 'lost' | number | { status: number; body: string }
  } | null = null
  /** Sees every request before the server does, to answer or change something in between. */
  let between: ((path: string, forward: () => Promise<Response>) => Promise<Response>) | null
  let sent: string[]
  /** The bodies of those requests, and what was logged. */
  let said: string[]
  let access: TeamAccount['access']
  let clock: number
  let managers: TeamManager[]
  const ownerId = generateUuidV4()
  const memberId = generateUuidV4()

  beforeEach(() => {
    drop = null
    between = null
    sent = []
    said = []
    access = 'open'
    clock = 0
    managers = []
    ownerDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-owner-'))
    memberDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-member-'))
    secondDevDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-dev2-'))
    server = new FakeTeamServer()
    server.now = () => Date.now() + clock
    server.users.set(ownerId, { id: ownerId, name: 'Lin Xiao' })
    server.users.set(memberId, { id: memberId, name: 'Chen Mo' })
  })

  afterEach(() => {
    for (const manager of managers) manager.stop()
    rmSync(ownerDir, { recursive: true, force: true })
    rmSync(memberDir, { recursive: true, force: true })
    rmSync(secondDevDir, { recursive: true, force: true })
  })

  function makeManager(
    dir: string,
    accountId: string,
    opts?: {
      cipher?: IdentityCipher
      omitReceiptPk?: boolean
      secondServer?: Pick<TeamTransportContext, 'instanceId' | 'fetcher'>
      wiped?: TeamManagerOptions['wiped']
      leftProject?: TeamManagerOptions['leftProject']
      holdProject?: TeamManagerOptions['holdProject']
      online?: TeamManagerOptions['online']
      wait?: TeamManagerOptions['wait']
      replayBatch?: number
    },
  ): TeamManager {
    const receiptKeys = () => (opts?.omitReceiptPk ? {} : server.receiptKeys)
    const logged = (...line: unknown[]) => void said.push(JSON.stringify(line))
    const transport: TeamTransportContext = {
      instanceId: server.instanceId,
      instanceUuid: server.instanceId,
      storageKey: STORAGE_KEY,
      origin: server.origin,
      name: 'Shanque Internal',
      mode: 'self-hosted',
      egress: 'internal',
      recovery: 'members-only',
      ...receiptKeys(),
      allowedGitHosts: ['git.shanque.example'],
      accountId,
      accountName: server.users.get(accountId)?.name ?? null,
      instanceAdmin: false,
      bearer: 'test-bearer',
      ...server.companyRecovery,
      fetcher: async (url: string, init?: RequestInit) => {
        const { pathname } = new URL(url)
        sent.push(`${init?.method ?? 'GET'} ${pathname}`)
        said.push(String(init?.body ?? ''))
        const forward = () => server.fetcherFor(accountId)(url, init)
        if (!drop?.path.test(pathname)) return between ? between(pathname, forward) : forward()
        // Number: gateway or maintenance page without structured team-server JSON error.
        if (typeof drop.how === 'number') return new Response('<html></html>', { status: drop.how })
        if (typeof drop.how === 'object') {
          return new Response(drop.how.body, { status: drop.how.status })
        }
        // 'lost': server received and processed the request, but the HTTP response was lost in flight.
        if (drop.how === 'lost') await forward()
        throw new TypeError('fetch failed')
      },
    }
    const servers = [transport]
    if (opts?.secondServer) {
      const { instanceId, fetcher } = opts.secondServer
      servers.push({
        ...transport,
        instanceId,
        instanceUuid: instanceId,
        storageKey: instanceId.replaceAll('-', ''),
        origin: 'https://second.example',
        fetcher,
      })
    }
    const manager = new TeamManager({
      userDataPath: dir,
      cipher: opts?.cipher ?? fakeCipher(),
      resolveTransport: async (id) => {
        const selected = servers.find((s) => s.instanceId === id)
        return selected && access === 'open' ? { ...selected } : null
      },
      readReceiptKeys: async () =>
        drop?.path.test('/api/v1/instance') ? null : Object.assign(transport, receiptKeys()),
      listAccounts: () => servers.map((s) => ({ ...s, access })),
      rekeyJitterMs: 0,
      now: () => Date.now() + clock,
      changed: () => {},
      wiped: opts?.wiped,
      leftProject: opts?.leftProject,
      holdProject: opts?.holdProject,
      online: opts?.online,
      wait: opts?.wait,
      replayBatch: opts?.replayBatch,
      log: { info: logged, warn: logged, error: logged },
    })
    managers.push(manager)
    return manager
  }

  const teamDir = (dir: string, accountId: string, teamId: string) =>
    teamDirPath(dir, STORAGE_KEY, accountId, teamId)
  const secretsOf = (dir: string, accountId: string, teamId: string) =>
    readTeamSecrets(dir, STORAGE_KEY, accountId, teamId, fakeCipher())
  /** The files that hold a team's keys on one computer, copies moved aside included. */
  const keyFiles = (dir: string, accountId: string, teamId: string) =>
    readdirSync(teamDir(dir, accountId, teamId)).filter((name) => name.startsWith('secrets.enc'))

  /** The owner's computer as its files are now, to be brought up to date apart from it. */
  function earlierCopy() {
    cpSync(ownerDir, secondDevDir, { recursive: true })
    return makeManager(secondDevDir, ownerId)
  }

  /** Lets someone in by a directed invite, up to a computer that is approved. */
  async function addMember(owner: TeamManager, teamId: string, dir: string, accountId: string) {
    const invite = await owner.createInvite({ teamId, targetAccountId: accountId })
    if (!invite.ok) throw new Error('invite failed')
    const member = makeManager(dir, accountId)
    const joined = await member.joinAndEnrollFromInvite(invite.data.nativeLink!)
    if (!joined.ok || !joined.data.requestId) throw new Error('join failed')
    await owner.syncTeam(server.instanceId, teamId)
    const { requestId } = joined.data
    const approved = await owner.approveDeviceRequest({ teamId, requestId, method: 'invite-link' })
    if (!approved.ok) throw new Error('approval failed')
    await member.syncTeam(server.instanceId, teamId)
    return member
  }

  /** Another computer of the owner that asks to be let in. */
  async function askingComputer(teamId: string, dir = secondDevDir) {
    const asking = makeManager(dir, ownerId)
    const asked = await asking.startOwnDeviceEnrollment(teamId, server.instanceId)
    if (!asked.ok) throw new Error(`request failed: ${asked.code}`)
    return asking
  }

  /** The code that a computer shows for its request, when it shows one. */
  const codeOf = (manager: TeamManager, teamId: string) =>
    manager.snapshot().byTeamId[teamId]!.myPendingEnrollment!.qrPayload

  /** Approves a computer by the code it shows. */
  function readCode(
    approver: TeamManager,
    teamId: string,
    asking: TeamManager,
    requestId = asking.snapshot().byTeamId[teamId]!.myPendingEnrollment!.requestId,
  ) {
    const scannedQrPayload = codeOf(asking, teamId)!
    return approver.approveDeviceRequest({ teamId, requestId, method: 'own-qr', scannedQrPayload })
  }

  const signingDevice = (d: StoredTeamDeviceKey): SigningDevice => ({
    seed: fromBase64(d.seedB64),
    secret: fromBase64(d.secretB64),
    sign: fromBase64(d.signB64),
    kem: fromBase64(d.kemB64),
  })

  /** Puts a commit on a chain past the server's own checks, as a server gone bad could. */
  function force(
    chain: Pick<FakeTeam, 'state' | 'commits'>,
    built: { body: Uint8Array; signature: Uint8Array; nextState: State },
    teamId: string,
    projectId?: string,
  ) {
    const seq = built.nextState.head![0]
    const hash = digest('commit-hash', built.body)
    chain.state = built.nextState
    chain.commits.push({
      seq,
      hash: toBase64(hash),
      body: toBase64(built.body),
      signature: toBase64(built.signature),
      receipt: server.signReceipt(teamId, projectId, seq, hash),
    })
  }

  /** A team recovery code that the owner has written down and confirmed. */
  async function newCode(owner: TeamManager, kind: 3 | 4 = 3) {
    const prep = await owner.prepareRecoveryCode(kind)
    if (!prep.ok) throw new Error('prep failed')
    const { code, draftToken: recoveryDraftToken, verifyGroups } = prep.data
    const confirmedGroups = verifyGroups.map((g) => ({ index: g.index, value: g.expected }))
    return { code, recoveryDraftToken, confirmedGroups }
  }

  async function bootstrapTeam(owner: TeamManager, name = 'Shanque Mobile') {
    const { code, ...confirmed } = await newCode(owner)
    const created = await owner.createTeam({
      instanceId: server.instanceId,
      name,
      recoveryMode: 'members-only',
      ...confirmed,
    })
    if (!created.ok) throw new Error(`createTeam failed: ${created.code}`)
    return { teamId: created.data.teamId, ytrkCode: code }
  }

  describe('saving a recovery code', () => {
    it('binds queued project creation to the account that read the draft and retains its receipt', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const admin = await addMember(owner, teamId, ownerDir, memberId)
      expect((await owner.changeMemberRole(teamId, memberId, 'admin')).ok).toBe(true)
      await admin.syncTeam(server.instanceId, teamId)
      expect(admin.snapshot().byTeamId[teamId]!.summary.myRole).toBe('admin')
      const scope = {
        teamId,
        instanceId: server.instanceId,
        myAccountId: ownerId,
        form: 'project' as const,
      }
      const values = { name: 'Studio', attemptId: generateUuidV4() }
      const page = {}
      const other = {}
      await owner.formDraft({ ...scope, values }, page)
      await owner.formDraft(scope, other)
      const input = parseCreateProjectInput({ ...scope, ...values, enableProjectRecovery: false })
      const first = await owner.act(teamId, () => owner.createProject(input, page))
      if (!first.ok) throw new Error(first.code)
      await owner.formDraft({ ...scope, values, discard: true }, page)
      expect(await owner.formDraft(scope, other)).toBeNull()
      const start = sent.length
      expect(await owner.act(teamId, () => owner.createProject(input, other))).toMatchObject({
        ok: true,
        data: { previous: true, projectId: first.data.projectId },
      })
      expect(await admin.act(teamId, () => admin.createProject(input, other))).toMatchObject({
        ok: false,
        message: 'project_draft_changed',
      })
      expect(server.teams.get(teamId)!.projects.size).toBe(1)
      expect(sent.slice(start).some((s) => s.startsWith('POST '))).toBe(false)
    })

    it.each(['instance', 'attempt', 'account', 'window', 'replaced', 'removed'])(
      'rechecks the project draft in the team queue (%s)',
      async (change) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const scope = {
          teamId,
          instanceId: server.instanceId,
          myAccountId: ownerId,
          form: 'project' as const,
        }
        const values = { name: 'Studio', attemptId: generateUuidV4() }
        const page = {}
        await owner.formDraft({ ...scope, values }, page)
        const input = parseCreateProjectInput({
          ...scope,
          ...values,
          enableProjectRecovery: false,
          ...(change === 'instance' && { instanceId: 'other' }),
          ...(change === 'account' && { myAccountId: memberId }),
          ...(change === 'attempt' && { attemptId: generateUuidV4() }),
        })
        if (change === 'replaced')
          await owner.formDraft(
            { ...scope, values: { ...values, attemptId: generateUuidV4() } },
            {},
          )
        if (change === 'removed') await owner.formDraft({ ...scope, values, discard: true }, {})
        const start = sent.length
        const result = await owner.act(teamId, () =>
          owner.createProject(input, change === 'window' ? {} : page),
        )
        expect(result).toMatchObject({ ok: false, message: 'project_draft_changed' })
        expect(sent.slice(start).some((s) => s.startsWith('POST '))).toBe(false)
      },
    )

    it.each([false, true])(
      'recognizes the same creation draft in both queued windows (recovery: %s)',
      async (enableProjectRecovery) => {
        let owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const draft = { teamId, name: 'Studio', attemptId: generateUuidV4(), enableProjectRecovery }
        const input = parseCreateProjectInput({
          ...draft,
          ...(enableProjectRecovery ? await newCode(owner, 4) : {}),
        })
        drop = { path: /.*/, how: 'lost' }
        expect((await owner.createProject(input)).ok).toBe(false)
        drop = null
        const projects = server.teams.get(teamId)!.projects
        const [projectId] = projects.keys()
        const other = parseCreateProjectInput({
          ...draft,
          ...(enableProjectRecovery ? await newCode(owner, 4) : {}),
        })
        const [first, second] = await Promise.all([
          owner.act(teamId, () => owner.createProject(input)),
          owner.act(teamId, () => owner.createProject(other)),
        ])
        expect(first).toEqual({ ok: true, data: { projectId } })
        expect(projects.size).toBe(1)
        expect(second).toEqual({
          ok: true,
          data: { projectId, previous: true, ...(enableProjectRecovery && { unusedCode: true }) },
        })
        expect(sent.filter((x) => x === `POST /api/v1/teams/${teamId}/projects`)).toHaveLength(1)
        const another = { ...other, attemptId: generateUuidV4() }
        const made = await owner.act(teamId, () => owner.createProject(another))
        if (!made.ok) throw new Error(made.code)
        expect(made.data.projectId).not.toBe(projectId)
        owner.stop()
        owner = makeManager(ownerDir, ownerId)
        await owner.syncAllTeams()
        for (const [retry, id] of [
          [input, projectId],
          [another, made.data.projectId],
        ] as const) {
          expect(await owner.act(teamId, () => owner.createProject(retry))).toEqual({
            ok: true,
            data: { projectId: id, previous: true },
          })
        }
        expect(projects.size).toBe(2)
      },
    )

    it.each(['replay', 'lost', 'rejected', 'offline'] as const)(
      'checks the project creation before asking for a retry (%s)',
      async (outcome) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = {
          teamId,
          name: 'Studio',
          enableProjectRecovery: true,
          ...(await newCode(owner, 4)),
        }
        const path = `/api/v1/teams/${teamId}/projects`
        between = async (url, forward) => {
          if (url !== path) return forward()
          between = null
          if (outcome !== 'rejected') await forward()
          if (outcome === 'lost') throw new TypeError('fetch failed')
          if (outcome === 'offline') drop = { path: /\/projects\/[^/]+\/chain\//, how: 'network' }
          // A duplicate POST sees the project ID already in use.
          return Response.json({ error: 'team_conflict' }, { status: 409 })
        }
        let result = await owner.createProject(input)
        if (outcome === 'rejected') {
          expect(result.ok).toBe(false)
          expect(server.teams.get(teamId)!.projects.size).toBe(0)
          return
        }
        if (outcome === 'offline') {
          expect(result.ok).toBe(false)
          drop = null
          result = await owner.createProject(input)
        }
        const [projectId] = server.teams.get(teamId)!.projects.keys()
        expect(result).toEqual({ ok: true, data: { projectId } })
        expect(owner.snapshot().byTeamId[teamId]!.projects).toMatchObject([
          { projectId, name: 'Studio', hasProjectRecovery: true },
        ])
        expect(await owner.createProject(input)).toMatchObject({
          ok: false,
          code: 'recovery_expired',
        })
        expect(sent.filter((x) => x === 'POST ' + path)).toHaveLength(1)
      },
    )

    it.each([false, true])(
      'distinguishes an earlier project from the edited retry after a lost reply (recovery: %s)',
      async (enableProjectRecovery) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = {
          teamId,
          name: 'Studio',
          description: 'First draft',
          enableProjectRecovery,
          ...(enableProjectRecovery ? await newCode(owner, 4) : {}),
        }
        drop = { path: /.*/, how: 'lost' }
        expect((await owner.createProject(input)).ok).toBe(false)
        drop = null
        const projects = server.teams.get(teamId)!.projects
        const [projectId] = projects.keys()
        const retry = await owner.createProject({ ...input, description: 'Later edits' })
        expect(retry).toEqual({ ok: true, data: { projectId, previous: true } })
        expect(projects.size).toBe(1)
        expect(owner.snapshot().byTeamId[teamId]!.projects).toMatchObject([
          { projectId, description: 'First draft', hasProjectRecovery: enableProjectRecovery },
        ])
        expect(sent.filter((x) => x === `POST /api/v1/teams/${teamId}/projects`)).toHaveLength(1)
      },
    )

    it.each([false, true])(
      'keeps a replacement code unused when the earlier project exists (restart: %s)',
      async (restart) => {
        let owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = {
          teamId,
          name: 'Studio',
          enableProjectRecovery: true,
          ...(await newCode(owner, 4)),
        }
        drop = { path: /.*/, how: 'lost' }
        expect((await owner.createProject(input)).ok).toBe(false)
        drop = null
        const projects = server.teams.get(teamId)!.projects
        const [projectId] = projects.keys()
        if (restart) {
          owner.stop()
          owner = makeManager(ownerDir, ownerId)
          await owner.syncAllTeams()
        }
        const next = { ...input, ...(await newCode(owner, 4)) }
        expect(await owner.createProject(next)).toEqual({
          ok: true,
          data: { projectId, previous: true, unusedCode: true },
        })
        expect(await owner.createProject(input)).toMatchObject({
          ok: false,
          code: 'recovery_expired',
        })
        expect(sent.filter((x) => x === `POST /api/v1/teams/${teamId}/projects`)).toHaveLength(1)
        const made = await owner.createProject({ ...next, name: 'Another' })
        if (!made.ok) throw new Error(made.code)
        expect(made.data.projectId).not.toBe(projectId)
        expect(projects.size).toBe(2)
      },
    )

    it('sends the edited draft if the first request did not reach the server', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const existing = await owner.createProject({
        teamId,
        name: 'Studio',
        enableProjectRecovery: false,
      })
      if (!existing.ok) throw new Error(existing.code)
      const input = {
        teamId,
        name: 'Studio',
        description: 'First draft',
        enableProjectRecovery: true,
        ...(await newCode(owner, 4)),
      }
      drop = { path: /.*/, how: 'network' }
      expect((await owner.createProject(input)).ok).toBe(false)
      drop = null
      const retry = await owner.createProject({ ...input, description: 'Later edits' })
      if (!retry.ok) throw new Error(retry.code)
      const { projectId } = retry.data
      expect(retry.data).toEqual({ projectId })
      expect(projectId).not.toBe(existing.data.projectId)
      expect(owner.snapshot().byTeamId[teamId]!.projects).toContainEqual(
        expect.objectContaining({
          projectId,
          description: 'Later edits',
          hasProjectRecovery: true,
        }),
      )
      expect(await owner.createProject(input)).toMatchObject({
        ok: false,
        code: 'recovery_expired',
      })
      expect(sent.filter((x) => x === `POST /api/v1/teams/${teamId}/projects`)).toHaveLength(3)
    })

    it.each([false, true])(
      'keeps a single project after losing the reply (recovery enabled: %s)',
      async (enableProjectRecovery) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = {
          teamId,
          name: 'Studio',
          enableProjectRecovery,
          ...(enableProjectRecovery ? await newCode(owner, 4) : {}),
        }
        drop = { path: /.*/, how: 'lost' }
        const first = await owner.createProject(input)
        drop = null
        expect(first.ok).toBe(false)
        const saved = await owner.createProject(input)
        expect(server.teams.get(teamId)!.projects.size).toBe(1)
        expect(saved).toMatchObject({
          ok: true,
          data: { projectId: [...server.teams.get(teamId)!.projects.keys()][0] },
        })
      },
    )

    it.each([3, 4] as const)(
      'recognizes a saved replacement after losing the reply (%i)',
      async (kind) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const project = await owner.createProject({
          teamId,
          name: 'Studio',
          enableProjectRecovery: false,
        })
        if (!project.ok) throw new Error(project.code)
        const input = { teamId, projectId: project.data.projectId, ...(await newCode(owner, kind)) }
        const save = () =>
          kind === 3 ? owner.rotateTeamRecoveryCode(input) : owner.rotateProjectRecoveryCode(input)
        const path =
          kind === 3
            ? `/api/v1/teams/${teamId}/chain`
            : `/api/v1/teams/${teamId}/projects/${input.projectId}/chain`
        drop = { path: new RegExp(path + '$'), how: 'lost' }
        expect(await save()).toMatchObject({ ok: true })
        expect(sent.filter((x) => x === 'POST ' + path)).toHaveLength(1)
      },
    )

    it.each(['lost', 'network', 503] as const)(
      'keeps a checked code while offline and saves once after reconnecting (%s)',
      async (how) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = { teamId, ...(await newCode(owner)) }
        drop = { path: /.*/, how }
        expect(await owner.rotateTeamRecoveryCode(input)).toMatchObject({
          ok: false,
          code: 'recovery_unknown',
        })
        clock += 16 * 60_000
        drop = null
        expect(await owner.rotateTeamRecoveryCode(input)).toMatchObject({ ok: true })
        expect(server.teams.get(teamId)!.commits).toHaveLength(2)
        expect(sent.filter((x) => x === `POST /api/v1/teams/${teamId}/chain`)).toHaveLength(
          how === 'lost' ? 1 : 2,
        )
      },
    )

    it.each([true, false])(
      'checks whether this code is already in use after a competing save (saved: %s)',
      async (saved) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const input = { teamId, ...(await newCode(owner)) }
        const path = `/api/v1/teams/${teamId}/chain`
        between = async (url, forward) => {
          if (url !== path) return forward()
          if (saved) await forward()
          return Response.json({ error: 'chain_conflict' }, { status: 409 })
        }
        const result = await owner.rotateTeamRecoveryCode(input)
        expect(result).toMatchObject(saved ? { ok: true } : { ok: false, code: 'chain_conflict' })
        expect(sent.filter((x) => x === 'POST ' + path)).toHaveLength(1)
      },
    )

    it('asks for a fresh code after fifteen minutes', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const input = { teamId, ...(await newCode(owner)) }
      clock += 16 * 60_000
      await newCode(owner)
      expect(await owner.rotateTeamRecoveryCode(input)).toMatchObject({
        ok: false,
        code: 'recovery_expired',
      })
    })

    it('waits until the computer has all keys since joining', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const made = await owner.createProject({
        teamId,
        name: 'Studio',
        enableProjectRecovery: false,
      })
      if (!made.ok) throw new Error(made.code)
      const projectId = made.data.projectId
      const saved = (await secretsOf(ownerDir, ownerId, teamId))!
      await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), {
        ...saved,
        teamKeys: {},
        projectKeys: {},
      })
      const team = { teamId, ...(await newCode(owner)) }
      const project = { teamId, projectId, ...(await newCode(owner, 4)) }
      sent.length = 0
      expect(await owner.rotateTeamRecoveryCode(team)).toMatchObject({
        ok: false,
        code: 'recovery_missing_keys',
      })
      expect(await owner.rotateProjectRecoveryCode(project)).toMatchObject({
        ok: false,
        code: 'recovery_missing_keys',
      })
      expect(sent).toEqual([])
      await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)
      expect((await owner.rotateTeamRecoveryCode(team)).ok).toBe(true)
      expect((await owner.rotateProjectRecoveryCode(project)).ok).toBe(true)
    })

    it('lets a new owner change the code without keys from before joining', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode } = await bootstrapTeam(owner)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const input = { teamId, ...(await newCode(member)) }
      drop = { path: /.*/, how: 'network' }
      expect((await member.prepareTransferAccept(input)).ok).toBe(false)
      drop = null
      expect((await member.prepareTransferAccept(input)).ok).toBe(true)
      await owner.syncTeam(server.instanceId, teamId)
      expect(
        (
          await owner.executeOwnerTransfer({
            teamId,
            newOwnerAccountId: memberId,
            oldRecoveryCode: ytrkCode,
          })
        ).ok,
      ).toBe(true)
      await member.syncTeam(server.instanceId, teamId)
      expect(summaryOf(member, teamId)?.missingPreJoinKeys).toBe(true)
      expect((await member.rotateTeamRecoveryCode({ teamId, ...(await newCode(member)) })).ok).toBe(
        true,
      )
    })
  })

  describe('resuming creation', () => {
    const create = async (manager: TeamManager) => {
      const { recoveryDraftToken, confirmedGroups } = await newCode(manager)
      return {
        instanceId: server.instanceId,
        name: 'Studio',
        recoveryMode: 'members-only' as const,
        recoveryDraftToken,
        confirmedGroups,
      }
    }
    const posts = () => said.filter((s) => s.startsWith('{') && s.includes('"teamEnvelopes"'))
    const reserved = () => (JSON.parse(posts()[0]!) as { id: string }).id
    const slots = (n: number) => {
      expect(server.teams.size).toBe(n)
      expect([...server.teams.values()].filter((team) => team.ownerId === ownerId)).toHaveLength(n)
    }
    async function approved(manager: TeamManager, teamId = reserved()) {
      slots(1)
      const held = await secretsOf(ownerDir, ownerId, teamId)
      expect(held?.teamKeys['1']).toBeTruthy()
      expect(manager.snapshot().byTeamId[teamId]?.summary).toMatchObject({
        myDeviceId: held?.device?.deviceId,
        myDeviceStatus: 'approved',
        myRole: 'owner',
      })
    }

    it.each([
      'network',
      'lost',
      503,
      { status: 401, body: '{"error":"invalid_token"}' },
      { status: 403, body: '{"error":"reauth_required"}' },
      { status: 503, body: '{"error":"server_error"}' },
    ] as const)('resends the original request after %j', async (how) => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how }
      expect(await owner.createTeam(input)).toMatchObject({ ok: false })
      slots(how === 'lost' ? 1 : 0)
      drop = null
      expect(await owner.createTeam(input)).toEqual({ ok: true, data: { teamId: reserved() } })
      expect(posts()).toEqual([posts()[0], posts()[0]])
      await approved(owner)
    })

    it('recovers on restart from the verified first commit without another write', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      expect((await owner.createTeam(input)).ok).toBe(false)
      owner.stop()
      drop = null
      const after = makeManager(ownerDir, ownerId)
      await after.syncAllTeams()
      await approved(after)
      expect(posts()).toHaveLength(1)
    })

    it('recovers after a crash between receiving a receipt and installing the device', async () => {
      const cipher = fakeCipher()
      const owner = makeManager(ownerDir, ownerId, { cipher })
      const input = await create(owner)
      const encrypt = cipher.encrypt
      cipher.encrypt = async (value) => {
        if (server.teams.size) throw new Error('vault closed')
        return encrypt(value)
      }
      expect((await owner.createTeam(input)).ok).toBe(false)
      slots(1)
      owner.stop()
      const after = makeManager(ownerDir, ownerId)
      await after.syncAllTeams()
      await approved(after)
      expect(posts()).toHaveLength(1)
    })

    it('does not claim a team when the receipt cannot be verified', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(input)
      drop = null
      const first = server.teams.get(reserved())!.commits[0]!
      const receipt = first.receipt
      first.receipt = toBase64(randomBytes(64))
      expect((await owner.createTeam(input)).ok).toBe(false)
      slots(1)
      expect((await secretsOf(ownerDir, ownerId, reserved()))?.device).toBeFalsy()
      first.receipt = receipt
      expect((await owner.createTeam(input)).ok).toBe(true)
      await approved(owner)
    })

    it('keeps a completed result available to the same form after a background sync', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(input)
      drop = null
      await owner.syncAllTeams()
      expect(await owner.createTeam(input)).toEqual({ ok: true, data: { teamId: reserved() } })
      expect(posts()).toHaveLength(1)
      await approved(owner)
    })

    it('does not install its device over another genesis at the same ID', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'network' }
      await owner.createTeam(input)
      drop = null
      const id = reserved()
      const other = await buildTeamGenesisCommit({
        instanceId: server.instanceId,
        teamId: id,
        mode: 2,
        recoveryMode: 1,
        ownerAccountId: ownerId,
        ownerDevice: generateDevice(),
        ownerDeviceKind: 1,
        teamRecoverySeed: randomBytes(32),
      })
      const response = await server.fetcherFor(ownerId)(server.origin + '/api/v1/teams', {
        method: 'POST',
        body: JSON.stringify({
          id,
          name: input.name,
          recovery: input.recoveryMode,
          teamCommit: { body: toBase64(other.body), signature: toBase64(other.signature) },
          teamEnvelopes: [...other.envelopes].map(([deviceId, bytes]) => ({
            deviceId,
            envelope: toBase64(bytes),
          })),
        }),
      })
      expect(response.status).toBe(201)
      expect(await owner.createTeam(input)).toMatchObject({ ok: false, code: 'service' })
      expect(posts()).toHaveLength(2)
      slots(1)
      expect((await secretsOf(ownerDir, ownerId, id))?.device).toBeFalsy()
    })

    it.each([
      [409, 'quota_exceeded', 'team_limit'],
      [429, 'quota_exceeded', 'team_limit'],
      [403, 'forbidden', 'unauthorized'],
      [400, 'invalid_request', 'service'],
    ] as const)(
      'drops a refused proposal (%i %s) without consuming the confirmed code',
      async (status, error, code) => {
        const owner = makeManager(ownerDir, ownerId)
        const input = await create(owner)
        drop = { path: /\/teams$/, how: refusedAs(error, status) }
        expect(await owner.createTeam(input)).toMatchObject({ ok: false, code })
        slots(0)
        drop = null
        const made = await owner.createTeam(input)
        if (!made.ok) throw Error(made.code)
        expect(made.data.teamId).not.toBe(reserved())
        await approved(owner, made.data.teamId)
      },
    )

    it('keeps a pending team out of another account on the same computer', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(input)
      drop = null
      owner.stop()
      const next = makeManager(ownerDir, memberId)
      expect((await next.syncAllTeams()).teams).toEqual([])
      expect((await next.createTeam(input)).ok).toBe(false)
      expect(await secretsOf(ownerDir, memberId, reserved())).toBeNull()
      slots(1)
      const back = makeManager(ownerDir, ownerId)
      await back.syncAllTeams()
      await approved(back)
    })

    it('does not send a request until its keys can be saved', async () => {
      const cipher = fakeCipher()
      const owner = makeManager(ownerDir, ownerId, { cipher })
      const input = await create(owner)
      const encrypt = cipher.encrypt
      cipher.encrypt = async () => {
        throw new Error('vault closed')
      }
      expect((await owner.createTeam(input)).ok).toBe(false)
      expect(posts()).toHaveLength(0)
      slots(0)
      cipher.encrypt = encrypt
      expect((await owner.createTeam(input)).ok).toBe(true)
      await approved(owner)
    })

    it('returns the same result to both clicks', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      const results = await Promise.all([owner.createTeam(input), owner.createTeam(input)])
      expect(results).toEqual(Array(2).fill({ ok: true, data: { teamId: reserved() } }))
      expect(posts()).toHaveLength(1)
      await approved(owner)
    })

    it('starts over with a new name only after the old team is confirmed absent', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'network' }
      await owner.createTeam(input)
      const changed = { ...input, name: 'New name' }
      drop = { path: /\/chain\//, how: 'network' }
      expect((await owner.createTeam(changed)).ok).toBe(false)
      expect(posts()).toHaveLength(1)
      slots(0)
      drop = null
      const result = await owner.createTeam(changed)
      if (!result.ok) throw Error(result.code)
      expect(result.data.teamId).not.toBe(reserved())
      expect(server.teams.get(result.data.teamId)?.name).toBe(changed.name)
      await approved(owner, result.data.teamId)
    })

    it('resumes a signed request even after the unused code lifetime has passed', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'network' }
      await owner.createTeam(input)
      clock += 16 * 60_000
      drop = null
      expect((await owner.createTeam(input)).ok).toBe(true)
      expect(posts()).toEqual([posts()[0], posts()[0]])
      await approved(owner)
    })

    it('keeps a new recovery code available when the previous creation is found', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const first = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(first)
      owner.cancelRecoveryDraft(first.recoveryDraftToken)
      drop = null
      const { code, ...draft } = await newCode(owner)
      const next = { ...first, ...draft }
      expect(await owner.createTeam(next)).toEqual({
        ok: true,
        data: { teamId: reserved(), previous: { name: first.name, usedCurrentCode: false } },
      })
      expect(posts()).toHaveLength(1)
      await approved(owner)
      const made = await owner.createTeam(next)
      if (!made.ok) throw Error(made.code)
      slots(2)
      expect(made.data.teamId).not.toBe(reserved())
      expect((await recoverOn(owner, made.data.teamId, code)).ok).toBe(true)
    })

    it('reports the original team without submitting to a newly selected server', async () => {
      const instanceId = generateUuidV4()
      const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
      const owner = makeManager(ownerDir, ownerId, { secondServer: { instanceId, fetcher } })
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(input)
      drop = null
      expect(await owner.createTeam({ ...input, instanceId })).toEqual({
        ok: true,
        data: { teamId: reserved(), previous: { name: input.name, usedCurrentCode: true } },
      })
      expect(fetcher).not.toHaveBeenCalled()
      expect(posts()).toHaveLength(1)
      await approved(owner)
    })

    it('checks an uncertain creation before accepting a different name', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const input = await create(owner)
      drop = { path: /\/teams$/, how: 'lost' }
      await owner.createTeam(input)
      drop = null
      expect(await owner.createTeam({ ...input, name: 'New name' })).toEqual({
        ok: true,
        data: { teamId: reserved(), previous: { name: input.name, usedCurrentCode: true } },
      })
      expect(posts()).toHaveLength(1)
      await approved(owner)
    })
  })

  it('resumes the remaining team epochs after the second batch fails and the sender restarts', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const team = server.teams.get(teamId)!
    const device = (await secretsOf(ownerDir, ownerId, teamId))!.device!
    const signer = signingDevice(device)
    for (let epoch = 2; epoch <= 501; epoch++) {
      const rotation = await buildPureRotationCommit({ state: team.state, signer })
      force(team, rotation, teamId)
      team.envelopes.push({
        scopeProjectId: '',
        deviceId: device.deviceId,
        senderDeviceId: device.deviceId,
        epoch,
        envelope: toBase64(rotation.envelopes.get(device.deviceId)!),
      })
    }
    const asking = await askingComputer(teamId)
    await owner.syncTeam(server.instanceId, teamId)
    const recipient = asking.snapshot().byTeamId[teamId]!.summary.myDeviceId
    const received = () =>
      team.envelopes.filter((e) => e.deviceId === recipient).map((e) => e.epoch)
    drop = { path: new RegExp('/teams/' + teamId + '/envelopes$'), how: 'network' }
    expect((await readCode(owner, teamId, asking)).ok).toBe(true)
    expect(received()).toHaveLength(500)
    expect(received()).toContain(501)
    expect(sent).toContain('POST /api/v1/teams/' + teamId + '/envelopes')
    const saved = await secretsOf(ownerDir, ownerId, teamId)
    expect(saved!.teamBackfills?.[recipient!]?.epochs).toEqual([1])
    owner.stop()
    drop = null
    clock += 120_000
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect(received()).toHaveLength(501)
    expect(received()).toContain(1)
  }, 180_000)

  it('approves only the team epochs still held on the server after a restore', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    for (let i = 0; i < 2; i++) expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
    const asking = await askingComputer(teamId)
    await owner.syncTeam(server.instanceId, teamId)
    const team = server.teams.get(teamId)!
    const sender = (await secretsOf(ownerDir, ownerId, teamId))!.device!.deviceId
    team.envelopes = team.envelopes.filter((e) => e.deviceId !== sender || e.epoch !== 2)
    server.envelopePageSize = 1
    drop = { path: new RegExp('/devices/' + sender + '/envelopes/from/3$'), how: 'network' }
    expect(await readCode(owner, teamId, asking)).toMatchObject({ ok: false, code: 'network' })
    drop = null
    const complete = team.envelopes
    team.envelopes = complete.filter((e) => e.deviceId !== sender || e.epoch !== 3)
    expect(await readCode(owner, teamId, asking)).toMatchObject({ ok: false, code: 'unauthorized' })
    team.envelopes = complete
    expect((await readCode(owner, teamId, asking)).ok).toBe(true)
    const recipient = asking.snapshot().byTeamId[teamId]!.summary.myDeviceId
    expect(team.envelopes.filter((e) => e.deviceId === recipient).map((e) => e.epoch)).toEqual([
      3, 1,
    ])
    expect((await secretsOf(ownerDir, ownerId, teamId))!.teamKeys['2']).toBeTruthy()
  })

  it('creates a team with mandatory 4-group YTRK check, runs directed 4-part invite + enroll-mac approval, and rejects YCRS online', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)

    const preparedYtrk = await owner.prepareRecoveryCode(3)
    expect(preparedYtrk.ok).toBe(true)
    if (!preparedYtrk.ok) return

    const badConfirm = await owner.createTeam({
      instanceId: server.instanceId,
      name: 'Shanque Mobile',
      recoveryMode: 'members-only',
      recoveryDraftToken: preparedYtrk.data.draftToken,
      confirmedGroups: preparedYtrk.data.verifyGroups.map((g) => ({
        index: g.index,
        value: '0000',
      })),
    })
    expect(badConfirm.ok).toBe(false)

    const created = await owner.createTeam({
      instanceId: server.instanceId,
      name: 'Shanque Mobile',
      recoveryMode: 'members-only',
      recoveryDraftToken: preparedYtrk.data.draftToken,
      confirmedGroups: preparedYtrk.data.verifyGroups.map((g) => ({
        index: g.index,
        value: g.expected,
      })),
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const teamId = created.data.teamId

    // Directed invite keeps verification secret `v` strictly off https:// web link.
    const inv = await owner.createInvite({
      teamId,
      targetAccountId: memberId,
      targetLabel: 'Chen Mo',
    })
    expect(inv.ok).toBe(true)
    if (!inv.ok) return
    expect(inv.data.nativeLink).toContain(`yuyu://team/invite/${server.instanceId}#`)
    expect(inv.data.webLink.split('#')[1]).not.toContain('.')

    const preview = await member.previewInviteWithChain(inv.data.nativeLink!)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.data.anchorVerified).toBe(true)
    expect(preview.data.teamName).toBe('Shanque Mobile')

    const joined = await member.joinAndEnrollFromInvite(inv.data.nativeLink!)
    expect(joined.ok).toBe(true)

    await owner.syncTeam(server.instanceId, teamId)
    const ownerSnap = owner.snapshot().byTeamId[teamId]!
    expect(ownerSnap.enrollmentRequests).toHaveLength(1)
    expect(ownerSnap.enrollmentRequests[0]!.linkMacVerified).toBe(true)

    const approved = await owner.approveDeviceRequest({
      teamId,
      requestId: ownerSnap.enrollmentRequests[0]!.requestId,
      method: 'invite-link',
    })
    expect(approved.ok).toBe(true)

    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('approved')

    const ycrsReject = await owner.recoverTeamWithCode({
      teamId,
      recoveryCode: 'YCRS-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF',
      newRecoveryDraftToken: 'draft',
      confirmedGroups: [],
    })
    expect(ycrsReject.ok).toBe(false)
    if (!ycrsReject.ok) expect(ycrsReject.code).toBe('offline_only')
  })

  it.each([true, false])(
    'stops signing after logout during the last draft read (queued: %s)',
    async (queued) => {
      const cipher = fakeCipher()
      const owner = makeManager(ownerDir, ownerId, { cipher })
      const { teamId } = await bootstrapTeam(owner)
      const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
      const scope = { teamId, instanceId, myAccountId, form: 'resource' as const }
      const values = { name: 'Guide', kind: 'prompt' as const, body: 'Edited' }
      const page = {}
      const checkId = generateUuidV4()
      await owner.formDraft({ ...scope, values }, page)
      await owner.formDraft({ ...scope, preflight: { id: checkId, values } }, page)
      const decrypt = cipher.decrypt.bind(cipher)
      cipher.decrypt = async (bytes) => {
        const read = await decrypt(bytes)
        if (read.result === JSON.stringify(values)) access = 'signed-out'
        return read
      }
      const publish = () =>
        owner.publishResourceVersion({ teamId, ...values, scope: 'team', checkId }, page)
      const start = sent.length
      const result = await (queued ? owner.act(teamId, publish) : publish())
      expect(access).toBe('signed-out')
      expect(sent.slice(start).some((x) => x.startsWith('POST '))).toBe(false)
      expect(result).toMatchObject({ ok: false, code: 'unauthorized' })
    },
  )

  it.each(['offline', 'team', 'project'] as const)(
    'blocks publication until the successful withdrawal is read back (%s)',
    async (failure) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      let projectId: string | undefined
      if (failure === 'project') {
        const created = await owner.createProject({
          teamId,
          name: 'Studio',
          enableProjectRecovery: false,
        })
        if (!created.ok) throw new Error(created.code)
        projectId = created.data.projectId
      }
      const scope = projectId ? ('project' as const) : ('team' as const)
      const values = { name: 'Guide', kind: 'prompt' as const, body: 'First' }
      const input = { teamId, scope, projectId, ...values }
      const first = await owner.publishResourceVersion(input)
      if (!first.ok) throw new Error(first.code)
      const { resourceId, version } = first.data
      const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
      const page = {}
      const before = async () => {
        const id = generateUuidV4()
        await owner.formDraft(
          {
            form: 'resource',
            instanceId,
            myAccountId,
            teamId,
            projectId,
            resourceId,
            preflight: { id, values },
          },
          page,
        )
        return id
      }
      const checked = await before()
      between = async (path, forward) => {
        const result = await forward()
        if (path.endsWith('/withdrawals') && sent.at(-1)?.startsWith('PUT ')) {
          drop = { path: failure === 'offline' ? /.*/ : /\/withdrawals/, how: 'network' }
          between = null
        }
        return result
      }
      const stop = await owner.act(teamId, () =>
        owner.withdrawResourceVersion({
          teamId,
          scope,
          projectId,
          resourceId,
          version,
          resourceScope: scope,
          mode: 'security-stop',
          reason: 'security',
        }),
      )
      expect(stop.ok).toBe(true)
      expect(drop).not.toBeNull()
      drop = null
      const put = (checkId: string) =>
        owner.act(teamId, () =>
          owner.publishResourceVersion({ ...input, resourceId, checkId }, page),
        )
      const writes = sent.length
      expect(await put(checked)).toMatchObject({ ok: false, message: 'version_conflict' })
      expect(await put(await before())).toMatchObject({ ok: false, message: 'version_conflict' })
      expect(sent.slice(writes).some((x) => x.startsWith('PUT '))).toBe(false)
      await owner.syncTeam(instanceId, teamId)
      expect(
        owner.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
          ?.withdrawn,
      ).toBeTruthy()
      expect(await put(await before())).toMatchObject({ ok: false, message: 'version_conflict' })
      expect((await owner.publishResourceVersion({ ...input, name: 'Another' })).ok).toBe(true)
    },
  )

  it('publishes new edits to a legacy draft opened with the current body', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const input = {
      teamId,
      scope: 'team' as const,
      kind: 'prompt' as const,
      name: 'Guide',
      body: 'First',
    }
    const first = await owner.publishResourceVersion(input)
    if (!first.ok) throw new Error(first.code)
    const { resourceId } = first.data
    const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
    const scope = { teamId, instanceId, myAccountId, resourceId, form: 'resource' as const }
    const page = {}
    const old = { kind: input.kind, name: 'Renamed', body: input.body }
    await owner.formDraft({ ...scope, values: old })
    const opened = await owner.formDraft(scope, page)
    const values = { ...opened!, body: 'New user input' }
    await owner.formDraft({ ...scope, values, changed: { body: old.body } }, page)
    const checkId = generateUuidV4()
    const saved = await owner.formDraft({ ...scope, preflight: { id: checkId, values } }, page)
    expect(saved).toEqual(values)
    const publish = { ...input, resourceId, name: values.name, body: values.body, checkId }
    expect(await owner.publishResourceVersion(publish, page)).toMatchObject({
      ok: true,
      data: { version: 2 },
    })
  })

  it.each([true, false])(
    'does not treat a read as review of an older draft (legacy: %s)',
    async (legacy) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const input = {
        teamId,
        scope: 'team' as const,
        kind: 'prompt' as const,
        name: 'Guide',
        body: 'First',
      }
      const first = await owner.publishResourceVersion(input)
      if (!first.ok) throw new Error(first.code)
      const { resourceId, version, digestHex } = first.data
      const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
      const scope = { teamId, instanceId, myAccountId, resourceId, form: 'resource' as const }
      const values = {
        kind: input.kind,
        name: 'Renamed',
        body: input.body,
        ...(!legacy && { base: { version, digestHex } }),
      }
      await owner.formDraft({ ...scope, values })
      const newer = await owner.publishResourceVersion({ ...input, resourceId, body: 'Second' })
      if (!newer.ok) throw new Error(newer.code)
      const page = {}
      await owner.formDraft(scope, page)
      const checkId = generateUuidV4()
      await owner.formDraft({ ...scope, preflight: { id: checkId, values } }, page)
      const publish = { ...input, resourceId, name: values.name, checkId }
      const writes = sent.length
      expect(await owner.publishResourceVersion(publish, page)).toMatchObject({
        ok: false,
        message: 'version_conflict',
      })
      expect(sent.slice(writes).some((entry) => entry.startsWith('PUT '))).toBe(false)
      const reviewed = { version: newer.data.version, digestHex: newer.data.digestHex }
      const id = generateUuidV4()
      await owner.formDraft({ ...scope, preflight: { id, values } }, page)
      expect(
        (await owner.publishResourceVersion({ ...publish, checkId: id, reviewed }, page)).ok,
      ).toBe(true)
    },
  )

  it.each([
    'withdrawn',
    'deleted',
    'unreadable',
    'replaced',
    'created',
    'superseded',
    'different text',
    'absent',
  ])('rechecks the resource and draft under the publication lock (%s)', async (change) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const input = {
      teamId,
      scope: 'team' as const,
      name: 'Guide',
      body: 'First',
      kind: 'prompt' as const,
    }
    const made = await owner.publishResourceVersion(input)
    if (!made.ok) throw new Error(made.code)
    const { resourceId, version, digestHex } = made.data
    const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
    const scope = { teamId, instanceId, myAccountId, resourceId, form: 'resource' as const }
    const page = {}
    const values = {
      name: 'Revised',
      kind: input.kind,
      body: 'Edited',
      base: { version, digestHex },
    }
    if (['deleted', 'unreadable', 'replaced'].includes(change))
      await owner.formDraft({ ...scope, values })
    const id = generateUuidV4()
    await owner.formDraft(parseTeamFormRequest({ ...scope, preflight: { id, values } }), page)
    if (change === 'withdrawn') {
      const stopped = await owner.act(teamId, () =>
        owner.withdrawResourceVersion({
          teamId,
          scope: 'team',
          resourceScope: 'team',
          resourceId,
          version,
          reason: 'security',
          mode: 'security-stop',
        }),
      )
      expect(stopped.ok).toBe(true)
      await owner.syncTeam(instanceId, teamId)
      expect(
        owner.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
          ?.withdrawn,
      ).toBeTruthy()
    }
    if (change === 'deleted') await owner.formDraft({ ...scope, values, discard: true })
    if (change === 'unreadable') {
      writeFileSync(
        join(teamDir(ownerDir, ownerId, teamId), 'drafts', 'team', resourceId + '.enc.json'),
        '{}',
      )
    }
    if (change === 'replaced')
      await owner.formDraft({ ...scope, values: { ...values, name: ' Revised ' } })
    if (change === 'created') await owner.formDraft({ ...scope, values })
    if (change === 'superseded')
      await owner.formDraft({ ...scope, preflight: { id: generateUuidV4(), values } }, page)
    const send = parsePublishResourceInput({
      ...input,
      resourceId,
      name: values.name,
      checkId: id,
      body: change === 'different text' ? 'Different' : values.body,
    })
    const writes = sent.length
    const result = await owner.act(teamId, () => owner.publishResourceVersion(send, page))
    if (change === 'absent') expect(result).toMatchObject({ ok: true, data: { version: 2 } })
    else {
      expect(result).toMatchObject({ ok: false, message: 'version_conflict' })
      expect(sent.slice(writes).some((entry) => entry.startsWith('PUT '))).toBe(false)
    }
  })

  it.each(['account', 'team', 'window', 'same'])(
    'binds a new resource check to its own context (%s)',
    async (change) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const detail = owner.snapshot().byTeamId[teamId]!
      const { instanceId, myAccountId } = detail.summary
      const page = {}
      const id = generateUuidV4()
      const values = { kind: 'prompt' as const, name: 'Guide', body: 'First' }
      await owner.formDraft(
        { teamId, instanceId, myAccountId, form: 'resource', preflight: { id, values } },
        page,
      )
      const accountId = change === 'account' ? generateUuidV4() : myAccountId
      const target = change === 'team' ? generateUuidV4() : teamId
      const next = await publicationVersion(
        { userDataPath: ownerDir, cipher: fakeCipher() } as TeamManagerOptions,
        { accountId, storageKey: STORAGE_KEY, instanceId },
        { ...detail, summary: { ...detail.summary, myAccountId: accountId, teamId: target } },
        { ...values, teamId: target, scope: 'team', checkId: id },
        change === 'window' ? {} : page,
      )
      expect(next).toBe(change === 'same' ? 1 : 0)
    },
  )

  it('rejects an editor that queued publication before another window published', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const input = {
      teamId,
      scope: 'team' as const,
      kind: 'prompt' as const,
      name: 'Guide',
      body: 'First',
    }
    const first = await owner.publishResourceVersion(input)
    if (!first.ok) throw new Error(first.code)
    const { resourceId } = first.data
    const page = {}
    const { instanceId, myAccountId } = owner.snapshot().byTeamId[teamId]!.summary
    const checkId = generateUuidV4()
    const values = { ...input, name: 'New name' }
    await owner.formDraft(
      {
        teamId,
        instanceId,
        myAccountId,
        resourceId,
        form: 'resource',
        preflight: { id: checkId, values },
      },
      page,
    )
    const next = await owner.publishResourceVersion({ ...input, resourceId, body: 'Other window' })
    expect(next.ok).toBe(true)
    const writes = sent.length
    const stale = await owner.publishResourceVersion(
      { ...input, resourceId, name: 'New name', checkId },
      page,
    )
    expect(stale).toMatchObject({ ok: false, message: 'version_conflict' })
    expect(sent.slice(writes).some((entry) => entry.startsWith('PUT '))).toBe(false)
  })

  it('manages projects, repositories, team/project resources, activations/deactivations, and withdrawals via cloud routes', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner, 'Mobile Core')

    // Publish team-scoped skill first (metadata list + fetch + project activation of team resource).
    const teamSkill = await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      kind: 'skill',
      name: 'Team Style Guide',
      body: '# Team Style\n\nKeep modules small.',
    })
    expect(teamSkill.ok).toBe(true)
    if (!teamSkill.ok) return

    const preparedYprk = await owner.prepareRecoveryCode(4)
    if (!preparedYprk.ok) throw new Error('prep yprk failed')
    const proj = await owner.createProject({
      teamId,
      name: 'Mobile Client',
      description: 'iOS and Android',
      enableProjectRecovery: true,
      recoveryDraftToken: preparedYprk.data.draftToken,
      confirmedGroups: preparedYprk.data.verifyGroups.map((g) => ({
        index: g.index,
        value: g.expected,
      })),
    })
    expect(proj.ok).toBe(true)
    if (!proj.ok) return
    const projectId = proj.data.projectId

    const repoRes = await owner.registerProjectRepo({
      teamId,
      projectId,
      hostType: 'gitlab',
      remoteUrl: 'git@git.shanque.example:mobile/app.git',
      defaultBranch: 'main',
      displayName: 'mobile/app',
    })
    expect(repoRes.ok).toBe(true)

    const projRes = await owner.publishResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      kind: 'prompt',
      name: 'Release Prompt',
      body: 'Verify tests before tagging.',
    })
    expect(projRes.ok).toBe(true)
    if (!projRes.ok) return

    // Update project resource to v2 via PUT S/resources/{id} (flat body without resourceId/kind).
    const projResV2 = await owner.publishResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      resourceId: projRes.data.resourceId,
      kind: 'prompt',
      name: 'Release Prompt',
      body: 'Verify tests and build before tagging.',
    })
    expect(projResV2.ok).toBe(true)
    if (!projResV2.ok) return
    expect(projResV2.data.version).toBe(2)

    // Activate BOTH team-scoped skill and project prompt v2 on the project!
    const activated = await owner.activateProjectResources({
      teamId,
      projectId,
      entries: [
        {
          resourceId: teamSkill.data.resourceId,
          scope: 'team',
          version: teamSkill.data.version,
          digestHex: teamSkill.data.digestHex,
        },
        {
          resourceId: projResV2.data.resourceId,
          scope: 'project',
          version: projResV2.data.version,
          digestHex: projResV2.data.digestHex,
        },
      ],
    })
    expect(activated.ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    const snap = owner.snapshot().byTeamId[teamId]!
    expect(
      snap.resources.find((r) => r.resourceId === teamSkill.data.resourceId)?.activeProjectIds,
    ).toEqual([projectId])
    expect(snap.resources.find((r) => r.resourceId === projResV2.data.resourceId)?.active).toBe(
      true,
    )

    // Withdraw overrides activation.
    const withdrawn = await owner.withdrawResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      resourceId: projResV2.data.resourceId,
      resourceScope: 'project',
      version: projResV2.data.version,
      reason: 'security',
      mode: 'security-stop',
    })
    expect(withdrawn.ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    const afterWithdraw = owner
      .snapshot()
      .byTeamId[teamId]!.resources.find((r) => r.resourceId === projResV2.data.resourceId)!
    expect(afterWithdraw.active).toBe(false)
    expect(afterWithdraw.withdrawn?.mode).toBe('security-stop')
  })

  it('confirms open invites via POST T/invites/{id}/confirm with attached project grant, enforces 3-group SAS + method-4 confirmation, and executes atomic owner transfer', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, ytrkCode } = await bootstrapTeam(owner, 'Pay Team')

    const proj = await owner.createProject({
      teamId,
      name: 'Billing',
      enableProjectRecovery: false,
    })
    if (!proj.ok) throw new Error('project create failed')
    const projectId = proj.data.projectId

    // Open invite attached to a project -> requires SAS method 4 + POST T/invites/{id}/confirm!
    const openInv = await owner.createInvite({ teamId, projectId })
    if (!openInv.ok) throw new Error('open invite failed')

    const prev4 = await member.previewInviteWithChain(openInv.data.webLink)
    expect(prev4.ok).toBe(true)
    if (!prev4.ok) return
    expect(prev4.data.anchorVerified).toBe(false)
    expect(prev4.data.method).toBe(4)

    await member.joinAndEnrollFromInvite(openInv.data.webLink)
    await owner.syncTeam(server.instanceId, teamId)
    const req = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!

    // Approver starts SAS challenge; applicant locks approver and reveals nonce.
    expect((await owner.startSasChallenge(teamId, req.requestId)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    const myEnroll = member.snapshot().byTeamId[teamId]!.myPendingEnrollment!
    expect(myEnroll.challenges).toHaveLength(1)

    const revealed = await member.lockAndRevealSas(teamId, myEnroll.challenges[0]!.approverDeviceId)
    expect(revealed.ok).toBe(true)
    if (!revealed.ok) return
    const codeGroups = revealed.data.safetyCode.split(' ')
    expect(codeGroups).toHaveLength(3)

    // Wrong 3-group SAS and mismatched approval method (`own-sas`) must fail.
    expect(
      (
        await owner.approveDeviceRequest({
          teamId,
          requestId: req.requestId,
          method: 'own-sas',
          confirmedSafetyCodeGroups: codeGroups,
        })
      ).ok,
    ).toBe(false)
    expect(
      (
        await owner.approveDeviceRequest({
          teamId,
          requestId: req.requestId,
          method: 'admin-sas',
          confirmedSafetyCodeGroups: ['00000', '00000', '00000'],
        })
      ).ok,
    ).toBe(false)

    // Exact 3-group SAS confirms open invite via POST T/invites/{id}/confirm AND grants project!
    const approved = await owner.approveDeviceRequest({
      teamId,
      requestId: req.requestId,
      method: 'admin-sas',
      projectId: req.projectId,
      confirmedSafetyCodeGroups: codeGroups,
    })
    expect(approved.ok).toBe(true)
    expect(server.confirmOpenInviteCalls).toBe(1)

    // Member confirms the code, then the team it leads to, and immediately unlocks the attached project!
    expect((await member.answerSafetyCode(teamId, req.requestId, true)).ok).toBe(true)
    expect(member.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('needs-method4-confirm')
    expect((await member.confirmMethod4Join(teamId, true)).ok).toBe(true)
    const memberSnap = member.snapshot().byTeamId[teamId]!
    expect(memberSnap.summary.myDeviceStatus).toBe('approved')
    expect(memberSnap.projects.find((p) => p.projectId === projectId)?.name).toBe('Billing')

    // Atomic owner transfer: member pre-signs transfer-accept, owner executes single-commit transfer.
    const memberNewYtrk = await member.prepareRecoveryCode(3)
    if (!memberNewYtrk.ok) throw new Error('prep failed')
    expect(
      (
        await member.prepareTransferAccept({
          teamId,
          recoveryDraftToken: memberNewYtrk.data.draftToken,
          confirmedGroups: memberNewYtrk.data.verifyGroups.map((g) => ({
            index: g.index,
            value: g.expected,
          })),
        })
      ).ok,
    ).toBe(true)

    await owner.syncTeam(server.instanceId, teamId)
    const transfer = { teamId, newOwnerAccountId: memberId, oldRecoveryCode: ytrkCode }
    drop = { path: /\/envelopes\/from\//, how: 'network' }
    // Without the old keys the new owner's recovery code would open none of the team's past.
    expect(await owner.executeOwnerTransfer(transfer)).toMatchObject({ ok: false, code: 'network' })
    drop = { path: /\/transfer$/, how: { status: 409, body: '{"error":"quota_exceeded"}' } }
    expect(await owner.executeOwnerTransfer(transfer)).toEqual({
      ok: false,
      code: 'new_owner_limit',
    })
    drop = null
    expect((await owner.executeOwnerTransfer(transfer)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myRole).toBe('owner')
  })

  it('keeps removal pending until the project changes and remembers completion offline', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    await addMember(owner, teamId, memberDir, memberId)
    const made = await owner.createProject({ teamId, name: 'Infra', enableProjectRecovery: false })
    if (!made.ok) throw new Error(made.code)
    const { projectId } = made.data
    const grant = await owner.setProjectMemberRole({
      teamId,
      projectId,
      accountId: memberId,
      role: 'member',
    })
    expect(grant.ok).toBe(true)
    drop = { path: /\/rekey$/, how: 'network' }
    expect(
      (await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })).ok,
    ).toBe(true)
    const status = (manager: TeamManager) =>
      manager.snapshot().byTeamId[teamId]!.postRemovalChecklists[0]!.rotatedProjects[0]!.status
    expect(status(owner)).toBe('pending')
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(status(owner)).toBe('rotated')
    drop = { path: /./, how: 'network' }
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect(status(restarted)).toBe('rotated')
  })

  it('auto-rekeys projects after member removal, raises alarm on unsafe owner rekey, and replays restore history', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId } = await bootstrapTeam(owner, 'Ops Team')

    const inv = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!inv.ok) throw new Error('invite failed')
    await member.joinAndEnrollFromInvite(inv.data.nativeLink!)
    await owner.syncTeam(server.instanceId, teamId)
    const req = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    await owner.approveDeviceRequest({ teamId, requestId: req.requestId, method: 'invite-link' })

    const proj = await owner.createProject({
      teamId,
      name: 'Infra',
      enableProjectRecovery: false,
    })
    if (!proj.ok) throw new Error('create project failed')
    const projectId = proj.data.projectId
    expect(
      (
        await owner.setProjectMemberRole({
          teamId,
          projectId,
          accountId: memberId,
          role: 'member',
        })
      ).ok,
    ).toBe(true)

    // Removing member from team enqueues project-level rekey task -> owner syncs and auto-rekeys project.
    const removed = await owner.removeOrSuspendMember({
      teamId,
      accountId: memberId,
      action: 'remove',
    })
    expect(removed.ok).toBe(true)
    const afterRemoval = owner.snapshot().byTeamId[teamId]!
    expect(afterRemoval.summary.memberCount).toBe(1)
    expect(afterRemoval.members.map((m) => m.accountId)).toEqual([ownerId])
    const ownerProj = afterRemoval.projects[0]!
    expect(afterRemoval.postRemovalChecklists[0]!.rotatedProjects[0]!.status).toBe('rotated')
    expect(removed.ok && removed.data?.rotatedProjects[0]?.status).toBe('rotated')
    expect(ownerProj.rekeyPending).toBe(false)
    expect(ownerProj.writesPaused).toBe(false)
    expect(ownerProj.members.map((m) => m.accountId)).toEqual([ownerId])

    // Unsafe team rekey targeting the owner MUST be refused with an alarm.
    const teamRec = server.teams.get(teamId)!
    teamRec.rekeyTasks.push({
      id: generateUuidV4(),
      reason: 'member_removed',
      targetAccountId: ownerId,
      createdAt: new Date().toISOString(),
    })
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('alarm')
    // resyncScope must not clear an alarm lock.
    const resyncBlocked = await owner.resyncScope(teamId)
    expect(resyncBlocked.ok).toBe(false)
    if (!resyncBlocked.ok) expect(resyncBlocked.code).toBe('scope_locked')
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('alarm')

    // Restore replay uploads commits missing from a rolled-back server.
    teamRec.rekeyTasks = []
    teamRec.restoreReplayMode = true
    const originalLen = teamRec.commits.length
    teamRec.commits = teamRec.commits.slice(0, 1)
    teamRec.state = apply(
      initial({ instance: uuidToBytes(server.instanceId), team: uuidToBytes(teamId) }, 2),
      {
        body: fromBase64(teamRec.commits[0]!.body),
        signature: fromBase64(teamRec.commits[0]!.signature),
      },
    )
    const replayed = await owner.replayRestoreHistory(teamId)
    expect(replayed.ok).toBe(true)
    if (replayed.ok) expect(replayed.data.applied).toBe(originalLen - 1)
  })

  it.each(['team', 'project'])(
    'never rotates %s keys without a readable task list',
    async (which) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      drop = { path: /\/rekey$/, how: 'network' }
      sent.length = 0
      const result = await owner.rotateScopeKeys(teamId, which === 'team' ? null : projectId)
      expect(sent.filter((s) => s.endsWith('/chain'))).toEqual([])
      expect(result).toMatchObject({ ok: false, code: 'network' })
    },
  )

  it.each([
    [403, 'commit_forbidden', 'unauthorized'],
    [409, 'restore_replay_mode', 'restore_replay_mode'],
    [429, 'rate_limited', 'rate_limited'],
  ] as const)(
    'preserves a rejected project task (%s) without sending a second rotation',
    async (status, error, code) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const team = server.teams.get(teamId)!
      team.rekeyTasks.push({
        id: generateUuidV4(),
        projectId,
        reason: 'restore',
        createdAt: new Date().toISOString(),
      })
      let posts = 0
      between = async (path, forward) =>
        path.endsWith('/chain') && ++posts === 1
          ? Response.json({ error, retryAfter: 90 }, { status })
          : forward()
      const result = await owner.rotateScopeKeys(teamId, projectId)
      expect(posts).toBe(1)
      expect(result).toMatchObject({ ok: false, code })
      if (status === 429) {
        await owner.syncTeam(server.instanceId, teamId)
        expect(posts).toBe(1)
        clock += 90_000
        expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
        expect(posts).toBe(2)
      }
    },
  )

  it('keeps rotation, task and revocation limits separate by operation and project', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    await addMember(owner, teamId, memberDir, memberId)
    const old = (await secretsOf(memberDir, memberId, teamId))!.device!
    const other = await owner.createProject({ teamId, name: 'Other', enableProjectRecovery: false })
    if (!other.ok) throw new Error(other.code)
    await owner.syncTeam(server.instanceId, teamId)
    const team = server.teams.get(teamId)!
    const target = '/projects/' + projectId + '/chain'
    const teamPath = '/teams/' + teamId + '/chain'
    const postCount = (suffix: string) => sent.filter((s) => s.endsWith(suffix)).length
    const limited = () => Response.json({ error: 'rate_limited', retryAfter: 180 }, { status: 429 })
    between = async (path, forward) =>
      path.endsWith(target) || path.endsWith(teamPath) ? limited() : forward()
    sent.length = 0
    for (let i = 0; i < 2; i++) {
      expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(false)
      expect((await owner.rotateScopeKeys(teamId)).ok).toBe(false)
      expect((await owner.revokeDevice(teamId, old.deviceId)).ok).toBe(false)
    }
    expect(postCount(target)).toBe(1)
    expect(postCount(teamPath)).toBe(2)
    expect((await owner.rotateScopeKeys(teamId, other.data.projectId)).ok).toBe(true)
    team.rekeyTasks.push({
      id: generateUuidV4(),
      reason: 'wrap_limit',
      projectId,
      createdAt: new Date().toISOString(),
    })
    between = null
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    expect(postCount(target)).toBe(2)
    expect(await owner.rotateScopeKeys(teamId, projectId)).toMatchObject({
      ok: false,
      code: 'rate_limited',
    })
    clock += 180_000
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    expect(postCount(target)).toBe(3)
  })

  it('identifies a project still paused after restore until its task clears', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const team = server.teams.get(teamId)!
    team.rekeyTasks.push({
      id: generateUuidV4(),
      projectId,
      reason: 'restore',
      createdAt: new Date().toISOString(),
    })
    drop = {
      path: new RegExp('/projects/' + projectId + '/chain$'),
      how: { status: 409, body: '{"error":"restore_replay_mode"}' },
    }
    await owner.syncTeam(server.instanceId, teamId)
    const shown = () =>
      owner.snapshot().byTeamId[teamId]!.projects.find((p) => p.projectId === projectId)
    expect(shown()).toMatchObject({ name: 'Checkout', writesPaused: true, restorePending: true })
    drop = { path: /\/rekey$/, how: 'network' }
    await owner.syncTeam(server.instanceId, teamId)
    expect(shown()?.restorePending).toBe(true)
    clock += 600_000
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(shown()?.restorePending).toBeFalsy()
    expect(shown()?.writesPaused).toBe(false)
  })

  it('resumes a rate-limited project envelope read only against the same verified heads', async () => {
    let owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const created = await owner.createProject({ teamId, name: 'Web', enableProjectRecovery: false })
    if (!created.ok) throw new Error(created.code)
    const { projectId } = created.data
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    server.envelopePageSize = 1
    const pages: number[] = []
    let limited = true
    between = async (path, forward) => {
      if (
        path.includes('/projects/' + projectId + '/devices/') &&
        path.includes('/envelopes/from/')
      ) {
        const epoch = Number(path.split('/').at(-1))
        pages.push(epoch)
        if (limited && epoch === 2)
          return Response.json({ error: 'rate_limited', retryAfter: 90 }, { status: 429 })
      }
      return forward()
    }
    await owner.syncTeam(server.instanceId, teamId)
    expect(pages).toEqual([1, 2])
    owner.stop()
    owner = makeManager(ownerDir, ownerId)
    await owner.syncAllTeams()
    expect(pages).toEqual([1, 2])
    clock += 90_000
    limited = false
    await owner.syncTeam(server.instanceId, teamId)
    expect(pages).toEqual([1, 2, 2])
    limited = true
    await owner.syncTeam(server.instanceId, teamId)
    clock += 90_000
    limited = false
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    expect(pages.slice(-3)).toEqual([1, 2, 3])
  })

  it('backfills project PKs to a second approved device and paginates envelopes & invite chain', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const ownerDev2 = makeManager(secondDevDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId } = await bootstrapTeam(owner, 'Multi-Device Team')

    // Enable small page sizes to exercise pagination (`nextEpoch` & `hasMore`).
    server.envelopePageSize = 1
    server.inviteChainPageSize = 1

    const proj = await owner.createProject({
      teamId,
      name: 'Secret Project',
      enableProjectRecovery: false,
    })
    if (!proj.ok) throw new Error('createProject failed')
    const projectId = proj.data.projectId

    // Rotate team & project keys once so there are >= 2 epochs (exercises envelope pagination!).
    expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)

    // Owner enrolls 2nd computer via QR; 1st computer approves and backfills BOTH TK and Project PKs!
    const enroll2 = await ownerDev2.startOwnDeviceEnrollment(teamId, server.instanceId)
    expect(enroll2.ok).toBe(true)

    await owner.syncTeam(server.instanceId, teamId)
    const ownReq = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    expect(ownReq.isOwnDevice).toBe(true)
    const approved2 = await owner.approveDeviceRequest({
      teamId,
      requestId: ownReq.requestId,
      method: 'own-qr',
      scannedQrPayload: codeOf(ownerDev2, teamId)!,
    })
    expect(approved2.ok).toBe(true)

    // 2nd device syncs (paginating envelopes!) and decrypts the project name immediately!
    await ownerDev2.syncTeam(server.instanceId, teamId)
    const dev2Snap = ownerDev2.snapshot().byTeamId[teamId]!
    expect(dev2Snap.summary.myDeviceStatus).toBe('approved')
    expect(dev2Snap.projects.find((p) => p.projectId === projectId)?.name).toBe('Secret Project')

    // Preview invite via paginated invite chain (`hasMore`!).
    const inv = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!inv.ok) throw new Error('invite failed')
    const prev = await member.previewInviteWithChain(inv.data.nativeLink!)
    expect(prev.ok).toBe(true)
  })

  it('backfills historical PKs during empty-project YPRK recovery', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId } = await bootstrapTeam(owner, 'Recovery Team')

    const inv = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!inv.ok) throw new Error('invite failed')
    await member.joinAndEnrollFromInvite(inv.data.nativeLink!)
    await owner.syncTeam(server.instanceId, teamId)
    const memberReq = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    await owner.approveDeviceRequest({
      teamId,
      requestId: memberReq.requestId,
      method: 'invite-link',
    })
    expect((await owner.changeMemberRole(teamId, memberId, 'admin')).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)

    // Member creates a project with YPRK, then owner removes member ->
    // Orphaned Project has 0 active members and owner recovers it with YPRK (must backfill historical PKs).
    const memberYprk = await member.prepareRecoveryCode(4)
    if (!memberYprk.ok) throw new Error('member prep yprk failed')
    const memberProj = await member.createProject({
      teamId,
      name: 'Orphaned Project',
      enableProjectRecovery: true,
      recoveryDraftToken: memberYprk.data.draftToken,
      confirmedGroups: memberYprk.data.verifyGroups.map((g) => ({
        index: g.index,
        value: g.expected,
      })),
    })
    expect(memberProj.ok).toBe(true)
    if (!memberProj.ok) return
    const orphanProjId = memberProj.data.projectId

    // Owner removes member -> Orphaned Project now has 0 active members!
    expect(
      (await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })).ok,
    ).toBe(true)

    // Owner recovers Orphaned Project using YPRK -> must supply historical PK backfillEnvelopes!
    const recovered = await owner.recoverEmptyProjectWithCode({
      teamId,
      projectId: orphanProjId,
      recoveryCode: memberYprk.data.code,
      newLeadAccountId: ownerId,
    })
    expect(recovered.ok).toBe(true)
    expect(
      server.teams.get(teamId)!.projects.get(orphanProjId)!.lastEmptyRecoveryBackfillCount,
    ).toBeGreaterThan(0)
  })

  it('enforces fail-closed receipt verification, withdrawal fetch alarm, anti-rollback version watermark, and SAS nonce tamper alarm', async () => {
    // Missing receiptPk refuses team creation fail-closed.
    const noReceiptMgr = makeManager(ownerDir, ownerId, { omitReceiptPk: true })
    const prep = await noReceiptMgr.prepareRecoveryCode(3)
    if (!prep.ok) throw new Error('prep failed')
    const blockedCreate = await noReceiptMgr.createTeam({
      instanceId: server.instanceId,
      name: 'No Receipt Team',
      recoveryMode: 'members-only',
      recoveryDraftToken: prep.data.draftToken,
      confirmedGroups: prep.data.verifyGroups.map((g) => ({ index: g.index, value: g.expected })),
    })
    expect(blockedCreate.ok).toBe(false)

    // Resource version rollback triggers alarm via `checkVersion`.
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner, 'Security Checks Team')
    const r1 = await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      kind: 'skill',
      name: 'Policy',
      body: 'v1',
    })
    if (!r1.ok) throw new Error('r1 failed')
    const r2 = await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      resourceId: r1.data.resourceId,
      kind: 'skill',
      name: 'Policy',
      body: 'v2',
    })
    if (!r2.ok) throw new Error('r2 failed')
    // Server attempts to serve v1 after client already saw v2 -> rollback alarm!
    server.rollbackResourceVersion = { resourceId: r1.data.resourceId, version: 1 }
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('alarm')
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState).toMatchObject({
      reasonCode: 'content_rolled_back',
      rolledBack: [{ kind: 'resource', id: r1.data.resourceId, known: 2, found: 1 }],
    })

    // Missing team withdrawal list raises alarm instead of silently skipping.
    const ownerB = makeManager(secondDevDir, ownerId)
    const { teamId: teamB } = await bootstrapTeam(ownerB, 'Withdrawal Alarm Team')
    const resB = await ownerB.publishResourceVersion({
      teamId: teamB,
      scope: 'team',
      kind: 'skill',
      name: 'Skill B',
      body: 'content',
    })
    if (!resB.ok) throw new Error('resB failed')
    expect(
      (
        await ownerB.withdrawResourceVersion({
          teamId: teamB,
          scope: 'team',
          resourceId: resB.data.resourceId,
          resourceScope: 'team',
          version: 1,
          reason: 'security',
          mode: 'security-stop',
        })
      ).ok,
    ).toBe(true)
    server.failWithdrawalFetch = true
    await ownerB.syncTeam(server.instanceId, teamB)
    expect(ownerB.snapshot().byTeamId[teamB]!.summary.lockState.level).toBe('alarm')
    expect(ownerB.snapshot().byTeamId[teamB]!.summary.lockState).toMatchObject({
      reasonCode: 'content_rolled_back',
      rolledBack: [{ kind: 'withdrawals', id: teamB, known: 1, found: 0 }],
    })
    server.failWithdrawalFetch = false

    // Server changing SAS challenge nonce after lock fails safetyCode and triggers alarm.
    const ownerCDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-c1-'))
    try {
      const ownerC = makeManager(ownerCDir, ownerId)
      const memberC = makeManager(memberDir, memberId)
      const { teamId: teamC } = await bootstrapTeam(ownerC, 'SAS Tamper Team')
      const openInv = await ownerC.createInvite({ teamId: teamC })
      if (!openInv.ok) throw new Error('invite failed')
      await memberC.joinAndEnrollFromInvite(openInv.data.webLink)
      await ownerC.syncTeam(server.instanceId, teamC)
      const reqC = ownerC.snapshot().byTeamId[teamC]!.enrollmentRequests[0]!
      await ownerC.startSasChallenge(teamC, reqC.requestId)
      await memberC.syncTeam(server.instanceId, teamC)
      const chC = memberC.snapshot().byTeamId[teamC]!.myPendingEnrollment!.challenges[0]!
      const revC = await memberC.lockAndRevealSas(teamC, chC.approverDeviceId)
      if (!revC.ok) throw new Error('reveal failed')
      // Server swaps the approver challenge nonce after locking!
      server.tamperSasChallengeNonce = toBase64(randomBytes(16))
      const tamperedApprove = await ownerC.approveDeviceRequest({
        teamId: teamC,
        requestId: reqC.requestId,
        method: 'admin-sas',
        confirmedSafetyCodeGroups: revC.data.safetyCode.split(' '),
      })
      expect(tamperedApprove.ok).toBe(false)
      expect(ownerC.snapshot().byTeamId[teamC]!.summary.lockState.level).toBe('alarm')
    } finally {
      rmSync(ownerCDir, { recursive: true, force: true })
    }
  })

  async function teamWithWithdrawal(owner: TeamManager) {
    const { teamId } = await bootstrapTeam(owner)
    const skill = await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      kind: 'skill',
      name: 'S',
      body: 'c',
    })
    if (!skill.ok) throw new Error('publish failed')
    const withdrawn = await owner.withdrawResourceVersion({
      teamId,
      scope: 'team',
      resourceId: skill.data.resourceId,
      resourceScope: 'team',
      version: 1,
      reason: 'superseded',
      mode: 'block-new',
    })
    if (!withdrawn.ok) throw new Error('withdraw failed')
    return teamId
  }

  /** A team with a withdrawn skill, and a project that uses another one. */
  async function teamWithContent(owner: TeamManager) {
    const teamId = await teamWithWithdrawal(owner)
    const project = await owner.createProject({
      teamId,
      name: 'Checkout',
      enableProjectRecovery: false,
    })
    const skill = await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      kind: 'skill',
      name: 'Review',
      body: 'c',
    })
    if (!project.ok || !skill.ok) throw new Error('setup failed')
    const { projectId } = project.data
    const { resourceId, version, digestHex } = skill.data
    const entries = [{ resourceId, scope: 'team' as const, version, digestHex }]
    const activated = await owner.activateProjectResources({ teamId, projectId, entries })
    if (!activated.ok) throw new Error('activation failed')
    return { teamId, projectId, resourceId }
  }

  /** What is shown of a team, to compare one moment with another. */
  function contentOf(manager: TeamManager, teamId: string) {
    const detail = manager.snapshot().byTeamId[teamId]
    return {
      team: detail?.summary.name,
      projects: detail?.projects.map((p) => p.name),
      resources: detail?.resources.map((r) => ({
        name: r.name,
        version: r.version,
        active: r.active,
        withdrawn: r.withdrawn?.mode ?? null,
      })),
      members: detail?.members.map((m) => m.displayName),
    }
  }

  const summaryOf = (manager: TeamManager, teamId: string) =>
    manager.snapshot().byTeamId[teamId]?.summary

  const currentAlarm = (computer: TeamManager, teamId: string) =>
    summaryOf(computer, teamId)!.lockState.alarmId

  const askAgain = (computer: TeamManager, teamId: string) =>
    computer.startOwnDeviceEnrollment(teamId, server.instanceId, currentAlarm(computer, teamId))

  /** Answers a chain as it is now, like a replica that does not catch up. */
  function outdated(chain: Pick<FakeTeam, 'commits'>, route: string): typeof between {
    const commits = [...chain.commits]
    const { seq, hash } = commits[commits.length - 1]!
    return async (path, forward) => {
      if (!path.startsWith(route)) return forward()
      const from = Number(path.slice(route.length))
      const rest = commits.filter((c) => c.seq >= from)
      return Response.json({ head: { seq, hash }, commits: rest, hasMore: false })
    }
  }

  it('names a listed team whose record could not be read yet', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId), 'Lotus')
    const other = makeManager(secondDevDir, ownerId)
    drop = { path: /\/chain/, how: { status: 503, body: '{"error":"service_unavailable"}' } }
    await other.syncAllTeams()
    expect(other.setActiveTeam(teamId).activeTeamId).toBe(teamId)
    expect(summaryOf(other, teamId)).toMatchObject({
      name: 'Lotus',
      connection: 'offline',
      syncedAt: null,
      myDeviceStatus: 'pending-enroll',
    })
  })

  it.each([403, 404] as const)('1 keeps the team keys when a gateway answers %s', async (how) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    drop = { path: /.*/, how }
    await owner.syncTeam(server.instanceId, teamId)
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('approved')
  })

  it.each([
    ['a sign-in page', 200, '<html>Sign in</html>'],
    ['a gateway that answers in JSON', 404, '{"error":"Not Found","message":"No route"}'],
    ['a proxy without a word', 403, ''],
  ])('1 takes nothing from %s', async (_name, status, body) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await teamWithContent(owner)
    const online = contentOf(owner, teamId)
    drop = { path: /.*/, how: { status, body } }
    await owner.syncAllTeams()
    expect(contentOf(owner, teamId)).toEqual(online)
    expect(summaryOf(owner, teamId)).toMatchObject({
      connection: 'offline',
      myDeviceStatus: 'approved',
      lockState: { level: 'none' },
    })
    expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
  })

  it.each([
    ['still lists the team', /\/teams\/[^/]+\//],
    ['refuses the list too', /.*/],
  ])('1 keeps the keys when the server refuses the team but %s', async (_name, path) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    drop = { path, how: { status: 404, body: '{"error":"not_found"}' } }
    await owner.syncTeam(server.instanceId, teamId)
    expect(summaryOf(owner, teamId)).toMatchObject({
      connection: 'offline',
      myDeviceStatus: 'approved',
    })
    expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
  })

  it.each([true, false])(
    '1 clears the keys after a removal and still says so later, keyring open: %s',
    async (open) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      await addMember(owner, teamId, memberDir, memberId)
      await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })

      const wiped = vi.fn(() => {
        expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
      })
      const member = makeManager(memberDir, memberId, { cipher: fakeCipher(open), wiped })
      await member.syncAllTeams()
      expect(wiped).toHaveBeenCalledExactlyOnceWith(teamId, teamDir(memberDir, memberId, teamId))
      const removed = {
        name: 'Shanque Mobile',
        myDeviceStatus: 'removed',
        removedInfo: { keysCleared: true },
      }
      expect(summaryOf(member, teamId)).toMatchObject(removed)
      expect(summaryOf(member, teamId)?.removedInfo?.deviceRevoked).toBeUndefined()
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])

      const restarted = makeManager(memberDir, memberId)
      await restarted.syncAllTeams()
      expect(summaryOf(restarted, teamId)).toMatchObject(removed)
      expect((await restarted.dismissRemovedTeam(teamId)).ok).toBe(true)
      expect(existsSync(teamDir(memberDir, memberId, teamId))).toBe(false)
    },
  )

  it('distinguishes a computer signed out by its owner and lets it apply again', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    const { deviceId } = (await secretsOf(secondDevDir, ownerId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.removedInfo?.deviceRevoked).toBe('self')
    expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
    const restarted = makeManager(secondDevDir, ownerId)
    const signedOut = { myDeviceStatus: 'removed', removedInfo: { deviceRevoked: 'self' } }
    await restarted.syncAllTeams()
    expect(summaryOf(restarted, teamId)).toMatchObject(signedOut)
    await restarted.syncTeam(server.instanceId, teamId)
    expect(summaryOf(restarted, teamId)).toMatchObject(signedOut)
    drop = { path: /./, how: 'network' }
    await restarted.syncAllTeams()
    expect(summaryOf(restarted, teamId)?.removedInfo?.deviceRevoked).toBe('self')
    drop = null
    expect((await restarted.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    expect(summaryOf(restarted, teamId)?.myDeviceStatus).toBe('waiting-approval')
  })

  it('1 clears the keys when the record shows this computer as revoked', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const { deviceId } = (await secretsOf(memberDir, memberId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')
    expect(summaryOf(member, teamId)?.removedInfo?.deviceRevoked).toBe('other')
    expect(keyFiles(memberDir, memberId, teamId)).toEqual([])

    expect(
      (await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })).ok,
    ).toBe(true)
    await member.syncAllTeams()
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')
    expect(summaryOf(member, teamId)?.removedInfo?.deviceRevoked).toBeUndefined()
  })

  it('1 keeps the keys when the record ends before this computer was approved', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    // This computer lost its copy of the record, and the server went back to an old one.
    rmSync(join(teamDir(memberDir, memberId, teamId), 'state.json'))
    const team = server.teams.get(teamId)!
    team.commits = team.commits.slice(0, 1)
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)).toMatchObject({
      myDeviceStatus: 'approved',
      lockState: { level: 'locked', reasonCode: 'device_missing' },
    })
    expect(keyFiles(memberDir, memberId, teamId)).toEqual(['secrets.enc.json'])
  })

  it('1 does not dismiss a team that this account is still in', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    expect(await owner.dismissRemovedTeam(teamId)).toEqual({ ok: false, code: 'validation' })
    expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
  })

  it.each(['the owner', 'someone whose saved record was damaged'])(
    '1 keeps the keys of %s while the server does not have the team',
    async (who) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await teamWithContent(owner)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const [manager, dir, accountId] =
        who === 'the owner' ? [owner, ownerDir, ownerId] : [member, memberDir, memberId]
      const online = contentOf(manager, teamId)
      if (manager === member) {
        writeFileSync(join(teamDir(dir, accountId, teamId), 'state.json'), '{"version":1,"team')
      }
      // The server went back to a backup from before the team was made.
      const team = server.teams.get(teamId)!
      server.teams.delete(teamId)
      await manager.syncAllTeams()
      const paused = { level: 'locked', reasonCode: 'team_missing' }
      expect(summaryOf(manager, teamId)?.lockState).toMatchObject(paused)
      expect(keyFiles(dir, accountId, teamId)).toEqual(['secrets.enc.json'])
      expect(await manager.resyncScope(teamId)).toEqual({ ok: false, code: 'scope_locked' })

      server.teams.set(teamId, team)
      // It is there again, so there is no reason left to delete its keys.
      expect(await manager.dismissRemovedTeam(teamId)).toEqual({ ok: false, code: 'validation' })
      expect(summaryOf(manager, teamId)?.lockState.level).toBe('locked')
      expect(await manager.resyncScope(teamId)).toEqual({ ok: true, data: undefined })
      expect(contentOf(manager, teamId)).toEqual(online)
      expect(summaryOf(manager, teamId)).toMatchObject({
        myDeviceStatus: 'approved',
        lockState: { level: 'none' },
      })
    },
  )

  it('1 takes a team that the server does not have off this computer when asked', async () => {
    const wiped = vi.fn()
    const owner = makeManager(ownerDir, ownerId, { wiped })
    const { teamId } = await bootstrapTeam(owner)
    server.teams.delete(teamId)
    await owner.syncAllTeams()
    expect(wiped).not.toHaveBeenCalled()
    expect(await owner.dismissRemovedTeam(teamId)).toEqual({ ok: true, data: undefined })
    expect(wiped).toHaveBeenCalledExactlyOnceWith(teamId, teamDir(ownerDir, ownerId, teamId))
    expect(existsSync(teamDir(ownerDir, ownerId, teamId))).toBe(false)
    expect(owner.snapshot().teams).toEqual([])
  })

  it('1 keeps keys aside that the keyring would not open when it asks again', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId))
    const file = join(teamDir(ownerDir, ownerId, teamId), 'secrets.enc.json')
    const before = readFileSync(file, 'utf8')
    const cipher: IdentityCipher = {
      ...fakeCipher(),
      decrypt: async () => {
        throw new Error('This item cannot be decrypted')
      },
    }
    const refused = makeManager(ownerDir, ownerId, { cipher })
    await refused.syncAllTeams()
    expect(summaryOf(refused, teamId)?.myDeviceStatus).toBe('keyring-unavailable')
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect((await refused.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    const kept = keyFiles(ownerDir, ownerId, teamId).map((name) =>
      readFileSync(join(teamDir(ownerDir, ownerId, teamId), name), 'utf8'),
    )
    expect(kept).toContain(before)
  })

  it.each(['network', 503, 429] as const)(
    '2 stays usable after a failed refresh: %s',
    async (how) => {
      const owner = makeManager(ownerDir, ownerId)
      const teamId = await teamWithWithdrawal(owner)
      drop = { path: /.*/, how }
      await owner.syncTeam(server.instanceId, teamId)
      drop = null
      await owner.syncTeam(server.instanceId, teamId)
      expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('none')
    },
  )

  it('2 stays usable when only the project details fail to load', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    await owner.createProject({ teamId, name: 'Checkout', enableProjectRecovery: false })
    drop = { path: /\/projects\/[^/]+$/, how: 'network' }
    await owner.syncTeam(server.instanceId, teamId)
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.projects[0]!.lockState.level).toBe('none')
  })

  it('2 keeps saved projects, resources and names while offline', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    await owner.createProject({ teamId, name: 'Checkout', enableProjectRecovery: false })
    await owner.publishResourceVersion({
      teamId,
      scope: 'team',
      kind: 'skill',
      name: 'S',
      body: 'c',
    })
    await owner.syncTeam(server.instanceId, teamId)
    const online = contentOf(owner, teamId)
    expect(online).toMatchObject({ projects: ['Checkout'], members: ['Lin Xiao'] })
    drop = { path: /.*/, how: 'network' }
    await owner.syncTeam(server.instanceId, teamId)
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect({
      offline: contentOf(owner, teamId),
      restarted: contentOf(restarted, teamId),
    }).toEqual({ offline: online, restarted: online })
  })

  it.each([
    ['signed-out', 'signed-out'],
    ['closed', 'online'],
  ] as const)('2 shows what was saved after a start with the account %s', async (state, shown) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await teamWithContent(owner)
    const online = contentOf(owner, teamId)
    access = state
    sent = []
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect(contentOf(restarted, teamId)).toEqual(online)
    expect(summaryOf(restarted, teamId)?.connection).toBe(shown)
    expect(sent).toEqual([])
    access = 'open'
    await restarted.syncAllTeams()
    expect(contentOf(restarted, teamId)).toEqual(online)
    expect(summaryOf(restarted, teamId)?.connection).toBe('online')
  })

  it.each(['network', 503, 404] as const)(
    '2 tells a list of teams that did not come from an empty one: %s',
    async (how) => {
      const member = makeManager(memberDir, memberId)
      drop = { path: /\/api\/v1\/teams$/, how }
      await member.syncAllTeams()
      expect(member.snapshot().teamLists).toEqual({ [server.instanceId]: 'failed' })
      drop = null
      await member.syncAllTeams()
      expect(member.snapshot()).toMatchObject({
        teams: [],
        teamLists: { [server.instanceId]: 'read' },
      })
    },
  )

  it.each(['projects', 'resources', 'members', 'withdrawals', 'activations'])(
    '2 keeps what it knew when only the %s do not come',
    async (part) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await teamWithContent(owner)
      const online = contentOf(owner, teamId)
      expect(online.resources).toEqual([
        { name: 'S', version: 1, active: false, withdrawn: 'block-new' },
        { name: 'Review', version: 1, active: true, withdrawn: null },
      ])
      drop = { path: new RegExp(`/${part}$`), how: 'network' }
      await owner.syncTeam(server.instanceId, teamId)
      expect(contentOf(owner, teamId)).toEqual(online)
      expect(summaryOf(owner, teamId)).toMatchObject({
        connection: 'partial',
        lockState: { level: 'none' },
      })
      // Nor does it save less than it had.
      access = 'signed-out'
      const restarted = makeManager(ownerDir, ownerId)
      await restarted.syncAllTeams()
      expect(contentOf(restarted, teamId)).toEqual(online)
    },
  )

  it('2 raises no alarm over a gateway page in place of a record', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await teamWithContent(owner)
    const online = contentOf(owner, teamId)
    const page = { status: 404, body: '{"error":"Not Found","message":"No route"}' }
    drop = { path: /\/(withdrawals|activations)$/, how: page }
    await owner.syncTeam(server.instanceId, teamId)
    expect(contentOf(owner, teamId)).toEqual(online)
    const { summary, projects } = owner.snapshot().byTeamId[teamId]!
    expect(summary).toMatchObject({ connection: 'partial', lockState: { level: 'none' } })
    expect(projects[0]?.lockState.level).toBe('none')
  })

  it('2 does not trust or build on a withdrawal list that it has not read', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, resourceId } = await teamWithContent(owner)
    const earlier = earlierCopy()
    const withdraw = (manager: TeamManager, id: string) =>
      manager.withdrawResourceVersion({
        teamId,
        scope: 'team',
        resourceId: id,
        resourceScope: 'team',
        version: 1,
        reason: 'security',
        mode: 'security-stop',
      })
    expect((await withdraw(owner, resourceId)).ok).toBe(true)

    drop = { path: /\/withdrawals$/, how: 'network' }
    await earlier.syncTeam(server.instanceId, teamId)
    const { resources } = earlier.snapshot().byTeamId[teamId]!
    expect(resources.map((r) => r.active)).toEqual([false, false])
    const other = resources.find((r) => r.resourceId !== resourceId)!.resourceId
    expect(
      await earlier.publishResourceVersion({
        teamId,
        scope: 'team',
        resourceId,
        kind: 'skill',
        name: 'Review',
        body: 'New',
      }),
    ).toMatchObject({ ok: false, message: 'version_conflict' })
    expect(await withdraw(earlier, other)).toEqual({ ok: false, code: 'network' })

    drop = null
    await earlier.syncTeam(server.instanceId, teamId)
    expect((await withdraw(earlier, other)).ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    expect(contentOf(owner, teamId).resources?.map((r) => r.withdrawn)).toEqual([
      'security-stop',
      'security-stop',
    ])
  })

  it('2 keeps the withdrawal of an older version when a newer one is withdrawn', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const teamId = await teamWithWithdrawal(owner)
    const { resourceId } = owner.snapshot().byTeamId[teamId]!.resources[0]!
    const shared = { teamId, scope: 'team', resourceId } as const
    await owner.publishResourceVersion({ ...shared, kind: 'skill', name: 'S', body: 'v2' })
    const withdrawn = await owner.withdrawResourceVersion({
      ...shared,
      resourceScope: 'team',
      version: 2,
      reason: 'security',
      mode: 'security-stop',
    })
    expect(withdrawn.ok).toBe(true)
    const list = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!.withdrawals.team!
    expect(list.entries.map((e) => [e.version, e.mode])).toEqual([
      [1, 'block-new'],
      [2, 'security-stop'],
    ])
  })

  it('2 keeps a paused team paused until its record was checked again', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId))
    writeFileSync(join(teamDir(ownerDir, ownerId, teamId), 'state.json'), '{"version":1,"team')
    drop = { path: /.*/, how: 'network' }
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    const paused = { level: 'locked', reasonCode: 'state_damaged' }
    expect(summaryOf(restarted, teamId)?.lockState).toMatchObject(paused)
    expect(await restarted.resyncScope(teamId)).toMatchObject({ ok: false, code: 'network' })
    expect(summaryOf(restarted, teamId)?.lockState).toMatchObject(paused)
    drop = null
    expect((await restarted.resyncScope(teamId)).ok).toBe(true)
    expect(summaryOf(restarted, teamId)?.lockState.level).toBe('none')
  })

  it('2 goes on when the server has changed its receipt key as planned', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const joining = makeManager(secondDevDir, ownerId)
    server.changeReceiptKey()
    expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect((await joining.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    for (const manager of [owner, member, joining]) {
      const { summary, projects } = manager.snapshot().byTeamId[teamId]!
      expect(summary).toMatchObject({ connection: 'online', lockState: { level: 'none' } })
      expect(projects.filter((p) => p.lockState.level !== 'none')).toEqual([])
    }
  })

  it('2 creates and joins a team with the receipt key that the server has now', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    server.changeReceiptKey()
    const { teamId } = await bootstrapTeam(owner)
    const invite = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!invite.ok) throw new Error('invite failed')
    expect((await member.joinAndEnrollFromInvite(invite.data.nativeLink!)).ok).toBe(true)
  })

  it('2 raises no alarm over a receipt while it cannot ask for the key again', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const earlier = earlierCopy()
    server.changeReceiptKey()
    await owner.rotateScopeKeys(teamId)
    drop = { path: /\/api\/v1\/instance$/, how: 'network' }
    expect(await earlier.syncTeam(server.instanceId, teamId)).toEqual({
      ok: false,
      code: 'network',
    })
    expect(summaryOf(earlier, teamId)).toMatchObject({
      connection: 'offline',
      chainSeq: 0,
      lockState: { level: 'none' },
    })
    drop = null
    await earlier.syncTeam(server.instanceId, teamId)
    expect(summaryOf(earlier, teamId)).toMatchObject({ connection: 'online', chainSeq: 1 })
  })

  it('2 answers an action that needs a receipt key while it cannot ask for that', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId))
    const restarted = makeManager(ownerDir, ownerId, { omitReceiptPk: true })
    drop = { path: /\/api\/v1\/instance$/, how: 'network' }
    await restarted.syncAllTeams()
    const offline = { ok: false, code: 'network' }
    expect(await restarted.createInvite({ teamId, targetAccountId: memberId })).toEqual(offline)
    expect(await restarted.startSasChallenge(teamId, generateUuidV4())).toEqual(offline)
  })

  /** A computer that paused the team or the project when one answer with its record was wrong. */
  async function alarmed(which: 'team' | 'project') {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const earlier = earlierCopy()
    await earlier.syncTeam(server.instanceId, teamId)
    const shown = contentOf(earlier, teamId)
    const team = server.teams.get(teamId)!
    const chain = which === 'team' ? team : team.projects.get(projectId)!
    const scope = which === 'team' ? null : projectId
    expect((await owner.rotateScopeKeys(teamId, scope)).ok).toBe(true)
    const last = chain.commits.at(-1)!
    const { receipt } = last
    last.receipt = chain.commits[0]!.receipt
    await earlier.syncTeam(server.instanceId, teamId)
    last.receipt = receipt
    const lockOf = (manager: TeamManager) => {
      const { summary, projects } = manager.snapshot().byTeamId[teamId]!
      return which === 'team' ? summary.lockState : projects[0]!.lockState
    }
    expect(lockOf(earlier)).toMatchObject({ level: 'alarm', reasonCode: 'invalid_receipt' })
    return { earlier, teamId, projectId, scope, chain, shown, lockOf }
  }

  it.each(['team', 'project'] as const)(
    '2 has the server record an alarm of a %s once, by its reason, its place and the last good head',
    async (which) => {
      const { earlier, teamId, projectId, scope, chain, lockOf } = await alarmed(which)
      const { seq, hash } = chain.commits.at(-2)!
      const place = which === 'project' ? { projectId } : {}
      const alarm = { reasonCode: 'invalid_receipt', ...place, seq, hash }
      await vi.waitFor(() => expect(server.alarms).toEqual([alarm]))

      const last = chain.commits.at(-1)!
      const { receipt } = last
      last.receipt = chain.commits[0]!.receipt
      const restarted = makeManager(secondDevDir, ownerId)
      for (const manager of [earlier, restarted]) {
        await manager.syncTeam(server.instanceId, teamId)
        await manager.resyncScope(teamId, scope ?? undefined)
        expect(lockOf(manager).level).toBe('alarm')
      }
      expect(server.alarms).toHaveLength(1)

      // One that comes up after the first was over is another one.
      last.receipt = receipt
      expect((await earlier.resyncScope(teamId, scope ?? undefined)).ok).toBe(true)
      last.receipt = chain.commits[0]!.receipt
      const fresh = { ...last, seq: last.seq + 1 }
      last.receipt = receipt
      chain.commits.push(fresh)
      await earlier.syncTeam(server.instanceId, teamId)
      expect(lockOf(earlier).level).toBe('alarm')
      await vi.waitFor(() => expect(server.alarms).toHaveLength(2))
      expect(server.alarms[1]).toMatchObject({ ...place, seq: last.seq, hash: last.hash })
    },
  )

  it.each([
    ['refuses to record it', { status: 403, body: '{"error":"forbidden"}' }],
    ['has had too many of them', { status: 429, body: '{"error":"rate_limited","retryAfter":1}' }],
    ['cannot be reached for it', 'network'],
  ] as const)('2 locks and warns just the same when the server %s', async (_, how) => {
    const path = /\/security-alarms$/
    drop = { path, how }
    const { earlier, teamId } = await alarmed('team')
    const asked = () => sent.filter((request) => path.test(request)).length
    await vi.waitFor(() => expect(asked()).toBe(1))
    expect(summaryOf(earlier, teamId)?.lockState).toMatchObject({
      ...{ level: 'alarm', reasonCode: 'invalid_receipt' },
      message: expect.any(String),
    })
    await earlier.syncTeam(server.instanceId, teamId)
    const restarted = makeManager(secondDevDir, ownerId)
    await restarted.syncTeam(server.instanceId, teamId)
    expect(summaryOf(restarted, teamId)?.lockState.level).toBe('alarm')
    expect(asked()).toBe(1)
  })

  it('2 locks and warns before the server has answered for an alarm', async () => {
    between = async (path, forward) =>
      path.endsWith('/security-alarms') ? new Promise(() => {}) : forward()
    const { earlier, teamId } = await alarmed('team')
    expect(sent.filter((request) => request.endsWith('/security-alarms'))).toHaveLength(1)
    expect(summaryOf(earlier, teamId)?.lockState.level).toBe('alarm')
  })

  it.each(['team', 'project'] as const)(
    '2 ends the alarm of a %s only once all of it was checked again',
    async (which) => {
      const { earlier, teamId, scope, shown, lockOf } = await alarmed(which)
      const task = {
        id: generateUuidV4(),
        reason: 'wrap_limit',
        createdAt: new Date().toISOString(),
      }
      server.teams.get(teamId)!.rekeyTasks.push(scope ? { ...task, projectId: scope } : task)
      const isPaused = async () => {
        expect(lockOf(earlier).level).toBe('alarm')
        const restarted = makeManager(secondDevDir, ownerId)
        access = 'signed-out'
        await restarted.syncAllTeams()
        access = 'open'
        expect(lockOf(restarted).level).toBe('alarm')
        expect(sent.filter((line) => line.startsWith('POST'))).toEqual([])
      }
      sent = []
      await earlier.syncTeam(server.instanceId, teamId)
      await isPaused()
      drop = { path: /\/resources$/, how: 'network' }
      expect(await earlier.resyncScope(teamId, scope)).toMatchObject({ ok: false, code: 'network' })
      await isPaused()
      drop = null
      expect(await earlier.resyncScope(teamId, scope)).toEqual({ ok: true, data: undefined })
      expect(lockOf(earlier).level).toBe('none')
      expect(contentOf(earlier, teamId)).toEqual(shown)
      // New keys were due all along, and are only made now that the record can be trusted.
      const appended = `POST /api/v1/teams/${teamId}/${scope ? `projects/${scope}/` : ''}chain`
      expect(sent.filter((line) => line.startsWith('POST'))).toEqual([appended])
    },
  )

  it.each([
    ['team', 'is shorter than before'],
    ['team', 'ends in another commit'],
    ['team', 'has a receipt from a key it does not name'],
    ['team', 'lacks a list that it once had'],
    ['project', 'is shorter than before'],
    ['project', 'ends in another commit'],
    ['project', 'has a receipt from a key it does not name'],
    ['project', 'lacks a list that it once had'],
  ] as const)('2 keeps the alarm of a %s when its record on the server %s', async (which, how) => {
    const { earlier, teamId, scope, chain, lockOf } = await alarmed(which)
    if (how === 'has a receipt from a key it does not name') {
      chain.commits.at(-1)!.receipt = chain.commits[0]!.receipt
    } else if (how === 'lacks a list that it once had') {
      const list = which === 'team' ? /[^/]{36}\/withdrawals$/ : /\/activations$/
      drop = { path: list, how: { status: 404, body: '{"error":"not_found"}' } }
    } else {
      // This computer has the last commit by now, and the server goes back behind it.
      await earlier.syncTeam(server.instanceId, teamId)
      const last = chain.commits.pop()!
      if (how === 'ends in another commit') {
        chain.commits.push({ ...last, hash: chain.commits[0]!.hash })
      }
    }
    expect(await earlier.resyncScope(teamId, scope)).toEqual({ ok: false, code: 'scope_locked' })
    expect(lockOf(earlier).level).toBe('alarm')
    const restarted = makeManager(secondDevDir, ownerId)
    await restarted.syncAllTeams()
    expect(lockOf(restarted).level).toBe('alarm')
  })

  it.each(['team', 'project'] as const)(
    '2 keeps an alarm of a %s that comes up while an earlier one is checked again',
    async (which) => {
      const { earlier, teamId, scope, lockOf } = await alarmed(which)
      const list = which === 'team' ? /[^/]{36}\/withdrawals$/ : /\/activations$/
      between = async (pathname, forward) => {
        if (!list.test(pathname)) return forward()
        between = null
        return Response.json({ error: 'not_found' }, { status: 404 })
      }
      expect(await earlier.resyncScope(teamId, scope)).toEqual({ ok: false, code: 'scope_locked' })
      expect(lockOf(earlier)).toMatchObject({ level: 'alarm', reasonCode: 'invalid_object' })
      expect(await earlier.resyncScope(teamId, scope)).toEqual({ ok: true, data: undefined })
    },
  )

  it.each(['team', 'project'] as const)(
    '2 waits when the %s record that came is behind the other',
    async (which) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      await addMember(owner, teamId, memberDir, memberId)
      const earlier = earlierCopy()
      const team = server.teams.get(teamId)!
      const route = `/api/v1/teams/${teamId}`
      const late =
        which === 'team'
          ? outdated(team, `${route}/chain/from/`)
          : outdated(team.projects.get(projectId)!, `${route}/projects/${projectId}/chain/from/`)
      // Each record goes on, and then the other one refers to where it is.
      await owner.rotateScopeKeys(teamId)
      await owner.rotateScopeKeys(teamId, projectId)
      await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })

      between = late
      await earlier.syncTeam(server.instanceId, teamId)
      const behind = earlier.snapshot().byTeamId[teamId]!
      expect(behind.summary).toMatchObject({ connection: 'partial', lockState: { level: 'none' } })
      expect(behind.projects[0]).toMatchObject({
        name: 'Checkout',
        writesPaused: true,
        lockState: { level: 'none' },
      })
      between = null
      await earlier.syncTeam(server.instanceId, teamId)
      const current = earlier.snapshot().byTeamId[teamId]!
      expect(current.summary.connection).toBe('online')
      expect(current.projects[0]).toMatchObject({ name: 'Checkout', writesPaused: false })
    },
  )

  it('2 raises no alarm when access ends while the team is being read', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const teamId = await teamWithWithdrawal(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    expect(summaryOf(member, teamId)?.connection).toBe('online')
    between = (path, forward) => {
      if (path.endsWith('/withdrawals')) {
        server.teams.get(teamId)!.members.get(memberId)!.status = 'suspended'
      }
      return forward()
    }
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)).toMatchObject({
      connection: 'partial',
      lockState: { level: 'none' },
    })
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')
  })

  it('2 asks once more when a single answer holds an older version', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const teamId = await teamWithWithdrawal(owner)
    const { resourceId } = owner.snapshot().byTeamId[teamId]!.resources[0]!
    const version = { teamId, scope: 'team', resourceId, kind: 'skill', name: 'S' } as const
    await owner.publishResourceVersion({ ...version, body: 'v2' })
    let answers = 0
    between = (path, forward) => {
      if (path.endsWith(`/resources/${resourceId}`)) answers++
      server.rollbackResourceVersion = answers === 1 ? { resourceId, version: 1 } : null
      return forward()
    }
    await owner.syncTeam(server.instanceId, teamId)
    expect(answers).toBe(2)
    expect(summaryOf(owner, teamId)?.lockState.level).toBe('none')
    expect(contentOf(owner, teamId).resources?.[0]?.version).toBe(2)
  })

  it('refuses new content in a project that a removed member has let someone into', async () => {
    const thirdId = generateUuidV4()
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const created = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
    if (!created.ok) throw new Error('create failed')
    const { projectId } = created.data
    const prompt = { teamId, scope: 'project', projectId, kind: 'prompt', name: 'P' } as const
    const first = await owner.publishResourceVersion({ ...prompt, body: 'one' })
    if (!first.ok) throw new Error('publish failed')
    await addMember(owner, teamId, memberDir, memberId)
    await addMember(owner, teamId, secondDevDir, thirdId)
    await owner.setProjectMemberRole({ teamId, projectId, accountId: memberId, role: 'lead' })

    const team = server.teams.get(teamId)!
    const project = team.projects.get(projectId)!
    const teamState = team.state
    const signer = signingDevice((await secretsOf(memberDir, memberId, teamId))!.device!)
    drop = { path: /\/projects\/[^/]+\/chain$/, how: 'network' }
    await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })
    drop = null
    const grant = { projectState: project.state, teamState, signer, accountId: thirdId } as const
    const forged = await buildProjectMemberGrantOrRoleCommit({ ...grant, role: 'member' })
    force(project, forged, teamId, projectId)

    await owner.syncTeam(server.instanceId, teamId)
    const shown = owner.snapshot().byTeamId[teamId]!.projects[0]!
    expect(shown).toMatchObject({ writesPaused: true, lockState: { level: 'none' } })
    expect(shown.members.find((m) => m.accountId === thirdId)?.blocked).toBe(true)
    const refused = { ok: false, code: 'scope_locked' }
    expect(await owner.publishResourceVersion({ ...prompt, body: 'two' })).toEqual(refused)
    const { resourceId, version, digestHex } = first.data
    const entries = [{ resourceId, scope: 'project' as const, version, digestHex }]
    expect(await owner.activateProjectResources({ teamId, projectId, entries })).toEqual(refused)
    const repo = {
      teamId,
      projectId,
      hostType: 'gitlab',
      remoteUrl: 'git@git.shanque.example:pay/app.git',
      defaultBranch: 'main',
      displayName: 'pay/app',
    } as const
    expect(await owner.registerProjectRepo(repo)).toEqual(refused)
    // Taking something back never waits, and removing who was let in ends the pause.
    const withdrawn = await owner.withdrawResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      resourceId,
      resourceScope: 'project',
      version,
      reason: 'security',
      mode: 'security-stop',
    })
    expect(withdrawn.ok).toBe(true)
    expect((await owner.removeProjectMember(teamId, projectId, thirdId)).ok).toBe(true)
    expect((await owner.publishResourceVersion({ ...prompt, body: 'two' })).ok).toBe(true)
  })

  async function startedCheck(owner: TeamManager, member: TeamManager) {
    const { teamId } = await bootstrapTeam(owner)
    const invite = await owner.createInvite({ teamId })
    if (!invite.ok) throw new Error('invite failed')
    await member.joinAndEnrollFromInvite(invite.data.webLink)
    await owner.syncTeam(server.instanceId, teamId)
    const { requestId } = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    await owner.startSasChallenge(teamId, requestId)
    await member.syncTeam(server.instanceId, teamId)
    const { approverDeviceId } =
      member.snapshot().byTeamId[teamId]!.myPendingEnrollment!.challenges[0]!
    return { teamId, requestId, approverDeviceId }
  }

  it('3 does not pause the team when I paste the code of my other device', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const first = await askingComputer(teamId, secondDevDir)
    const second = await askingComputer(teamId, memberDir)
    await owner.syncTeam(server.instanceId, teamId)
    const { requestId } = first.snapshot().byTeamId[teamId]!.myPendingEnrollment!
    expect((await readCode(owner, teamId, second, requestId)).ok).toBe(false)
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('none')
    expect(await readCode(owner, teamId, first)).toEqual({ ok: true, data: undefined })
  })

  it('reports a first mistyped group before a busy request read and still checks a correction online', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error(shown.code)
    await owner.syncTeam(server.instanceId, teamId)
    const right = shown.data.safetyCode.split(' ')
    const wrong = [...right]
    wrong[0] = right[0] === '11111' ? '22222' : '11111'
    const submit = (confirmedSafetyCodeGroups: string[]) =>
      owner.act(teamId, () =>
        owner.approveDeviceRequest({
          teamId,
          requestId,
          method: 'admin-sas',
          confirmedSafetyCodeGroups,
        }),
      )
    drop = {
      path: new RegExp(requestId + '$'),
      how: { status: 503, body: '{"error":"service_unavailable"}' },
    }
    sent.length = 0
    expect(await submit(wrong)).toMatchObject({ ok: false, code: 'sas_mismatch' })
    expect(sent).toEqual([])
    expect(await submit(right)).toMatchObject({ ok: false, code: 'service' })
    expect(server.confirmOpenInviteCalls).toBe(0)
    drop = null
    expect((await submit(right)).ok).toBe(true)
  })

  it('drops just the withdrawn request on submission without reloading the team', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error(shown.code)
    const other = await askingComputer(teamId)
    const keep = pendingOf(other, teamId)!.requestId
    await owner.syncTeam(server.instanceId, teamId)
    const detail = () => owner.snapshot().byTeamId[teamId]!
    const right = shown.data.safetyCode.split(' ')
    const wrong = [...right]
    wrong[0] = right[0] === '11111' ? '22222' : '11111'
    const submit = (confirmedSafetyCodeGroups: string[]) =>
      owner.act(teamId, () =>
        owner.approveDeviceRequest({
          teamId,
          requestId,
          method: 'admin-sas',
          confirmedSafetyCodeGroups,
        }),
      )
    server.teams.get(teamId)!.requests.delete(requestId)
    expect(await submit(wrong)).toMatchObject({ ok: false, code: 'sas_mismatch' })
    expect(detail().enrollmentRequests).toHaveLength(2)
    drop = { path: new RegExp(requestId + '$'), how: 'network' }
    expect(await submit(right)).toMatchObject({ ok: false, code: 'network' })
    expect(detail().enrollmentRequests).toHaveLength(2)
    drop = null
    sent.length = 0
    expect(await submit(right)).toMatchObject({ ok: false, code: 'request_expired' })
    expect(sent).toEqual(['GET /api/v1/teams/' + teamId + '/devices/requests/' + requestId])
    expect(detail().enrollmentRequests.map((r) => r.requestId)).toEqual([keep])
    expect(detail().summary.pendingApprovalsCount).toBe(1)
  })

  it('starts an approval without rereading the team library', { timeout: 120_000 }, async () => {
    const waits: number[] = []
    let remaining = 120
    const owner = makeManager(ownerDir, ownerId, {
      wait: async (ms) => {
        waits.push(ms)
        remaining = 120
        clock += ms
      },
    })
    const { teamId } = await bootstrapTeam(owner)
    const team = server.teams.get(teamId)!
    for (let i = 1; i < 20; i++) {
      const accountId = generateUuidV4()
      team.members.set(accountId, { accountId, role: 'member', status: 'active' })
    }
    for (let i = 0; i < 20; i++) {
      const made = await owner.createProject({
        teamId,
        name: 'Project ' + i,
        enableProjectRecovery: false,
      })
      if (!made.ok) throw new Error(made.code)
    }
    // Seed the library without refreshing the entire team after every publication.
    const snapshot = owner.snapshot().byTeamId[teamId]!
    const skip = vi.spyOn(owner, 'syncTeam').mockResolvedValue({ ok: true, data: snapshot })
    try {
      for (const projectId of team.projects.keys()) {
        for (let i = 0; i < 10; i++) {
          const published = await owner.publishResourceVersion({
            teamId,
            projectId,
            scope: 'project',
            kind: 'prompt',
            name: 'Check ' + i,
            body: 'Verify the release.',
          })
          if (!published.ok) throw new Error(published.code)
        }
      }
    } finally {
      skip.mockRestore()
    }
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.resources).toHaveLength(200)
    expect(owner.snapshot().byTeamId[teamId]!.members).toHaveLength(20)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    const newWindow = () => {
      sent.length = 0
      waits.length = 0
      remaining = 120
      between = async (_path, forward) => {
        if (remaining-- > 0) return forward()
        return Response.json({ error: 'rate_limited', retryAfter: 60 }, { status: 429 })
      }
    }
    newWindow()
    expect((await owner.syncTeam(server.instanceId, teamId)).ok).toBe(true)
    expect(waits.every((ms) => ms === 60_000)).toBe(true)
    newWindow()
    const start = await owner.startSasChallenge(teamId, requestId)
    if (!start.ok) throw new Error(start.code)
    expect(sent).toEqual([
      'GET /api/v1/teams/' + teamId + '/devices/requests/' + requestId,
      'POST /api/v1/teams/' + teamId + '/devices/requests/' + requestId + '/sas',
    ])
    expect(waits).toEqual([])
    const card = () => owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    expect(card()).toMatchObject({
      approverChallengeSent: true,
      checkExpiresAt: start.data.expiresAt,
    })
    between = null
    await second.syncTeam(server.instanceId, teamId)
    const check = pendingOf(second, teamId)!.challenges[0]!
    const shown = await second.lockAndRevealSas(teamId, check.approverDeviceId)
    if (!shown.ok) throw new Error(shown.code)
    const confirmedSafetyCodeGroups = shown.data.safetyCode.split(' ')
    newWindow()
    const result = await owner.approveDeviceRequest({
      teamId,
      requestId,
      method: 'own-sas',
      confirmedSafetyCodeGroups,
    })
    expect(result.ok).toBe(true)
    expect(sent.findIndex((path) => path.endsWith('/approve'))).toBe(2)
    expect(card()).toBeUndefined()
  })

  it('4 does not call a timed out check a mismatch', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error('reveal failed')
    clock = 11 * 60_000
    const result = await owner.approveDeviceRequest({
      teamId,
      requestId,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
    })
    expect(result).toEqual({ ok: false, code: 'sas_expired' })
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]?.checkTimedOut).toBe(true)
    // The server takes one check of a request from each computer, so it cannot start over.
    expect(await owner.startSasChallenge(teamId, requestId)).toEqual(result)

    await member.syncTeam(server.instanceId, teamId)
    const pendingOf = () => member.snapshot().byTeamId[teamId]!.myPendingEnrollment
    expect(pendingOf()).toMatchObject({ requestId, sasTimedOut: true })
    const again = await member.startOwnDeviceEnrollment(teamId, server.instanceId)
    if (!again.ok) throw new Error('request failed')
    expect(again.data.requestId).not.toBe(requestId)
    expect(pendingOf()).toMatchObject({ sasTimedOut: false, lockedApproverDeviceId: null })

    // The new request can be checked to the end.
    const next = again.data.requestId
    expect((await owner.startSasChallenge(teamId, next)).ok).toBe(true)
    const code = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!code.ok) throw new Error('reveal failed')
    const approved = await owner.approveDeviceRequest({
      teamId,
      requestId: next,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: code.data.safetyCode.split(' '),
    })
    expect(approved.ok).toBe(true)
  })

  it.each([
    ['without a check', 'invalid_signature'],
    ['signed by another computer than the one checked', 'invalid_signature'],
    ['into a team with other recovery than the invite showed', 'preview_mismatch'],
  ])('4 refuses an approval by safety code %s', async (how, reasonCode) => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const team = server.teams.get(teamId)!
    let signer = signingDevice((await secretsOf(ownerDir, ownerId, teamId))!.device!)
    if (how !== 'without a check') {
      expect((await member.lockAndRevealSas(teamId, approverDeviceId)).ok).toBe(true)
    }
    if (reasonCode === 'preview_mismatch') {
      const secrets = (await secretsOf(memberDir, memberId, teamId))!
      secrets.pendingEnrollment!.method4Preview!.recovery = 'company'
      await writeTeamSecrets(memberDir, STORAGE_KEY, memberId, teamId, fakeCipher(), secrets)
    } else if (how !== 'without a check') {
      const newDevice = generateDevice()
      const added = buildTeamAddOwnDeviceCommit({
        state: team.state,
        signer,
        accountId: ownerId,
        newDevice,
        newDeviceKind: 1,
        method: 1,
        requestId: generateUuidV4(),
      })
      force(team, added, teamId)
      signer = newDevice
    }
    const asked = (await secretsOf(memberDir, memberId, teamId))!.pendingEnrollment!
    const approval = await buildTeamAddMemberAndDeviceCommit({
      state: team.state,
      signer,
      memberAccountId: memberId,
      memberDevice: { sign: fromBase64(asked.signB64), kem: fromBase64(asked.kemB64) },
      memberDeviceKind: 1,
      method: 4,
      requestId,
    })
    force(team, approval, teamId)
    team.members.set(memberId, { accountId: memberId, role: 'member', status: 'active' })
    await member.syncTeam(server.instanceId, teamId)
    // The recovery is looked at once the user has confirmed the code.
    if (reasonCode === 'preview_mismatch') await member.answerSafetyCode(teamId, requestId, true)
    expect(summaryOf(member, teamId)?.lockState).toMatchObject({ level: 'alarm', reasonCode })
    expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
    const { seq, hash } = team.commits.at(-1)!
    const recorded = reasonCode.endsWith('_mismatch') ? 'chain_conflict' : reasonCode
    await vi.waitFor(() => expect(server.alarms).toEqual([{ reasonCode: recorded, seq, hash }]))
  })

  it('lets a company recover a team only when the owner has the fingerprint of its key', async () => {
    const newKey = () => {
      const { sign, kem } = generateDevice()
      const named = fingerprint({ sign, kem })
      return { signPk: toBase64(sign), kemPk: toBase64(kem), fingerprint: named }
    }
    const [real, other] = [newKey(), newKey()]
    server.companyRecovery = { recovery: 'company-optional', companyRecoveryKey: real }
    const owner = makeManager(ownerDir, ownerId)
    const confirmed = await newCode(owner)
    const create = (verifiedCompanyFingerprint?: string) =>
      owner.createTeam({
        instanceId: server.instanceId,
        name: 'Shanque Mobile',
        recoveryMode: 'company',
        recoveryDraftToken: confirmed.recoveryDraftToken,
        confirmedGroups: confirmed.confirmedGroups,
        verifiedCompanyFingerprint,
      })
    for (const wrong of [undefined, '', '12345', other.fingerprint, `${real.fingerprint} 1`]) {
      expect(await create(wrong)).toMatchObject({ ok: false, code: 'invalid_code' })
    }
    expect(server.teams.size).toBe(0)
    // As IT may write it in a ticket.
    const created = await create(`Fingerprint: ${real.fingerprint.replaceAll(' ', '-')}.`)
    if (!created.ok) throw new Error(created.code)
    const { devices } = server.teams.get(created.data.teamId)!.state
    const company = [...devices.values()].filter((device) => device.kind === 5)
    expect(company.map(({ sign, kem }) => fingerprint({ sign, kem }))).toEqual([real.fingerprint])
  })

  it('4 lets someone from an open invite into no project that the approver was not shown', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const made = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!made.ok || !shown.ok) throw new Error('setup failed')
    await owner.syncTeam(server.instanceId, teamId)
    const { projectId } = made.data
    const card = () => owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    const approve = (seen: string | null) =>
      owner.approveDeviceRequest({
        teamId,
        requestId,
        method: 'admin-sas',
        projectId: seen,
        confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
      })
    expect(card().projectId).toBeNull()
    // Now the server says that the invite was for a project, which nobody chose on any computer.
    const team = server.teams.get(teamId)!
    for (const invite of team.invites.values()) invite.projectId = projectId
    expect(await approve(null)).toEqual({ ok: false, code: 'project_changed' })
    expect(team.state.members.size).toBe(1)
    expect(card().projectId).toBe(projectId)
    expect((await approve(projectId)).ok).toBe(true)
    expect(team.projects.get(projectId)!.state.members.size).toBe(2)
  })

  it('4 lets someone from a personal invite into the project that this computer kept', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId } = await bootstrapTeam(owner)
    const [web, pay] = await Promise.all(
      ['Web', 'Pay'].map((name) =>
        owner.act(teamId, () =>
          owner.createProject({ teamId, name, enableProjectRecovery: false }),
        ),
      ),
    )
    if (!web?.ok || !pay?.ok) throw new Error('create failed')
    const { projectId } = web.data
    const invite = await owner.createInvite({ teamId, targetAccountId: memberId, projectId })
    if (!invite.ok) throw new Error('invite failed')
    const joined = await member.joinAndEnrollFromInvite(invite.data.nativeLink!)
    if (!joined.ok || !joined.data.requestId) throw new Error('join failed')
    // The server names another project for it, and an open invite that never was.
    const team = server.teams.get(teamId)!
    const [real] = [...team.invites.values()]
    real!.projectId = pay.data.projectId
    const id = generateUuidV4()
    team.invites.set(id, { ...real!, id, accountId: null, claimedBy: memberId, confirmed: false })
    await owner.syncTeam(server.instanceId, teamId)
    const [card] = owner.snapshot().byTeamId[teamId]!.enrollmentRequests
    expect(card!.projectId).toBe(projectId)
    const { requestId } = joined.data
    const approval = { teamId, requestId, method: 'invite-link', projectId } as const
    expect((await owner.approveDeviceRequest(approval)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.projects.map((p) => p.name)).toEqual(['Web'])
  })

  it.each(['sender', 'other computer', 'sender with another unaccepted invite'])(
    'lets a lead add only the accepted project after a repeat request approved by the %s',
    async (where) => {
      const owner = makeManager(ownerDir, ownerId)
      const member = makeManager(memberDir, memberId)
      const { teamId } = await bootstrapTeam(owner)
      const made = await owner.createProject({
        teamId,
        name: 'Lagoon',
        enableProjectRecovery: false,
      })
      if (!made.ok) throw new Error(made.code)
      const { projectId } = made.data
      const prompt = await owner.publishResourceVersion({
        teamId,
        projectId,
        scope: 'project',
        kind: 'prompt',
        name: 'Checklist',
        body: 'Review changes.',
      })
      if (!prompt.ok) throw new Error(prompt.code)
      const active = await owner.activateProjectResources({
        teamId,
        projectId,
        entries: [{ ...prompt.data, scope: 'project' }],
      })
      expect(active.ok).toBe(true)
      const approver = where === 'other computer' ? await askingComputer(teamId) : owner
      if (owner !== approver) {
        expect((await readCode(owner, teamId, approver)).ok).toBe(true)
        await approver.syncTeam(server.instanceId, teamId)
      }
      const invite = await owner.createInvite({ teamId, targetAccountId: memberId, projectId })
      if (!invite.ok) throw new Error(invite.code)
      let otherId: string | undefined
      if (where === 'sender with another unaccepted invite') {
        const other = await owner.createProject({
          teamId,
          name: 'Reef',
          enableProjectRecovery: false,
        })
        if (!other.ok) throw new Error(other.code)
        otherId = other.data.projectId
        expect(
          (await owner.createInvite({ teamId, projectId: otherId, targetAccountId: memberId })).ok,
        ).toBe(true)
      }
      const joined = await member.joinAndEnrollFromInvite(invite.data.nativeLink!)
      if (!joined.ok || !joined.data.requestId) throw new Error('join failed')
      const project = server.teams.get(teamId)!.projects.get(projectId)!
      expect(project.members.has(memberId)).toBe(true)
      clock += 49 * 3600_000
      await member.syncTeam(server.instanceId, teamId)
      const again = await member.startOwnDeviceEnrollment(teamId, server.instanceId)
      if (!again.ok) throw new Error(again.code)
      const { requestId } = again.data
      expect(requestId).not.toBe(joined.data.requestId)
      await approver.syncTeam(server.instanceId, teamId)
      const card = approver.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
      expect(card).toMatchObject({
        requestId,
        inviteId: null,
        projectId: null,
      })
      expect((await approver.startSasChallenge(teamId, requestId)).ok).toBe(true)
      await member.syncTeam(server.instanceId, teamId)
      const [check] = pendingOf(member, teamId)!.challenges
      const shown = await member.lockAndRevealSas(teamId, check!.approverDeviceId)
      if (!shown.ok) throw new Error(shown.code)
      const approved = await approver.approveDeviceRequest({
        teamId,
        requestId,
        method: 'admin-sas',
        projectId: card.projectId,
        confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
      })
      expect(approved.ok).toBe(true)
      expect((await member.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
      if (summaryOf(member, teamId)?.myDeviceStatus === 'needs-method4-confirm') {
        expect((await member.confirmMethod4Join(teamId, true)).ok).toBe(true)
      }
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
      expect(member.snapshot().byTeamId[teamId]!.projects.some((p) => p.myRole)).toBe(false)
      expect(member.snapshot().byTeamId[teamId]!.resources).toEqual([])
      if (owner !== approver) await owner.syncTeam(server.instanceId, teamId)
      const summary = (id: string) =>
        owner.snapshot().byTeamId[teamId]!.projects.find((p) => p.projectId === id)!
      expect(summary(projectId).pendingInvitees).toEqual([memberId])
      expect(summary(projectId).pendingInviteesUnread).toBeUndefined()
      const service = { status: 503, body: '{"error":"service_unavailable"}' }
      for (const path of [new RegExp(projectId + '/members$'), /\/projects$/]) {
        // Who was known to wait stays listed while the answer is missing.
        drop = { path, how: service }
        await owner.syncTeam(server.instanceId, teamId)
        expect(summary(projectId)).toMatchObject({
          pendingInvitees: [memberId],
          pendingInviteesUnread: true,
        })
      }
      drop = null
      await owner.syncTeam(server.instanceId, teamId)
      expect(summary(projectId).pendingInvitees).toEqual([memberId])
      expect(summary(projectId).pendingInviteesUnread).toBeUndefined()
      expect(summary(projectId).members.some((m) => m.accountId === memberId)).toBe(false)
      expect(project.members.has(memberId)).toBe(true)
      if (otherId) {
        expect(server.teams.get(teamId)!.projects.get(otherId)!.members.has(memberId)).toBe(false)
        expect(summary(otherId).pendingInvitees).toBeUndefined()
      }
      const grant = await owner.setProjectMemberRole({
        teamId,
        projectId,
        accountId: memberId,
        role: 'member',
      })
      expect(grant.ok).toBe(true)
      expect(summary(projectId).pendingInvitees).toBeUndefined()
      await member.syncTeam(server.instanceId, teamId)
      expect(member.snapshot().byTeamId[teamId]!.projects[0]?.name).toBe('Lagoon')
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { resource: { body: 'Review changes.' } },
      ])
    },
  )

  it('4 leaves no key behind when the user declines what the invite led to', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error('reveal failed')
    await owner.approveDeviceRequest({
      teamId,
      requestId,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
    })
    expect((await member.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('needs-method4-confirm')
    expect((await member.confirmMethod4Join(teamId, false)).ok).toBe(true)
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('pending-enroll')
    expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
  })

  it.each(['a refused approval', 'the user declined'] as const)(
    '4 takes only an approval by safety code after %s',
    async (how) => {
      const owner = makeManager(ownerDir, ownerId)
      const member = makeManager(memberDir, memberId)
      const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
      const team = server.teams.get(teamId)!
      const askedBy = async () => (await secretsOf(memberDir, memberId, teamId))!.pendingEnrollment!
      const first = await askedBy()
      const keysOf = (d: typeof first) => ({
        sign: fromBase64(d.signB64),
        kem: fromBase64(d.kemB64),
      })
      const check = async (request: string) => {
        const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
        if (!shown.ok) throw new Error('reveal failed')
        const confirmedSafetyCodeGroups = shown.data.safetyCode.split(' ')
        const approval = { teamId, requestId: request, method: 'admin-sas' } as const
        const done = await owner.approveDeviceRequest({ ...approval, confirmedSafetyCodeGroups })
        if (!done.ok) throw new Error(`approval failed: ${done.code}`)
        await member.answerSafetyCode(teamId, request, true)
      }
      if (how === 'the user declined') {
        await check(requestId)
        await member.confirmMethod4Join(teamId, false)
      } else {
        const unchecked = await buildTeamAddMemberAndDeviceCommit({
          state: team.state,
          signer: signingDevice((await secretsOf(ownerDir, ownerId, teamId))!.device!),
          memberAccountId: memberId,
          memberDevice: keysOf(first),
          memberDeviceKind: 1,
          method: 4,
          requestId,
        })
        force(team, unchecked, teamId)
        await member.syncTeam(server.instanceId, teamId)
        expect(summaryOf(member, teamId)?.lockState.level).toBe('alarm')
      }
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])

      // Whoever got into the record with the first request says that they have scanned the second.
      expect((await askAgain(member, teamId)).ok).toBe(true)
      expect(member.snapshot().byTeamId[teamId]!.myPendingEnrollment?.qrPayload).toBeNull()
      const next = await askedBy()
      const scanned = buildTeamAddOwnDeviceCommit({
        state: team.state,
        signer: signingDevice(first),
        accountId: memberId,
        newDevice: keysOf(next),
        newDeviceKind: 1,
        method: 1,
        requestId: next.requestId,
      })
      const before = { state: team.state, commits: [...team.commits] }
      force(team, scanned, teamId)
      await member.syncTeam(server.instanceId, teamId)
      expect(summaryOf(member, teamId)).toMatchObject({
        myDeviceStatus: 'pending-enroll',
        lockState: { level: 'alarm', reasonCode: 'invalid_signature' },
      })
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])

      // Nobody can scan it now, but the numbers let it in, once the user has seen what it joins.
      Object.assign(team, before)
      await owner.syncTeam(server.instanceId, teamId)
      expect((await owner.revokeDevice(teamId, first.deviceId)).ok).toBe(true)
      expect((await askAgain(member, teamId)).ok).toBe(true)
      const last = await askedBy()
      expect((await owner.startSasChallenge(teamId, last.requestId)).ok).toBe(true)
      await check(last.requestId)
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('needs-method4-confirm')
      expect((await member.confirmMethod4Join(teamId, true)).ok).toBe(true)
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
    },
  )

  it('4 takes no approval by a link that this computer never had', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const team = server.teams.get(teamId)!
    team.members.set(memberId, { accountId: memberId, role: 'member', status: 'active' })
    const member = makeManager(memberDir, memberId)
    const asked = await member.startOwnDeviceEnrollment(teamId, server.instanceId)
    if (!asked.ok) throw new Error('request failed')
    const { signB64, kemB64 } = (await secretsOf(memberDir, memberId, teamId))!.pendingEnrollment!
    const byLink = await buildTeamAddMemberAndDeviceCommit({
      state: team.state,
      signer: signingDevice((await secretsOf(ownerDir, ownerId, teamId))!.device!),
      memberAccountId: memberId,
      memberDevice: { sign: fromBase64(signB64), kem: fromBase64(kemB64) },
      memberDeviceKind: 1,
      method: 3,
      requestId: asked.data.requestId,
    })
    force(team, byLink, teamId)
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)?.lockState).toMatchObject({
      level: 'alarm',
      reasonCode: 'invalid_signature',
    })
    expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
  })

  it('4 does not drop what a complete invite names when the server calls it open', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const invite = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!invite.ok) throw new Error('invite failed')
    const member = makeManager(memberDir, memberId)
    const { fourPartCode, inviteId } = invite.data
    const preview = () => member.previewInviteWithChain(fourPartCode!, server.instanceId)
    expect(await preview()).toMatchObject({ ok: true, data: { method: 3, anchorVerified: true } })
    server.teams.get(teamId)!.invites.get(inviteId)!.accountId = null
    expect(await preview()).toEqual({ ok: false, code: 'anchor_mismatch' })
  })

  it('4 stops reading the record of an invite when a page brings nothing new', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const invite = await owner.createInvite({ teamId })
    if (!invite.ok) throw new Error('invite failed')
    const { commits } = server.teams.get(teamId)!
    let pages = 0
    between = async (path, forward) =>
      path.endsWith('/team-invites/chain')
        ? Response.json({ teamId, commits, hasMore: ++pages < 9 })
        : forward()
    const member = makeManager(memberDir, memberId)
    expect((await member.previewInviteWithChain(invite.data.webLink)).ok).toBe(true)
    expect(pages).toBe(2)
  })

  it('4 refuses an approval on a record without the entry that the invite named', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const invite = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!invite.ok) throw new Error('invite failed')
    const member = makeManager(memberDir, memberId)
    const joined = await member.joinAndEnrollFromInvite(invite.data.nativeLink!)
    if (!joined.ok) throw new Error('join failed')
    const secrets = (await secretsOf(memberDir, memberId, teamId))!
    secrets.pendingEnrollment!.inviteAnchor!.hashB64 = toBase64(randomBytes(32))
    await writeTeamSecrets(memberDir, STORAGE_KEY, memberId, teamId, fakeCipher(), secrets)

    await owner.syncTeam(server.instanceId, teamId)
    const requestId = joined.data.requestId!
    await owner.approveDeviceRequest({ teamId, requestId, method: 'invite-link' })
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)?.lockState).toMatchObject({
      level: 'alarm',
      reasonCode: 'anchor_mismatch',
    })
    expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
    // No key is left to protect, so asking again starts from a clean record.
    expect((await askAgain(member, teamId)).ok).toBe(true)
    expect(summaryOf(member, teamId)).toMatchObject({
      myDeviceStatus: 'waiting-approval',
      lockState: { level: 'none' },
    })
  })

  it('5 shows the numbers after the answer to /reveal got lost', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, approverDeviceId } = await startedCheck(owner, member)
    drop = { path: /\/reveal$/, how: 'lost' }
    await member.lockAndRevealSas(teamId, approverDeviceId)
    drop = null
    expect((await member.lockAndRevealSas(teamId, approverDeviceId)).ok).toBe(true)
  })

  it('5 finds a request approved since when asked to send another', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = makeManager(secondDevDir, ownerId)
    const asked = await second.startOwnDeviceEnrollment(teamId, server.instanceId)
    await readCode(owner, teamId, second)
    // This computer has not heard of the approval, and its keys are nowhere else.
    expect(await second.startOwnDeviceEnrollment(teamId, server.instanceId)).toEqual(asked)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    expect(server.teams.get(teamId)!.requests.size).toBe(1)
  })

  it('5 keeps a new request that is sent while a refresh is still reading', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId))
    const second = makeManager(secondDevDir, ownerId)
    await second.startOwnDeviceEnrollment(teamId, server.instanceId)
    let finish = () => {}
    let held: Promise<void> | null = new Promise((resolve) => (finish = resolve))
    between = async (path, forward) => {
      const wait = path.endsWith('/members') ? held : null
      if (wait) held = null
      await wait
      return forward()
    }
    const refresh = second.act(teamId, () => second.syncTeam(server.instanceId, teamId))
    const asked = second.act(teamId, () =>
      second.startOwnDeviceEnrollment(teamId, server.instanceId),
    )
    // Without a turn of its own, the new request would be through long before the refresh ends.
    await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 500))])
    finish()
    const [, sentAgain] = await Promise.all([refresh, asked])
    if (!sentAgain.ok) throw new Error('request failed')
    const saved = await secretsOf(secondDevDir, ownerId, teamId)
    expect(saved?.pendingEnrollment?.requestId).toBe(sentAgain.data.requestId)
  })

  it('5 still shows a request of its own while the server is away', async () => {
    const { teamId } = await bootstrapTeam(makeManager(ownerDir, ownerId))
    const second = makeManager(secondDevDir, ownerId)
    const asked = await second.startOwnDeviceEnrollment(teamId, server.instanceId)
    if (!asked.ok) throw new Error('request failed')
    drop = { path: /.*/, how: 'network' }
    const restarted = makeManager(secondDevDir, ownerId)
    await restarted.syncAllTeams()
    expect(restarted.snapshot().byTeamId[teamId]).toMatchObject({
      summary: { connection: 'offline', myDeviceStatus: 'waiting-approval' },
      myPendingEnrollment: { requestId: asked.data.requestId, expired: false },
    })
  })

  it('5 ends a request whose invite was taken back without calling it a removal', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId } = await startedCheck(owner, member)
    const [invite] = owner.snapshot().byTeamId[teamId]!.invites
    server.teams.get(teamId)!.invites.get(invite!.inviteId)!.revoked = true
    await member.syncAllTeams()
    expect(member.snapshot().byTeamId[teamId]).toMatchObject({
      summary: { myDeviceStatus: 'waiting-approval', lockState: { level: 'none' } },
      myPendingEnrollment: { expired: true },
    })
  })

  it('5 claims no invite on a computer that is in the team already', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const device = (await secretsOf(memberDir, memberId, teamId))!.device
    const invite = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!invite.ok) throw new Error('invite failed')
    expect(await member.joinAndEnrollFromInvite(invite.data.nativeLink!)).toEqual({
      ok: true,
      data: { teamId, status: 'active', requestId: null },
    })
    const team = server.teams.get(teamId)!
    expect(team.invites.get(invite.data.inviteId)?.claimedBy).toBeNull()
    expect(team.requests.size).toBe(1)
    expect((await secretsOf(memberDir, memberId, teamId))!.device).toEqual(device)
  })

  it.each(['lost response', 'failed save'])(
    'resumes owner recovery on restart after a %s without sending twice',
    async (failure) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
      const project = await owner.createProject({
        teamId,
        name: 'Pay',
        enableProjectRecovery: false,
      })
      if (!project.ok) throw new Error('create failed')
      const before = (await secretsOf(ownerDir, ownerId, teamId))!
      const {
        recoveryDraftToken: newRecoveryDraftToken,
        confirmedGroups,
        code,
      } = await newCode(owner)
      const input = { teamId, recoveryCode, newRecoveryDraftToken, confirmedGroups }
      const team = server.teams.get(teamId)!
      const path = `/api/v1/teams/${teamId}/chain`
      let staged: Awaited<ReturnType<typeof secretsOf>> | undefined
      const write = vi.spyOn(jsonFile, 'writeFileAtomic')
      between = async (url, forward) => {
        if (url !== path) return forward()
        staged = await secretsOf(ownerDir, ownerId, teamId)
        const response = await forward()
        drop = { path: /.*/, how: 'network' }
        if (failure === 'lost response') throw new TypeError('fetch failed')
        write.mockRejectedValueOnce(new Error('disk full'))
        return response
      }
      try {
        const submit = () => owner.act(teamId, () => owner.recoverTeamWithCode(input))
        const [first] = await Promise.all([submit(), submit()])
        expect(first.ok).toBe(false)
      } finally {
        write.mockRestore()
        between = null
        owner.stop()
      }
      expect(team.commits).toHaveLength(2)
      const saved = (await secretsOf(ownerDir, ownerId, teamId))!
      expect(saved).toMatchObject(before)
      expect(staged).toEqual(saved)
      const pending = saved.pendingRecovery!
      expect(pending).toBeDefined()
      expect(pending.seq).toBe(1)
      expect(pending.hashB64).toBe(team.commits[1]!.hash)
      for (const secret of [code, recoveryCode]) {
        expect(JSON.stringify(saved).includes(secret)).toBe(false)
        expect(said.some((line) => line.includes(secret))).toBe(false)
      }
      const offline = makeManager(ownerDir, ownerId)
      await offline.syncAllTeams()
      offline.stop()
      expect((await secretsOf(ownerDir, ownerId, teamId))?.device).toEqual(before.device)
      drop = null
      const restarted = makeManager(ownerDir, ownerId)
      await restarted.syncAllTeams()
      const after = (await secretsOf(ownerDir, ownerId, teamId))!
      expect(after.device).toEqual(pending.device)
      expect(after.device?.deviceId).not.toBe(before.device!.deviceId)
      expect(after.projectKeys).toEqual(before.projectKeys)
      expect(after.pendingRecovery).toBeUndefined()
      expect(summaryOf(restarted, teamId)?.myDeviceStatus).toBe('approved')
      expect(sent.filter((request) => request === `POST ${path}`)).toHaveLength(1)
    },
  )

  it('does not dispatch owner recovery if staging fails', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    const before = await secretsOf(ownerDir, ownerId, teamId)
    const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(owner)
    const write = vi
      .spyOn(jsonFile, 'writeFileAtomic')
      .mockRejectedValueOnce(new Error('disk full'))
    try {
      const result = await owner.recoverTeamWithCode({
        teamId,
        recoveryCode,
        newRecoveryDraftToken,
        confirmedGroups,
      })
      expect(result.ok).toBe(false)
    } finally {
      write.mockRestore()
    }
    expect(sent).not.toContain(`POST /api/v1/teams/${teamId}/chain`)
    expect(await secretsOf(ownerDir, ownerId, teamId)).toEqual(before)
  })

  it('resends the staged owner recovery after a missed post without replacing its identity', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    owner.stop()
    const fresh = makeManager(secondDevDir, ownerId)
    await fresh.syncAllTeams()
    const path = new RegExp('/teams/' + teamId + '/chain$')
    drop = { path, how: 'network' }
    said.length = 0
    const first = await recoverOn(fresh, teamId, recoveryCode)
    expect(first).toMatchObject({ ok: false, recoveryDraft: 'pending' })
    const pending = (await secretsOf(secondDevDir, ownerId, teamId))!.pendingRecovery!
    const original = said.find((line) => line.includes('"backfillEnvelopes"'))
    expect(original).toBeDefined()
    fresh.stop()
    drop = null
    sent.length = 0
    said.length = 0
    const restarted = makeManager(secondDevDir, ownerId)
    await restarted.syncAllTeams()
    const retry = { teamId, retryPending: pending.device.deviceId }
    const posts = () => sent.filter((s) => s.startsWith('POST') && path.test(s))
    expect(posts()).toHaveLength(0)
    expect(summaryOf(restarted, teamId)?.pendingRecoveryId).toBe(retry.retryPending)
    expect(pending.proposal).toBeDefined()
    expect(summaryOf(restarted, teamId)).toMatchObject({
      myRole: 'owner',
      connection: 'partial',
      myDeviceStatus: 'pending-enroll',
    })
    expect(
      (await restarted.recoverTeamWithCode({ teamId, retryPending: generateUuidV4() })).ok,
    ).toBe(false)
    expect(posts()).toHaveLength(0)
    const submit = () => restarted.act(teamId, () => restarted.recoverTeamWithCode(retry))
    const [result] = await Promise.all([submit(), submit()])
    expect(result.ok).toBe(true)
    expect(posts()).toHaveLength(1)
    expect(said).toContain(original)
    const saved = (await secretsOf(secondDevDir, ownerId, teamId))!
    expect(saved.pendingRecovery).toBeUndefined()
    expect(saved.device).toEqual(pending.device)
    expect(server.teams.get(teamId)!.commits).toHaveLength(2)
  })

  it('holds an uncertain recovery across a short read until another commit takes its place', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    const computer = earlierCopy()
    await computer.syncAllTeams()
    const before = await secretsOf(secondDevDir, ownerId, teamId)
    const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(computer)
    const input = { teamId, recoveryCode, newRecoveryDraftToken, confirmedGroups }
    drop = { path: /\/chain$/, how: { status: 200, body: '{}' } }
    expect((await computer.recoverTeamWithCode(input)).ok).toBe(false)
    const waiting = (await secretsOf(secondDevDir, ownerId, teamId))!
    expect(waiting).toMatchObject(before!)
    expect(waiting.pendingRecovery).toBeDefined()
    drop = null
    expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
    await computer.syncAllTeams()
    const current = (await secretsOf(secondDevDir, ownerId, teamId))!
    expect(current.pendingRecovery).toBeUndefined()
    expect(current.device).toEqual(before!.device)
    expect(current.teamKeys).toMatchObject(before!.teamKeys)
    expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe('approved')
  })

  it.each(['empty', 'seq', 'hash', 'epoch', 'receipt'])(
    'keeps the old device until a verified commit resolves an invalid recovery reply (%s)',
    async (fault) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
      const before = (await secretsOf(ownerDir, ownerId, teamId))!
      const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(owner)
      const team = server.teams.get(teamId)!
      between = async (path, forward) => {
        if (!path.endsWith('/chain')) return forward()
        const result = await forward()
        drop = { path: /\/chain\/from\//, how: 'network' }
        const body = (await result.json()) as Record<string, unknown>
        const wrong =
          fault === 'receipt'
            ? team.commits[0]!.receipt
            : fault === 'hash'
              ? team.commits[0]!.hash
              : 0
        return Response.json(fault === 'empty' ? {} : { ...body, [fault]: wrong })
      }
      const recovered = await owner.recoverTeamWithCode({
        teamId,
        recoveryCode,
        newRecoveryDraftToken,
        confirmedGroups,
      })
      expect(recovered.ok).toBe(false)
      const waiting = (await secretsOf(ownerDir, ownerId, teamId))!
      expect(waiting.device).toEqual(before.device)
      expect(waiting.pendingRecovery).toBeDefined()
      drop = null
      between = null
      await owner.syncAllTeams()
      const after = (await secretsOf(ownerDir, ownerId, teamId))!
      expect(after.device).toEqual(waiting.pendingRecovery!.device)
      expect(after.pendingRecovery).toBeUndefined()
    },
  )

  async function recoverOn(computer: TeamManager, teamId: string, recoveryCode: string) {
    const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(computer)
    return computer.recoverTeamWithCode({
      teamId,
      recoveryCode,
      newRecoveryDraftToken,
      confirmedGroups,
    })
  }

  it('anchors owner recovery to the devices actually revoked after a former signer left', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode } = await bootstrapTeam(owner)
    const made = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
    if (!made.ok) throw new Error('create failed')
    const member = await addMember(owner, teamId, memberDir, memberId)
    const second = await askingComputer(teamId)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    await second.syncAllTeams()
    const former = (await secretsOf(ownerDir, ownerId, teamId))!.device!.deviceId
    const current = (await secretsOf(secondDevDir, ownerId, teamId))!.device!.deviceId
    expect((await owner.revokeDevice(teamId, former)).ok).toBe(true)
    owner.stop()
    const left = await member.leave({
      teamId,
      instanceId: server.instanceId,
      myAccountId: memberId,
      projectId: null,
      confirmedEmptyProjects: [],
    })
    expect(left.ok).toBe(true)
    const team = server.teams.get(teamId)!
    team.rekeyTasks.push({
      id: generateUuidV4(),
      reason: 'member_removed',
      targetAccountId: memberId,
      createdAt: new Date().toISOString(),
    })
    // The owner has no signing device here. Only the retired computer ever signed this project.
    second.stop()
    const fresh = makeManager(memberDir, ownerId)
    await fresh.syncAllTeams()
    const project = team.projects.get(made.data.projectId)!
    const signers = new Set(
      project.commits.map((c) => bytesToUuid(parseCommit(fromBase64(c.body)).signer)),
    )
    expect([...signers]).toEqual([former])
    const before = team.commits.length
    const path = `/api/v1/teams/${teamId}/chain`
    let query: { deviceIds?: string[]; accountIds?: string[] } | undefined
    between = async (url, forward) => {
      if (url === `${path}/anchors`) {
        const targets = JSON.parse(said.at(-1)!) as NonNullable<typeof query>
        query = targets
        // Account lookup includes every former signer, device lookup only the named signers.
        if (
          targets.accountIds?.includes(ownerId) ||
          targets.deviceIds?.some((d) => signers.has(d))
        ) {
          return forward()
        }
        return Response.json({ anchors: [] })
      }
      if (url === path) {
        const proposal = parseCommit(fromBase64(JSON.parse(said.at(-1)!).commit.body))
        const revoked = proposal.ops.flatMap((op) =>
          op.code === 7 ? [bytesToUuid(op.target)] : [],
        )
        if (proposal.anchors.length !== Number(revoked.some((d) => signers.has(d)))) {
          return Response.json({ error: 'chain_conflict' }, { status: 409 })
        }
        between = null
      }
      return forward()
    }
    expect(await recoverOn(fresh, teamId, ytrkCode)).toMatchObject({ ok: true })
    const recovered = parseCommit(fromBase64(team.commits[before]!.body))
    const revoked = recovered.ops.flatMap((op) => (op.code === 7 ? [bytesToUuid(op.target)] : []))
    expect(query).toEqual({ deviceIds: revoked })
    expect(revoked).toEqual([current, bytesToUuid(recovered.signer)])
    expect(recovered.anchors).toEqual([])
  })

  it.each(['advanced', 'again'])(
    'rebuilds owner recovery once on chain conflict (%s)',
    async (race) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode } = await bootstrapTeam(owner)
      const made = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
      if (!made.ok) throw new Error('create failed')
      const { projectId } = made.data
      const team = server.teams.get(teamId)!
      const stale = earlierCopy()
      await stale.syncAllTeams()
      const path = `/api/v1/teams/${teamId}/chain`
      const attempts: ReturnType<typeof parseCommit>[] = []
      let queries = 0
      between = async (url, forward) => {
        if (url === `${path}/anchors`) queries++
        if (url !== path) return forward()
        attempts.push(parseCommit(fromBase64(JSON.parse(said.at(-1)!).commit.body)))
        if (race === 'advanced') {
          if (attempts.length > 1) return forward()
          const intercept: typeof between = between
          between = null
          await owner.rotateScopeKeys(teamId)
          await owner.rotateScopeKeys(teamId, projectId)
          between = intercept
        }
        return Response.json({ error: 'chain_conflict' }, { status: 409 })
      }
      const result = await recoverOn(stale, teamId, ytrkCode)
      expect(attempts).toHaveLength(2)
      expect(queries).toBe(2)
      expect((await secretsOf(secondDevDir, ownerId, teamId))?.pendingRecovery).toBeUndefined()
      if (race === 'again') {
        expect(result).toMatchObject({ ok: false, code: 'chain_conflict' })
        expect(team.commits).toHaveLength(1)
      } else {
        expect(result).toMatchObject({ ok: true })
        expect(attempts[1]!.seq).toBe(attempts[0]!.seq + 1)
        expect(attempts[1]!.anchors[0]!.head).toEqual(team.projects.get(projectId)!.state.head)
        expect(attempts[1]!.anchors[0]!.head).not.toEqual(attempts[0]!.anchors[0]!.head)
      }
    },
  )

  it.each([400, 403, 429])(
    'limits fallback for owner recovery anchors to unsupported input (%s)',
    async (status) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode } = await bootstrapTeam(owner)
      const queries: unknown[] = []
      between = async (url, forward) => {
        if (!url.endsWith('/chain/anchors')) return forward()
        queries.push(JSON.parse(said.at(-1)!))
        if (queries.length > 1) return forward()
        const error =
          status === 400 ? 'invalid_request' : status === 403 ? 'forbidden' : 'rate_limited'
        return Response.json({ error }, { status })
      }
      const result = await recoverOn(owner, teamId, ytrkCode)
      expect(queries[0]).toEqual({ deviceIds: expect.any(Array) })
      expect(queries.slice(1)).toEqual(status === 400 ? [{ accountIds: [ownerId] }] : [])
      expect(result.ok).toBe(status === 400)
    },
  )

  it.each([
    ['history', 0, 'network', 'network'],
    ['history', 401, 'unauthorized', 'reauth_required'],
    ['anchors', 401, 'unauthorized', 'reauth_required'],
    ['anchors', 429, 'rate_limited', 'service'],
    ['submit', 401, 'unauthorized', 'reauth_required'],
    ['submit', 403, 'reauth_required', 'reauth_required'],
    ['submit', 403, 'commit_forbidden', 'unauthorized'],
    ['submit', 409, 'rekey_pending', 'rekey_pending'],
  ] as const)(
    'retires a rejected owner draft after %s returns %s (%s)',
    async (step, status, error, code) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode } = await bootstrapTeam(owner)
      const computer = makeManager(secondDevDir, ownerId)
      await computer.syncAllTeams()
      const paths = {
        history: /\/envelopes\/from\//,
        anchors: /\/chain\/anchors$/,
        submit: /\/chain$/,
      }
      drop = {
        path: paths[step],
        how: status ? { status, body: JSON.stringify({ error }) } : 'network',
      }
      const refusal = await recoverOn(computer, teamId, ytrkCode)
      expect(refusal).toMatchObject({ ok: false, code, recoveryDraft: 'discard' })
      expect(server.teams.get(teamId)!.commits).toHaveLength(1)
      expect((await secretsOf(secondDevDir, ownerId, teamId))?.pendingRecovery).toBeUndefined()
      drop = null
      expect((await recoverOn(computer, teamId, ytrkCode)).ok).toBe(true)
      expect(server.teams.get(teamId)!.commits).toHaveLength(2)
    },
  )

  it.each(['network', 'expired'])(
    'checks an uncertain owner draft after %s before asking for a new code',
    async (failure) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
      const computer = makeManager(secondDevDir, ownerId)
      await computer.syncAllTeams()
      const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(computer)
      const input = { teamId, recoveryCode, newRecoveryDraftToken, confirmedGroups }
      const path = `/api/v1/teams/${teamId}/chain`
      between = async (url, forward) => {
        const reply = await forward()
        if (url !== path) return reply
        drop = {
          path: /\/chain\/from\//,
          how:
            failure === 'expired' ? { status: 401, body: '{"error":"unauthorized"}' } : 'network',
        }
        throw new TypeError('fetch failed')
      }
      const pending = await computer.recoverTeamWithCode(input)
      expect(pending).toMatchObject({
        ok: false,
        recoveryDraft: 'pending',
        code: failure === 'expired' ? 'reauth_required' : 'network',
      })
      expect(summaryOf(computer, teamId)?.pendingRecovery).toBe(true)
      expect((await secretsOf(secondDevDir, ownerId, teamId))?.pendingRecovery).toBeDefined()
      access = 'signed-out'
      expect(await computer.recoverTeamWithCode(input)).toMatchObject({
        ok: false,
        code: 'reauth_required',
        recoveryDraft: 'pending',
      })
      access = 'open'
      between = null
      drop = null
      expect((await computer.recoverTeamWithCode(input)).ok).toBe(true)
      expect(summaryOf(computer, teamId)?.pendingRecovery).toBeFalsy()
      expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe('approved')
      expect(sent.filter((r) => r === `POST ${path}`)).toHaveLength(1)
    },
  )

  it('clears a rejected owner draft after an interrupted cleanup write', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode } = await bootstrapTeam(owner)
    const before = await secretsOf(ownerDir, ownerId, teamId)
    const write = vi.spyOn(jsonFile, 'writeFileAtomic')
    between = async (url, forward) => {
      if (!url.endsWith('/chain')) return forward()
      write.mockRejectedValueOnce(new Error('interrupted write'))
      return Response.json({ error: 'rekey_pending' }, { status: 409 })
    }
    try {
      expect(await recoverOn(owner, teamId, ytrkCode)).toMatchObject({
        ok: false,
        code: 'rekey_pending',
        recoveryDraft: 'discard',
      })
    } finally {
      write.mockRestore()
      between = null
    }
    expect(await secretsOf(ownerDir, ownerId, teamId)).toEqual(before)
    expect((await recoverOn(owner, teamId, ytrkCode)).ok).toBe(true)
  })

  const recoveryInterruptions = [
    'task refresh',
    'stale refresh',
    'team rekey',
    'project rekey',
    'late refresh',
    'lost receipt',
    'lost receipt and stale refresh',
  ]
  it.each(recoveryInterruptions)(
    'recovers the last owner device and resumes after a failed %s',
    async (interruption) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const made = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
      if (!made.ok) throw new Error('create failed')
      const { projectId } = made.data
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await member.syncAllTeams()
      const oldOwner = (await secretsOf(ownerDir, ownerId, teamId))!.device!.deviceId
      const former = (await secretsOf(memberDir, memberId, teamId))!
      const oldMember = former.device!.deviceId
      const team = server.teams.get(teamId)!
      const project = team.projects.get(projectId)!
      const teamEpoch = team.state.epoch
      const projectEpoch = project.state.epoch
      expect(former.teamKeys[String(teamEpoch)]).toBeDefined()
      expect(former.projectKeys[projectId]![String(projectEpoch)]).toBeDefined()
      owner.stop()

      const left = await member.leave({
        teamId,
        instanceId: server.instanceId,
        myAccountId: memberId,
        projectId: null,
        confirmedEmptyProjects: [],
      })
      expect(left.ok).toBe(true)
      expect(team.members.has(memberId)).toBe(false)
      expect(team.state.members.has(bytesToHex(uuidToBytes(memberId)))).toBe(true)
      const { seq, hash } = project.commits.at(-1)!
      const removal = {
        reason: 'member_removed',
        targetAccountId: memberId,
        createdAt: new Date().toISOString(),
      }
      const eventId = generateUuidV4()
      team.rekeyTasks.push(
        { ...removal, id: eventId, projectAnchors: [{ projectId, seq, hash }] },
        { ...removal, id: generateUuidV4(), projectId },
      )

      // The replacement computer only has the recovery code. Each attempt needs a fresh draft.
      const computer = makeManager(secondDevDir, ownerId)
      await computer.syncAllTeams()
      const recover = async () => {
        const { recoveryDraftToken, confirmedGroups } = await newCode(computer)
        return computer.recoverTeamWithCode({
          teamId,
          recoveryCode,
          newRecoveryDraftToken: recoveryDraftToken,
          confirmedGroups,
        })
      }
      const before = team.commits.length
      const teamPath = `/api/v1/teams/${teamId}`
      const projectPath = `${teamPath}/projects/${projectId}`
      drop = {
        path: /\/chain$/,
        how: { status: 403, body: JSON.stringify({ error: 'reauth_required' }) },
      }
      expect(await recover()).toMatchObject({ ok: false, code: 'reauth_required' })
      expect(team.commits).toHaveLength(before)
      expect((await secretsOf(secondDevDir, ownerId, teamId))?.device).toBeFalsy()
      drop = null
      access = 'signed-out'
      await computer.syncAllTeams()
      access = 'open'
      await computer.syncAllTeams()

      // Interrupt only after the server has committed the recovery.
      const blocked = interruption.endsWith('refresh')
        ? `${teamPath}/rekey`
        : `${interruption === 'project rekey' ? projectPath : teamPath}/chain`
      between = async (path, forward) => {
        const response = await forward()
        if (path === `${teamPath}/chain` && response.ok) {
          if (interruption === 'late refresh') {
            if (team.commits.length === before + 1) {
              // A server without the optional hints. Only the first task refresh is current.
              const body = (await response.json()) as { pendingRekeys?: unknown }
              delete body.pendingRekeys
              return Response.json(body)
            }
            drop = { path: /\/rekey$/, how: { status: 200, body: '{"tasks":[]}' } }
            between = null
            return response
          }
          const how = interruption.endsWith('stale refresh')
            ? { status: 200, body: JSON.stringify({ tasks: [] }) }
            : 'network'
          drop = { path: new RegExp(`${blocked}$`), how }
          between = null
        }
        if (interruption.startsWith('lost receipt') && path === `${teamPath}/chain`) {
          throw new TypeError('fetch failed')
        }
        return response
      }
      sent.length = 0
      expect(await recover()).toMatchObject({ ok: true })
      const current = (await secretsOf(secondDevDir, ownerId, teamId))!.device!.deviceId
      expect(current).not.toBe(oldOwner)
      expect(parseCommit(fromBase64(team.commits[before]!.body)).events).toEqual([])
      expect(team.rekeyTasks).toHaveLength(3)
      expect(team.rekeyTasks[2]).toMatchObject({
        reason: 'device_revoked',
        targetDeviceId: oldOwner,
      })
      expect(project.state.epoch).toBe(projectEpoch)
      const removed = interruption === 'project rekey' || interruption === 'late refresh'
      expect(team.state.epoch).toBe(teamEpoch + (removed ? 2 : 1))
      expect(sent).toContain(`GET ${teamPath}/rekey`)
      const attempts = sent.filter((r) => r.endsWith(blocked))
      expect(attempts.length).toBeGreaterThan(interruption === 'team rekey' ? 1 : 0)
      if (interruption !== 'project rekey') expect(sent).not.toContain(`POST ${projectPath}/chain`)
      expect(summaryOf(computer, teamId)?.rekeyPending).toBe(true)
      const paused = { ok: false, code: 'rekey_pending' }
      expect(await computer.createInvite({ teamId })).toMatchObject(paused)
      expect(await computer.openProject(teamId, projectId)).toMatchObject({
        access: 'rekey_pending',
      })
      // Recovery codes sign outside the normal device path. Neither can start another recovery.
      expect(await recover()).toMatchObject(paused)
      const projectCode = await computer.prepareRecoveryCode(4)
      if (!projectCode.ok) throw new Error('prepare failed')
      const next = { teamId, projectId, recoveryCode: projectCode.data.code }
      expect(
        await computer.recoverEmptyProjectWithCode({ ...next, newLeadAccountId: ownerId }),
      ).toMatchObject(paused)
      expect(sent).not.toContain(`POST ${teamPath}/invites`)
      computer.stop()

      drop = null
      const restarted = makeManager(secondDevDir, ownerId)
      await restarted.syncAllTeams()
      expect(team.commits).toHaveLength(before + 2)
      const removalCommit = parseCommit(fromBase64(team.commits.at(-1)!.body))
      expect(bytesToUuid(removalCommit.signer)).toBe(current)
      expect(removalCommit.events.map(bytesToUuid)).toEqual([eventId])
      const rotation = parseCommit(fromBase64(project.commits.at(-1)!.body))
      expect(bytesToUuid(rotation.signer)).toBe(current)
      expect(rotation.teamHead).toEqual(team.state.head)
      const projectTasks = team.rekeyTasks.slice(1).map((t) => t.id)
      expect(rotation.events.map(bytesToUuid)).toEqual(projectTasks.sort())
      expect(team.rekeyTasks.filter((t) => !t.doneSeq)).toEqual([])
      expect(team.state.epoch).toBe(teamEpoch + 2)
      expect(project.state.epoch).toBe(projectEpoch + 1)
      expect(team.state.members.has(bytesToHex(uuidToBytes(memberId)))).toBe(false)
      expect(project.state.members.has(bytesToHex(uuidToBytes(memberId)))).toBe(false)
      expect(summaryOf(restarted, teamId)?.rekeyPending).toBe(false)
      expect((await restarted.createInvite({ teamId })).ok).toBe(true)

      for (const scope of ['team', 'project'] as const) {
        const resource = await restarted.publishResourceVersion({
          teamId,
          scope,
          projectId: scope === 'team' ? null : projectId,
          kind: 'skill',
          name: 'After recovery',
          body: 'new content',
        })
        if (!resource.ok) throw new Error(`publish failed: ${resource.code}`)
        const path = scope === 'team' ? teamPath : projectPath
        const url = `${server.origin}${path}/resources/${resource.data.resourceId}`
        const read = await server.fetcherFor(ownerId)(url)
        expect(read.status).toBe(200)
        const { header } = (await read.json()) as { header: string }
        const record = decode(fromBase64(header)) as Map<number, unknown>
        expect(record.get(7)).toBe(scope === 'team' ? teamEpoch + 2 : projectEpoch + 1)
        expect((await server.fetcherFor(memberId)(url)).status).toBe(404)
      }
      expect(team.envelopes.some((e) => [oldMember, oldOwner].includes(e.deviceId))).toBe(false)
    },
  )

  it('keeps a removal first reported while rekeying a later project', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    const team = server.teams.get(teamId)!
    for (const name of ['First', 'Second', 'Third']) {
      expect((await owner.createProject({ teamId, name, enableProjectRecovery: false })).ok).toBe(
        true,
      )
    }
    const targetDeviceId = (await secretsOf(ownerDir, ownerId, teamId))!.device!.deviceId
    const tasks = [...team.projects.keys()].map((projectId) => ({
      id: generateUuidV4(),
      reason: 'device_revoked',
      createdAt: new Date().toISOString(),
      projectId,
      targetDeviceId,
    }))
    team.rekeyTasks.push(...tasks)
    // Only the refresh after the second project mentions the first project.
    let refresh = 0
    between = (path, forward) => {
      if (!path.endsWith('/rekey')) return forward()
      refresh++
      if (refresh === 2) return forward()
      return Promise.resolve(Response.json({ tasks: refresh === 1 ? tasks.slice(1) : [] }))
    }
    const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(owner)
    const result = await owner.recoverTeamWithCode({
      teamId,
      recoveryCode,
      newRecoveryDraftToken,
      confirmedGroups,
    })
    expect(result.ok).toBe(true)
    expect(refresh).toBe(3)
    expect(team.rekeyTasks.filter((t) => !t.doneSeq)).toEqual([tasks[0]])
    expect(summaryOf(owner, teamId)?.rekeyPending).toBe(true)
    owner.stop()
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect(summaryOf(restarted, teamId)?.rekeyPending).toBe(true)
    between = null
    await restarted.syncAllTeams()
    expect(team.rekeyTasks.every((t) => t.doneSeq)).toBe(true)
    expect(summaryOf(restarted, teamId)?.rekeyPending).toBe(false)
  })

  it('5 recovers the last owner device on older servers without pendingRekeys', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    const created = await owner.createProject({ teamId, name: 'Pay', enableProjectRecovery: false })
    if (!created.ok) throw new Error('create failed')
    const team = server.teams.get(teamId)!
    const recover = async () => {
      const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(owner)
      const code = { newRecoveryDraftToken, confirmedGroups }
      return owner.recoverTeamWithCode({ teamId, recoveryCode, ...code })
    }
    drop = { path: /\/envelopes\/from\//, how: 'network' }
    expect(await recover()).toMatchObject({ ok: false, code: 'network' })
    expect(team.commits).toHaveLength(1)
    drop = null
    // An owner sees tasks on empty projects too, but cannot close them by signing as a member.
    team.rekeyTasks.push({
      id: generateUuidV4(),
      projectId: generateUuidV4(),
      reason: 'device_revoked',
      targetDeviceId: generateUuidV4(),
      createdAt: new Date().toISOString(),
    })
    expect((await recover()).ok).toBe(true)
    expect(team.commits).toHaveLength(2)
    expect(summaryOf(owner, teamId)?.rekeyPending).toBe(false)
    const published = await owner.publishResourceVersion({
      teamId,
      scope: 'project',
      projectId: created.data.projectId,
      kind: 'prompt',
      name: 'P',
      body: 'c',
    })
    expect(published.ok).toBe(true)
  })

  const requestsTo = (end: string) => sent.filter((request) => request.endsWith(end))

  /** Puts an approval on the record that the computer in `signerDir` signed for the one asking. */
  async function approvedBy(
    signerDir: string,
    teamId: string,
    method: 1 | 2 = 1,
    askingDir = secondDevDir,
  ) {
    const team = server.teams.get(teamId)!
    const asked = (await secretsOf(askingDir, ownerId, teamId))!.pendingEnrollment!
    const approval = buildTeamAddOwnDeviceCommit({
      state: team.state,
      signer: signingDevice((await secretsOf(signerDir, ownerId, teamId))!.device!),
      accountId: ownerId,
      newDevice: { sign: fromBase64(asked.signB64), kem: fromBase64(asked.kemB64) },
      newDeviceKind: 1,
      method,
      requestId: asked.requestId,
    })
    force(team, approval, teamId)
  }

  const pendingOf = (manager: TeamManager, teamId: string) =>
    manager.snapshot().byTeamId[teamId]!.myPendingEnrollment

  /** Takes the check of a new computer up to the code it shows. `approve` is the owner's part. */
  async function showCode(
    owner: TeamManager,
    teamId: string,
    asking: TeamManager,
    method: 'own-sas' | 'admin-sas' = 'own-sas',
  ) {
    const { requestId } = pendingOf(asking, teamId)!
    const started = await owner.startSasChallenge(teamId, requestId)
    if (!started.ok) throw new Error(`check failed: ${started.code}`)
    await asking.syncTeam(server.instanceId, teamId)
    const [check] = pendingOf(asking, teamId)!.challenges
    const shown = await asking.lockAndRevealSas(teamId, check!.approverDeviceId)
    if (!shown.ok) throw new Error(`reveal failed: ${shown.code}`)
    const { safetyCode } = shown.data
    const confirmedSafetyCodeGroups = safetyCode.split(' ')
    const approve = async () => {
      const approval = { teamId, requestId, method, confirmedSafetyCodeGroups }
      const approved = await owner.approveDeviceRequest(approval)
      if (!approved.ok) throw new Error(`approval failed: ${approved.code}`)
    }
    return { requestId, safetyCode, approve }
  }

  /** Lets a computer of the owner in by its numbers, from asking to the end. */
  async function letInByNumbers(owner: TeamManager, teamId: string, asking: TeamManager) {
    const { requestId, approve } = await showCode(owner, teamId, asking)
    await approve()
    const confirmed = await asking.answerSafetyCode(teamId, requestId, true)
    if (!confirmed.ok) throw new Error(`answer failed: ${confirmed.code}`)
  }

  it('backfills a replacement device from a project peer when its approver is outside the project', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const leadId = generateUuidV4()
    const leadDir = join(ownerDir, 'lead')
    const lead = await addMember(owner, teamId, leadDir, leadId)
    expect((await owner.changeMemberRole(teamId, leadId, 'admin')).ok).toBe(true)
    const peerId = generateUuidV4()
    const peerDir = join(ownerDir, 'peer')
    const peer = await addMember(owner, teamId, peerDir, peerId)
    await addMember(owner, teamId, memberDir, memberId)
    await lead.syncTeam(server.instanceId, teamId)
    const created = await lead.createProject({ teamId, name: 'Web', enableProjectRecovery: false })
    if (!created.ok) throw new Error(`create failed: ${created.code}`)
    const { projectId } = created.data
    const grant = { teamId, projectId, accountId: memberId, role: 'member' as const }
    expect((await lead.setProjectMemberRole({ ...grant, accountId: peerId })).ok).toBe(true)
    expect((await lead.setProjectMemberRole(grant)).ok).toBe(true)
    const team = server.teams.get(teamId)!
    const project = team.projects.get(projectId)!
    expect(project.members.has(ownerId)).toBe(false)
    expect(project.state.epoch).toBe(3)
    expect(project.members.get(peerId)?.role).toBe('member')
    lead.stop()

    // The old device is gone. The project has already rotated before the new one arrives.
    const old = (await secretsOf(memberDir, memberId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, old.deviceId)).ok).toBe(true)
    await peer.syncTeam(server.instanceId, teamId)
    expect((await peer.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    expect(project.state.epoch).toBe(4)
    const replacement = makeManager(secondDevDir, memberId)
    expect((await replacement.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    const { requestId, approve } = await showCode(owner, teamId, replacement, 'admin-sas')
    await approve()
    expect((await replacement.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect((await replacement.confirmMethod4Join(teamId, true)).ok).toBe(true)
    const { deviceId } = (await secretsOf(secondDevDir, memberId, teamId))!.device!
    const delivered = () =>
      team.envelopes
        .filter((e) => e.scopeProjectId === projectId && e.deviceId === deviceId)
        .map((e) => e.epoch)
    expect(delivered()).toEqual([])

    const writes = () => requestsTo(`/projects/${projectId}/envelopes`)
    sent.length = 0
    // Both records still name this member when the directory first reports a suspension.
    server.disabledAccounts.add(memberId)
    await peer.syncTeam(server.instanceId, teamId)
    expect(writes()).toEqual([])
    server.disabledAccounts.delete(memberId)
    team.members.get(memberId)!.status = 'suspended'
    await peer.syncTeam(server.instanceId, teamId)
    expect(writes()).toEqual([])
    team.members.get(memberId)!.status = 'active'

    const envelopes = /\/projects\/[^/]+\/envelopes$/
    drop = { path: envelopes, how: 'network' }
    await peer.syncTeam(server.instanceId, teamId)
    expect(writes()).toHaveLength(1)
    expect(delivered()).toEqual([])
    expect(summaryOf(peer, teamId)?.lockState.level).toBe('none')

    // The rotation covers the new epoch. Its follow-up sync still owes the earlier ones.
    sent.length = 0
    drop = {
      path: envelopes,
      how: { status: 429, body: '{"error":"rate_limited","retryAfter":1}' },
    }
    expect((await peer.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    expect(writes()).toHaveLength(1)
    expect(delivered()).toEqual([5])
    expect(summaryOf(peer, teamId)?.lockState.level).toBe('none')
    drop = null
    clock += 1_000
    sent.length = 0
    await peer.syncTeam(server.instanceId, teamId)
    expect(delivered()).toEqual([5, 4, 3])
    // The server only lets the recipient's account read that device's envelopes.
    expect(sent.some((path) => path.includes(`/devices/${deviceId}/envelopes/`))).toBe(false)
    await replacement.syncTeam(server.instanceId, teamId)
    expect(replacement.snapshot().byTeamId[teamId]!.projects[0]?.name).toBe('Web')
    const saved = (await secretsOf(secondDevDir, memberId, teamId))!
    expect(Object.keys(saved.projectKeys[projectId]!)).toEqual(['3', '4', '5'])

    peer.stop()
    const restarted = makeManager(peerDir, peerId)
    await restarted.syncTeam(server.instanceId, teamId)
    expect(writes()).toHaveLength(1)
    expect(delivered()).toEqual([5, 4, 3])
  })

  const NEW_COMPUTERS = ['my other one', 'from an open invite', 'from a complete invite'] as const

  /** A new computer that shows its code, and what it takes to go on from there. */
  async function newComputer(which: (typeof NEW_COMPUTERS)[number]) {
    const owner = makeManager(ownerDir, ownerId)
    const accountId = which === 'my other one' ? ownerId : memberId
    const start = () => makeManager(memberDir, accountId)
    const { teamId } = await bootstrapTeam(owner)
    const computer = start()
    if (which === 'my other one') {
      await computer.startOwnDeviceEnrollment(teamId, server.instanceId)
    } else {
      const targetAccountId = which === 'from a complete invite' ? memberId : null
      const invite = await owner.createInvite({ teamId, targetAccountId })
      if (!invite.ok) throw new Error('invite failed')
      await computer.joinAndEnrollFromInvite(invite.data.nativeLink ?? invite.data.webLink)
    }
    await owner.syncTeam(server.instanceId, teamId)
    const method = which === 'my other one' ? 'own-sas' : 'admin-sas'
    const check = await showCode(owner, teamId, computer, method)
    return {
      ...check,
      owner,
      computer,
      teamId,
      /** The same computer after a restart. */
      start,
      secrets: () => secretsOf(memberDir, accountId, teamId),
      keyFiles: () => keyFiles(memberDir, accountId, teamId),
      /** Where a confirmed code leads to. Only an open invite leaves the team to be confirmed. */
      next: which === 'from an open invite' ? 'needs-method4-confirm' : 'approved',
    }
  }

  it('checks which computer approved it', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const other = await askingComputer(teamId, memberDir)
    expect((await readCode(owner, teamId, other)).ok).toBe(true)
    await other.syncTeam(server.instanceId, teamId)
    expect(summaryOf(other, teamId)?.myDeviceStatus).toBe('approved')

    // One computer reads the code, and the approval comes from the other.
    const second = await askingComputer(teamId)
    drop = { path: /\/approve$/, how: 'network' }
    expect((await readCode(owner, teamId, second)).ok).toBe(false)
    drop = null
    await approvedBy(memberDir, teamId)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'pending-enroll',
      lockState: { level: 'alarm', reasonCode: 'approver_mismatch' },
    })
    expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
    const { seq, hash } = server.teams.get(teamId)!.commits.at(-1)!
    const alarm = { reasonCode: 'invalid_signature', seq, hash }
    await vi.waitFor(() => expect(server.alarms).toEqual([alarm]))
    // It shows no code any more, and the numbers let it in.
    expect((await askAgain(second, teamId)).ok).toBe(true)
    expect(codeOf(second, teamId)).toBeNull()
    await owner.syncTeam(server.instanceId, teamId)
    await letInByNumbers(owner, teamId, second)
    expect((await second.confirmMethod4Join(teamId, true)).ok).toBe(true)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'approved',
      lockState: { level: 'none' },
    })
  })

  it.each(NEW_COMPUTERS)('confirms the code on the new computer too: %s', async (which) => {
    const { computer, teamId, requestId, safetyCode, approve, secrets, next } =
      await newComputer(which)
    const asked = (await secrets())!.pendingEnrollment!
    await approve()
    sent = []
    for (const later of [0, 11 * 60_000, 49 * 3_600_000]) {
      clock = later
      await computer.syncTeam(server.instanceId, teamId)
      expect(computer.snapshot().byTeamId[teamId]).toMatchObject({
        summary: { myDeviceStatus: 'waiting-approval', lockState: { level: 'none' } },
        myPendingEnrollment: {
          requestId,
          safetyCode,
          codeConfirmed: false,
          expired: false,
          sasTimedOut: false,
        },
      })
    }
    expect(sent.filter((request) => request.includes('/envelopes'))).toEqual([])
    const { secretB64 } = asked
    expect(await secrets()).toMatchObject({ device: null, pendingEnrollment: { secretB64 } })
    expect((await secrets())!.teamKeys).toEqual({})

    expect((await computer.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe(next)
    if (next === 'needs-method4-confirm') {
      expect((await secrets())!.teamKeys).toEqual({})
      expect((await computer.confirmMethod4Join(teamId, true)).ok).toBe(true)
    }
    expect(computer.snapshot().byTeamId[teamId]).toMatchObject({
      summary: { myDeviceStatus: 'approved', lockState: { level: 'none' } },
      myPendingEnrollment: null,
    })
    expect(Object.keys((await secrets())!.teamKeys)).not.toEqual([])
    expect(requestsTo('/security-alarms')).toEqual([])
  })

  it.each(NEW_COMPUTERS)('confirms the code before the approval comes: %s', async (which) => {
    const { computer, teamId, requestId, safetyCode, approve, start, next } =
      await newComputer(which)
    expect((await computer.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    const restarted = start()
    await restarted.syncAllTeams()
    for (const manager of [computer, restarted]) {
      expect(manager.snapshot().byTeamId[teamId]).toMatchObject({
        summary: { myDeviceStatus: 'waiting-approval' },
        myPendingEnrollment: { requestId, safetyCode, codeConfirmed: true },
      })
    }
    await approve()
    await restarted.syncTeam(server.instanceId, teamId)
    expect(summaryOf(restarted, teamId)?.myDeviceStatus).toBe(next)
  })

  it.each(NEW_COMPUTERS)('still asks about its code after a restart: %s', async (which) => {
    const { computer, teamId, requestId, safetyCode, approve, start, next } =
      await newComputer(which)
    const [check] = pendingOf(computer, teamId)!.challenges
    const offline = async (codeConfirmed: boolean) => {
      drop = { path: /.*/, how: 'network' }
      const restarted = start()
      await restarted.syncAllTeams()
      expect(restarted.snapshot().byTeamId[teamId]).toMatchObject({
        summary: { connection: 'offline', myDeviceStatus: 'waiting-approval' },
        myPendingEnrollment: {
          requestId,
          safetyCode,
          codeConfirmed,
          challenges: [check],
          expired: false,
          sasTimedOut: false,
        },
      })
      return restarted
    }
    await offline(false)
    drop = null
    await approve()
    await computer.syncTeam(server.instanceId, teamId)
    for (const later of [0, 11 * 60_000, 49 * 3_600_000]) {
      clock = later
      const restarted = await offline(false)
      drop = null
      await restarted.syncAllTeams()
      expect(pendingOf(restarted, teamId)).toMatchObject({ safetyCode, codeConfirmed: false })
    }
    // The answer needs no server either, and counts once there is one again.
    const restarted = await offline(false)
    expect((await restarted.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(pendingOf(restarted, teamId)).toMatchObject({ safetyCode, codeConfirmed: true })
    const again = await offline(true)
    drop = null
    await again.syncAllTeams()
    expect(summaryOf(again, teamId)?.myDeviceStatus).toBe(next)
  })

  it.each(['before the approval', 'after the approval', 'without the server'] as const)(
    'ends its request when the approver has another code: %s',
    async (when) => {
      const { computer, teamId, requestId, approve, start, keyFiles } =
        await newComputer('my other one')
      if (when === 'after the approval') {
        await approve()
        await computer.syncTeam(server.instanceId, teamId)
      }
      const { seq, hash } = server.teams.get(teamId)!.commits.at(-1)!
      if (when === 'without the server') access = 'away'
      expect((await computer.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
      const ended = {
        summary: {
          myDeviceStatus: 'pending-enroll',
          lockState: {
            level: 'alarm',
            reasonCode: when === 'after the approval' ? 'code_mismatch_approved' : 'code_mismatch',
          },
        },
        myPendingEnrollment: null,
      }
      expect(computer.snapshot().byTeamId[teamId]).toMatchObject(ended)
      expect(keyFiles()).toEqual([])
      const alarm = { reasonCode: 'invalid_signature', seq, hash }
      const alarms = when === 'without the server' ? [] : [alarm]
      await vi.waitFor(() => expect(server.alarms).toEqual(alarms))

      // An approval that comes now is for nobody.
      access = 'open'
      if (when !== 'after the approval') await approve()
      const restarted = start()
      await restarted.syncAllTeams()
      expect(restarted.snapshot().byTeamId[teamId]).toMatchObject(ended)
      expect(keyFiles()).toEqual([])
      expect((await askAgain(restarted, teamId)).ok).toBe(true)
      expect(restarted.snapshot().byTeamId[teamId]).toMatchObject({
        summary: { myDeviceStatus: 'waiting-approval', lockState: { level: 'none' } },
        myPendingEnrollment: { qrPayload: null, safetyCode: null, codeConfirmed: false },
      })
    },
  )

  it.each([true, false])(
    'takes the answer about its code before the server answers (same code: %s)',
    async (matches) => {
      const { computer, teamId, requestId, keyFiles } = await newComputer('my other one')
      let finish = () => {}
      const held = new Promise<void>((resolve) => (finish = resolve))
      between = async (_, forward) => held.then(forward)
      const answered = computer.answerSafetyCode(teamId, requestId, matches)
      await vi.waitFor(() =>
        expect(computer.snapshot().byTeamId[teamId]).toMatchObject(
          matches
            ? { myPendingEnrollment: { codeConfirmed: true } }
            : { summary: { lockState: { level: 'alarm' } }, myPendingEnrollment: null },
        ),
      )
      expect(keyFiles()).toHaveLength(matches ? 1 : 0)
      finish()
      expect((await answered).ok).toBe(true)
    },
  )

  it('shows the fingerprint it locked for the safety code', async () => {
    const { computer, teamId, requestId, safetyCode } = await newComputer('my other one')
    const [locked] = pendingOf(computer, teamId)!.challenges
    const [check] = server.teams.get(teamId)!.requests.get(requestId)!.challenges
    const other = generateDevice()
    check!.signPk = toBase64(other.sign)
    check!.kemPk = toBase64(other.kem)
    await computer.syncTeam(server.instanceId, teamId)
    expect(pendingOf(computer, teamId)).toMatchObject({
      safetyCode,
      challenges: [{ approverFingerprint: locked!.approverFingerprint }],
    })
  })

  it('refuses answers to the safety code while the team is paused', async () => {
    const { computer, teamId, requestId, secrets } = await newComputer('my other one')
    server.tamperSasChallengeNonce = toBase64(randomBytes(16))
    await computer.syncTeam(server.instanceId, teamId)
    expect(summaryOf(computer, teamId)?.lockState.level).toBe('alarm')
    for (const matches of [true, false]) {
      expect(await computer.answerSafetyCode(teamId, requestId, matches)).toEqual({
        ok: false,
        code: 'scope_locked',
      })
    }
    const pending = (await secrets())!.pendingEnrollment!
    expect(pending.requestId).toBe(requestId)
    expect(pending.codeConfirmed).toBeFalsy()
  })

  it('keeps the owner device notice through an offline restart', async () => {
    const { owner, computer, teamId, requestId, approve, start } = await newComputer('my other one')
    const { deviceId } = pendingOf(computer, teamId)!
    await approve()
    await computer.syncTeam(server.instanceId, teamId)
    access = 'away'
    expect((await computer.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
    const restarted = start()
    await restarted.syncAllTeams()
    expect(summaryOf(restarted, teamId)?.lockState).toMatchObject({
      reasonCode: 'code_mismatch_approved',
      ownerDevice: true,
    })
    access = 'open'
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
  })

  it('lets the owner recover here when no other computer is available', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, ytrkCode: recoveryCode } = await bootstrapTeam(owner)
    const computer = await askingComputer(teamId)
    const { requestId, approve } = await showCode(owner, teamId, computer)
    await approve()
    const { deviceId } = (await secretsOf(ownerDir, ownerId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await computer.syncTeam(server.instanceId, teamId)
    expect((await computer.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
    expect.soft(summaryOf(computer, teamId)?.lockState.ownerDevice).toBe(true)
    expect((await computer.resyncScope(teamId)).ok).toBe(true)
    expect(summaryOf(computer, teamId)).toMatchObject({
      myRole: 'owner',
      lockState: { level: 'none' },
    })
    const { recoveryDraftToken: newRecoveryDraftToken, confirmedGroups } = await newCode(computer)
    const recovered = await computer.recoverTeamWithCode({
      teamId,
      recoveryCode,
      newRecoveryDraftToken,
      confirmedGroups,
    })
    expect(recovered.ok).toBe(true)
    expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe('approved')
  })

  it('says what keeps out a member who said no after the approval', async () => {
    const { owner, computer, teamId, requestId, approve } = await newComputer('from an open invite')
    await approve()
    await computer.syncTeam(server.instanceId, teamId)
    expect((await computer.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
    expect(summaryOf(computer, teamId)?.lockState.ownerDevice).toBeFalsy()
    expect.soft(summaryOf(computer, teamId)?.lockState.reasonCode).toBe('code_mismatch_approved')
    const again = await askAgain(computer, teamId)
    if (!again.ok) throw new Error(`request failed: ${again.code}`)
    await owner.syncTeam(server.instanceId, teamId)
    const blocked = { ok: false, code: 'member_has_device' }
    const id = again.data.requestId
    expect.soft(await owner.startSasChallenge(teamId, id)).toEqual(blocked)
    expect(
      await owner.approveDeviceRequest({ teamId, requestId: id, method: 'admin-sas' }),
    ).toEqual(blocked)
    expect(server.teams.get(teamId)!.requests.get(id)!.challenges).toEqual([])
  })

  it.each(['before approval', 'after approval', 'refused'] as const)(
    'has already saved the pause when the keys are cleared: %s',
    async (when) => {
      const { computer, teamId, requestId, approve } = await newComputer('my other one')
      if (when === 'after approval') {
        await approve()
        await computer.syncTeam(server.instanceId, teamId)
      }
      const record = join(teamDir(memberDir, ownerId, teamId), 'state.json')
      let atWipe: unknown
      const restarted = makeManager(memberDir, ownerId, {
        wiped: () => {
          atWipe = JSON.parse(readFileSync(record, 'utf8'))
        },
      })
      if (when === 'refused') {
        await approvedBy(ownerDir, teamId, 1, memberDir)
        await restarted.syncTeam(server.instanceId, teamId)
      } else {
        await restarted.syncAllTeams()
        expect((await restarted.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
      }
      const reasonCode = {
        'before approval': 'code_mismatch',
        'after approval': 'code_mismatch_approved',
        refused: 'approver_mismatch',
      }[when]
      expect(atWipe).toMatchObject({
        safetyCodeOnly: true,
        lockState: { level: 'alarm', reasonCode },
      })
    },
  )

  it('does not call it a removal when the request that it ended runs out', async () => {
    const { computer, teamId, requestId } = await newComputer('from an open invite')
    expect((await computer.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
    for (const invite of server.teams.get(teamId)!.invites.values()) invite.revoked = true
    await computer.syncAllTeams()
    expect(summaryOf(computer, teamId)).toMatchObject({
      myDeviceStatus: 'pending-enroll',
      lockState: { level: 'alarm', reasonCode: 'code_mismatch' },
    })
  })

  it.each([false, true])(
    'refuses an approval by another computer than the one with the code (confirmed: %s)',
    async (confirmed) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const other = await askingComputer(teamId, memberDir)
      expect((await readCode(owner, teamId, other)).ok).toBe(true)
      await other.syncTeam(server.instanceId, teamId)
      const second = await askingComputer(teamId)
      const { requestId } = await showCode(owner, teamId, second)
      if (confirmed) expect((await second.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
      await approvedBy(memberDir, teamId, 2)
      await second.syncTeam(server.instanceId, teamId)
      expect(summaryOf(second, teamId)).toMatchObject({
        myDeviceStatus: 'pending-enroll',
        lockState: { level: 'alarm', reasonCode: 'invalid_signature' },
      })
      expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
      await vi.waitFor(() => expect(server.alarms).toHaveLength(1))
    },
  )

  it('joins nothing when the approver has another code', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const team = server.teams.get(teamId)!
    // Each of the two computers gets a record of its own of this team.
    const device = generateDevice()
    const genesis = await buildTeamGenesisCommit({
      instanceId: server.instanceId,
      teamId,
      mode: 2,
      recoveryMode: 1,
      ownerAccountId: ownerId,
      ownerDevice: device,
      ownerDeviceKind: 1,
      teamRecoverySeed: randomBytes(32),
    })
    const other: FakeTeam = { ...team, commits: [], envelopes: [], requests: new Map() }
    force(other, genesis, teamId)
    server.teams.set(teamId, other)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    const request = other.requests.get(requestId)!

    const asked = { ...request, challenges: [] }
    team.requests.set(requestId, asked)
    server.teams.set(teamId, team)
    expect((await owner.startSasChallenge(teamId, requestId)).ok).toBe(true)
    const [check] = team.requests.get(requestId)!.challenges
    const approverDeviceId = bytesToUuid(deviceID(device))
    const keys = { signPk: toBase64(device.sign), kemPk: toBase64(device.kem) }
    request.challenges = [
      { ...check!, ...keys, approverDeviceId, nonce: toBase64(randomBytes(16)) },
    ]
    server.teams.set(teamId, other)
    const shown = await second.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error(`reveal failed: ${shown.code}`)
    asked.revealedNonce = request.revealedNonce
    server.teams.set(teamId, team)
    const confirmedSafetyCodeGroups = shown.data.safetyCode.split(' ')
    const approval = { teamId, requestId, method: 'own-sas', confirmedSafetyCodeGroups } as const
    expect(await owner.approveDeviceRequest(approval)).toEqual({ ok: false, code: 'sas_mismatch' })

    server.teams.set(teamId, other)
    const { signB64, kemB64 } = (await secretsOf(secondDevDir, ownerId, teamId))!.pendingEnrollment!
    const approved = buildTeamAddOwnDeviceCommit({
      state: other.state,
      signer: device,
      accountId: ownerId,
      newDevice: { sign: fromBase64(signB64), kem: fromBase64(kemB64) },
      newDeviceKind: 1,
      method: 2,
      requestId,
    })
    force(other, approved, teamId)
    request.status = 'approved'
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('waiting-approval')
    expect((await second.answerSafetyCode(teamId, requestId, false)).ok).toBe(true)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'pending-enroll',
      lockState: { level: 'alarm', reasonCode: 'code_mismatch_approved' },
    })
    expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
  })

  it('requires the current alarm after a background refusal', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    const { requests } = server.teams.get(teamId)!
    requests.get(requestId)!.challenges = []
    await second.syncTeam(server.instanceId, teamId)
    expect(pendingOf(second, teamId)).toBeNull()
    const ask = (id?: string) => second.startOwnDeviceEnrollment(teamId, server.instanceId, id)
    const blocked = { ok: false, code: 'scope_locked' }
    expect(await ask()).toEqual(blocked)
    expect(await ask(generateUuidV4())).toEqual(blocked)
    expect(requests.size).toBe(1)
    const alarm = currentAlarm(second, teamId)
    expect((await ask(alarm)).ok).toBe(true)
    expect(codeOf(second, teamId)).toBeNull()
    await owner.syncTeam(server.instanceId, teamId)
    const next = await showCode(owner, teamId, second)
    await second.answerSafetyCode(teamId, next.requestId, false)
    expect(await ask(alarm)).toEqual(blocked)
    expect(requests.size).toBe(2)
  })

  it('requires the current alarm when a retry finds a changed nonce', async () => {
    const { computer, teamId, requestId } = await newComputer('my other one')
    server.tamperSasChallengeNonce = toBase64(randomBytes(16))
    const ask = (id?: string) => computer.startOwnDeviceEnrollment(teamId, server.instanceId, id)
    expect(await ask()).toEqual({ ok: false, code: 'scope_locked' })
    expect(pendingOf(computer, teamId)?.requestId).toBe(requestId)
    expect(server.teams.get(teamId)!.requests.size).toBe(1)
    expect((await ask(currentAlarm(computer, teamId))).ok).toBe(true)
    expect(codeOf(computer, teamId)).toBeNull()
  })

  it('requires the current alarm before claiming another invite', async () => {
    const { computer, owner, teamId, requestId } = await newComputer('from an open invite')
    await computer.answerSafetyCode(teamId, requestId, false)
    const invite = await owner.createInvite({ teamId })
    if (!invite.ok) throw new Error('invite failed')
    const ask = (id?: string) =>
      computer.joinAndEnrollFromInvite(invite.data.webLink, server.instanceId, id)
    const claims = requestsTo('/claim').length
    expect(await ask()).toEqual({ ok: false, code: 'scope_locked' })
    expect(await ask(generateUuidV4())).toEqual({ ok: false, code: 'scope_locked' })
    expect(requestsTo('/claim')).toHaveLength(claims)
    expect((await ask(currentAlarm(computer, teamId))).ok).toBe(true)
  })

  it('shows a newly refused approval before asking again', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    const { requests } = server.teams.get(teamId)!
    requests.get(requestId)!.challenges = []
    const ask = () => second.startOwnDeviceEnrollment(teamId, server.instanceId)
    expect(await ask()).toEqual({ ok: false, code: 'scope_locked' })
    expect(requests.size).toBe(1)
    expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
    expect(summaryOf(second, teamId)?.lockState).toMatchObject({
      level: 'alarm',
      reasonCode: 'approver_mismatch',
    })
    expect((await askAgain(second, teamId)).ok).toBe(true)
    expect(requests.size).toBe(2)
    expect(codeOf(second, teamId)).toBeNull()
  })

  it('keeps an approved request until its code is confirmed when asked to send another', async () => {
    const { owner, computer, teamId, requestId, safetyCode, approve, next } =
      await newComputer('from an open invite')
    const invite = await owner.createInvite({ teamId })
    if (!invite.ok) throw new Error('invite failed')
    await approve()
    // This computer has not heard of the approval yet.
    expect(await computer.startOwnDeviceEnrollment(teamId, server.instanceId)).toEqual({
      ok: true,
      data: { requestId },
    })
    expect(await computer.joinAndEnrollFromInvite(invite.data.webLink)).toEqual({
      ok: true,
      data: { teamId, status: 'pending', requestId },
    })
    const { requests, invites } = server.teams.get(teamId)!
    expect(requests.size).toBe(1)
    expect(invites.get(invite.data.inviteId)?.claimedBy).toBeNull()
    expect(pendingOf(computer, teamId)).toMatchObject({ safetyCode, codeConfirmed: false })
    expect((await computer.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe(next)
  })

  it('confirms the code although the computer that approved it was revoked since', async () => {
    const { owner, computer, teamId, requestId, safetyCode, approve } =
      await newComputer('my other one')
    await approve()
    const { deviceId } = (await secretsOf(ownerDir, ownerId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await computer.syncTeam(server.instanceId, teamId)
    expect(pendingOf(computer, teamId)).toMatchObject({ safetyCode, expired: false })
    expect((await computer.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(summaryOf(computer, teamId)?.myDeviceStatus).toBe('approved')
  })

  it('asks again when the approval was taken back before its code was confirmed', async () => {
    const { owner, computer, teamId, requestId, approve } = await newComputer('my other one')
    await approve()
    await computer.syncTeam(server.instanceId, teamId)
    const { deviceId } = pendingOf(computer, teamId)!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await computer.syncTeam(server.instanceId, teamId)
    expect(pendingOf(computer, teamId)).toMatchObject({ requestId, expired: true })
    const again = await computer.startOwnDeviceEnrollment(teamId, server.instanceId)
    if (!again.ok) throw new Error(`request failed: ${again.code}`)
    expect(again.data.requestId).not.toBe(requestId)
  })

  it('shows its code for an approval that comes before the answer to /reveal', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    expect((await owner.startSasChallenge(teamId, requestId)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    const [check] = pendingOf(second, teamId)!.challenges
    let cut = false
    between = async (path, forward) => {
      if (!cut) {
        const answer = await forward()
        cut = path.endsWith('/reveal')
        if (!cut) return answer
      }
      throw new TypeError('fetch failed')
    }
    const shown = await second.lockAndRevealSas(teamId, check!.approverDeviceId)
    expect(shown).toMatchObject({ ok: false, code: 'network' })
    between = null
    await approvedBy(ownerDir, teamId, 2)
    await second.syncTeam(server.instanceId, teamId)
    expect(pendingOf(second, teamId)).toMatchObject({
      safetyCode: expect.stringMatching(/^\d{5} \d{5} \d{5}$/),
      codeConfirmed: false,
    })
    expect((await second.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
  })

  it.each([false, true])(
    'starts over when nobody approved it in time (code confirmed: %s)',
    async (confirmed) => {
      const { computer, teamId, requestId } = await newComputer('my other one')
      if (confirmed) await computer.answerSafetyCode(teamId, requestId, true)
      clock = 11 * 60_000
      await computer.syncTeam(server.instanceId, teamId)
      expect(pendingOf(computer, teamId)).toMatchObject({ requestId, sasTimedOut: true })
      const again = await computer.startOwnDeviceEnrollment(teamId, server.instanceId)
      if (!again.ok) throw new Error(`request failed: ${again.code}`)
      expect(again.data.requestId).not.toBe(requestId)
      expect(pendingOf(computer, teamId)).toMatchObject({
        requestId: again.data.requestId,
        safetyCode: null,
        codeConfirmed: false,
        sasTimedOut: false,
      })
    },
  )

  it('takes an answer only about the code that it shows', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const refused = async (requestId: string) => {
      const before = await secretsOf(secondDevDir, ownerId, teamId)
      for (const matches of [true, false]) {
        const answered = await second.answerSafetyCode(teamId, requestId, matches)
        expect(answered).toEqual({ ok: false, code: 'not_found' })
      }
      expect(await secretsOf(secondDevDir, ownerId, teamId)).toEqual(before)
      expect(summaryOf(second, teamId)?.lockState.level).toBe('none')
    }
    const { requestId } = pendingOf(second, teamId)!
    await refused(requestId)
    await showCode(owner, teamId, second)
    await refused(generateUuidV4())
    expect(pendingOf(second, teamId)?.codeConfirmed).toBe(false)
    expect((await second.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    await letInByNumbers(owner, teamId, second)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    await refused(requestId)
  })

  it.each([
    'no answer',
    'no answer from one that was revoked since',
    'another answer',
    'an answer for another signing key',
    'an answer for another encryption key',
    'an answer to another request',
  ] as const)('checks which computer approved it by the answer to its code: %s', async (which) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { secret, ...code } = parseScanCode(codeOf(second, teamId)!)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    const request = server.teams.get(teamId)!.requests.get(bytesToUuid(code.request))!
    const [kept] = request.challenges
    const own = { sign: fromBase64(kept!.signPk), kem: fromBase64(kept!.kemPk) }
    const { sign, kem } = generateDevice()
    expect(kept!.nonce).toBe(toBase64(scanAnswer(code, secret, own)))
    if (which === 'no answer from one that was revoked since') {
      expect((await owner.revokeDevice(teamId, kept!.approverDeviceId)).ok).toBe(true)
    }
    const answer = {
      'no answer': null,
      'no answer from one that was revoked since': null,
      'another answer': randomBytes(16),
      'an answer for another signing key': scanAnswer(code, secret, { ...own, sign }),
      'an answer for another encryption key': scanAnswer(code, secret, { ...own, kem }),
      'an answer to another request': scanAnswer(
        { ...code, request: uuidToBytes(generateUuidV4()) },
        secret,
        own,
      ),
    }[which]
    request.challenges = answer ? [{ ...kept!, nonce: toBase64(answer) }] : []
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'pending-enroll',
      lockState: { level: 'alarm', reasonCode: 'approver_mismatch' },
    })
    expect(keyFiles(secondDevDir, ownerId, teamId)).toEqual([])
  })

  it.each(['network', 503, 429, { status: 500, body: '{"error":"internal_error"}' }] as const)(
    'waits while the server does not say which computer approved it: %j',
    async (how) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const second = await askingComputer(teamId)
      expect((await readCode(owner, teamId, second)).ok).toBe(true)
      const before = await secretsOf(secondDevDir, ownerId, teamId)
      drop = { path: /\/devices\/requests\/[^/]+$/, how }
      expect((await second.syncTeam(server.instanceId, teamId)).ok).toBe(false)
      expect(summaryOf(second, teamId)).toMatchObject({
        connection: 'partial',
        myDeviceStatus: 'waiting-approval',
        lockState: { level: 'none' },
      })
      // The approved keys are only here, so asking again must not replace them either.
      expect((await second.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(false)
      expect(await secretsOf(secondDevDir, ownerId, teamId)).toEqual(before)
      drop = null
      const restarted = makeManager(secondDevDir, ownerId)
      await restarted.syncAllTeams()
      expect(summaryOf(restarted, teamId)?.myDeviceStatus).toBe('approved')
      expect(requestsTo('/security-alarms')).toEqual([])
    },
  )

  it('asks again when the server does not have the request any more', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    server.teams.get(teamId)!.requests.clear()
    await second.syncTeam(server.instanceId, teamId)
    expect(second.snapshot().byTeamId[teamId]).toMatchObject({
      summary: { myDeviceStatus: 'waiting-approval', lockState: { level: 'none' } },
      myPendingEnrollment: { expired: true },
    })
    expect((await second.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    expect(requestsTo('/security-alarms')).toEqual([])
  })

  it('lets a computer in when the one that read its code was revoked right after', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    const { deviceId } = (await secretsOf(ownerDir, ownerId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
  })

  it('lets a computer in when another one revoked the one that approved it', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const other = await askingComputer(teamId, memberDir)
    await readCode(owner, teamId, other)
    await other.syncTeam(server.instanceId, teamId)
    const second = await askingComputer(teamId)
    expect((await readCode(other, teamId, second)).ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    const { deviceId } = (await secretsOf(memberDir, ownerId, teamId))!.device!
    expect((await owner.revokeDevice(teamId, deviceId)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'approved',
      lockState: { level: 'none' },
    })
    expect(requestsTo('/security-alarms')).toEqual([])
  })

  it.each(['pending', 'approved'] as const)(
    'rejects a different request returned as %s',
    async (status) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const second = await askingComputer(teamId)
      const other = await askingComputer(teamId, memberDir)
      const { requests } = server.teams.get(teamId)!
      const id = pendingOf(second, teamId)!.requestId
      const replacement = requests.get(pendingOf(other, teamId)!.requestId)!
      requests.set(id, { ...replacement, status })
      expect(await owner.startSasChallenge(teamId, id)).toEqual({ ok: false, code: 'service' })
      expect(requestsTo('/sas')).toEqual([])
    },
  )

  it.each(['on read', 'on conflict'])(
    'rejects an approval absent from the chain %s',
    async (when) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const second = await askingComputer(teamId)
      const { requestId } = pendingOf(second, teamId)!
      const request = server.teams.get(teamId)!.requests.get(requestId)!
      if (when === 'on read') request.status = 'approved'
      else {
        between = async (path, forward) => {
          if (path.endsWith('/approve')) request.status = 'approved'
          return forward()
        }
      }
      expect(await readCode(owner, teamId, second)).toEqual({ ok: false, code: 'request_expired' })
    },
  )

  it.each(['admin', 'member'])('checks permission before disclosing devices (%s)', async (role) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const actor = await addMember(owner, teamId, memberDir, memberId)
    if (role === 'admin') {
      expect((await owner.changeMemberRole(teamId, memberId, 'admin')).ok).toBe(true)
      await actor.syncTeam(server.instanceId, teamId)
    }
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    const request = server.teams.get(teamId)!.requests.get(requestId)!
    // Even when the server returns another person's request to an ordinary member.
    between = (path, forward) =>
      path.endsWith('/' + requestId) ? Promise.resolve(Response.json(request)) : forward()
    expect(await actor.startSasChallenge(teamId, requestId)).toEqual({
      ok: false,
      code: 'unauthorized',
    })
    expect(requestsTo('/sas')).toEqual([])
  })

  it('denies a member checking another new member before sending any challenge', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const invite = await owner.createInvite({ teamId })
    if (!invite.ok) throw new Error('invite failed')
    const other = makeManager(secondDevDir, generateUuidV4())
    const joined = await other.joinAndEnrollFromInvite(invite.data.webLink)
    if (!joined.ok || !joined.data.requestId) throw new Error('join failed')
    const { requestId } = joined.data
    const request = server.teams.get(teamId)!.requests.get(requestId)!
    between = (path, forward) =>
      path.endsWith('/' + requestId) ? Promise.resolve(Response.json(request)) : forward()
    expect(await member.startSasChallenge(teamId, requestId)).toEqual({
      ok: false,
      code: 'unauthorized',
    })
    expect(requestsTo('/sas')).toEqual([])
  })

  it('recognizes an approved request when the reply was lost', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    drop = { path: /\/approve$/, how: 'lost' }
    expect(await readCode(owner, teamId, second)).toMatchObject({ ok: false, code: 'network' })
    drop = null
    expect(await readCode(owner, teamId, second)).toEqual({ ok: false, code: 'already_approved' })
    expect(requestsTo('/approve')).toHaveLength(1)
  })

  it('recognizes approval by another computer during the same check', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const other = await askingComputer(teamId, memberDir)
    expect((await readCode(owner, teamId, other)).ok).toBe(true)
    await other.syncTeam(server.instanceId, teamId)
    const second = await askingComputer(teamId)
    between = async (path, forward) => {
      if (path.endsWith('/approve')) {
        between = null
        expect((await readCode(other, teamId, second)).ok).toBe(true)
      }
      return forward()
    }
    expect(await readCode(owner, teamId, second)).toEqual({ ok: false, code: 'already_approved' })
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
  })

  it('asks for the same approval code once its answer was sent', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { requestId } = pendingOf(second, teamId)!
    drop = { path: /\/sas$/, how: 'lost' }
    expect(await readCode(owner, teamId, second)).toMatchObject({ ok: false, code: 'network' })
    drop = null
    expect(await owner.startSasChallenge(teamId, requestId)).toEqual({
      ok: false,
      code: 'scan_answered',
    })
    expect(requestsTo('/sas')).toHaveLength(1)
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
  })

  it('goes on with an approval by code that was cut off', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    await askingComputer(teamId)
    const second = makeManager(secondDevDir, ownerId)
    await second.syncAllTeams()
    const read = (approver: TeamManager) => readCode(approver, teamId, second)
    drop = { path: /\/sas$/, how: 'lost' }
    expect(await read(owner)).toMatchObject({ ok: false, code: 'network' })
    drop = { path: /\/approve$/, how: 'network' }
    expect(await read(owner)).toMatchObject({ ok: false, code: 'network' })
    drop = null

    // The code was read, which starts no check of the numbers here, not even one that ran out.
    const { deviceId } = (await secretsOf(ownerDir, ownerId, teamId))!.device!
    for (const later of [0, 11 * 60_000]) {
      clock = later
      await second.syncTeam(server.instanceId, teamId)
      const pending = second.snapshot().byTeamId[teamId]!.myPendingEnrollment
      expect(pending).toMatchObject({ challenges: [], sasTimedOut: false, expired: false })
      const shown = await second.lockAndRevealSas(teamId, deviceId)
      expect(shown).toEqual({ ok: false, code: 'sas_expired' })
    }
    expect(requestsTo('/reveal')).toEqual([])

    // By now the server takes no answer for this request, but it still has the one from before.
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect((await read(restarted)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)).toMatchObject({
      myDeviceStatus: 'approved',
      lockState: { level: 'none' },
    })
  })

  it.each(['this computer', 'another computer'] as const)(
    'approves nothing by code once %s compares the numbers',
    async (which) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const other = await askingComputer(teamId, memberDir)
      await readCode(owner, teamId, other)
      await other.syncTeam(server.instanceId, teamId)
      const second = await askingComputer(teamId)
      const { requestId } = second.snapshot().byTeamId[teamId]!.myPendingEnrollment!
      const checking = which === 'this computer' ? owner : other
      expect((await checking.startSasChallenge(teamId, requestId)).ok).toBe(true)
      await second.syncTeam(server.instanceId, teamId)
      const [check] = second.snapshot().byTeamId[teamId]!.myPendingEnrollment!.challenges
      const shown = await second.lockAndRevealSas(teamId, check!.approverDeviceId)
      if (!shown.ok) throw new Error('reveal failed')

      const { commits } = server.teams.get(teamId)!
      const before = commits.length
      expect(await readCode(owner, teamId, second)).toEqual({ ok: false, code: 'check_started' })
      expect(commits).toHaveLength(before)
      const approved = await checking.approveDeviceRequest({
        teamId,
        requestId,
        method: 'own-sas',
        confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
      })
      expect(approved.ok).toBe(true)
      expect((await second.answerSafetyCode(teamId, requestId, true)).ok).toBe(true)
      expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    },
  )

  it('approves nothing by code while the server takes no answer', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    drop = { path: /\/sas$/, how: { status: 409, body: '{"error":"restore_replay_mode"}' } }
    const refused = { ok: false, code: 'restore_replay_mode' }
    expect(await readCode(owner, teamId, second)).toMatchObject(refused)
    drop = null
    expect(requestsTo('/approve')).toEqual([])
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
  })

  it('takes no code of another form', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { requestId, qrPayload } = second.snapshot().byTeamId[teamId]!.myPendingEnrollment!
    const [body, secret] = qrPayload!.split('.')
    expect(secret).toHaveLength(22)
    const approve = (scannedQrPayload: string) =>
      owner.approveDeviceRequest({ teamId, requestId, method: 'own-qr', scannedQrPayload })
    for (const code of [
      body!,
      `${body}.`,
      `${body}.${secret}.${secret}`,
      `${body}.${secret!.slice(1)}`,
      `${body}.${secret}A`,
      `${body}.${secret}==`,
      `${body!.slice(0, -4)}.${secret}`,
    ]) {
      expect(await approve(code)).toEqual({ ok: false, code: 'invalid_code' })
    }
    expect(requestsTo('/sas')).toEqual([])
    expect(summaryOf(owner, teamId)?.lockState.level).toBe('none')
    expect((await approve(`  ${qrPayload}\n`)).ok).toBe(true)
  })

  it('keeps the secret of its code to itself, and only until it is in', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const second = await askingComputer(teamId)
    const { secret } = parseScanCode(codeOf(second, teamId)!)
    const forms = (['base64url', 'base64', 'hex'] as const).map((form) =>
      Buffer.from(secret).toString(form).replace(/=+$/, ''),
    )
    const shows = (text: string) => forms.some((form) => text.includes(form))
    const kept = async () => JSON.stringify(await secretsOf(secondDevDir, ownerId, teamId))
    expect(shows(await kept())).toBe(true)
    const told: unknown[] = []
    for (const path of [/\/devices\/requests\/[^/]+$/, /\/sas$/, /\/approve$/]) {
      drop = { path, how: 503 }
      told.push(await readCode(owner, teamId, second))
    }
    drop = null
    expect((await readCode(owner, teamId, second)).ok).toBe(true)
    await second.syncTeam(server.instanceId, teamId)
    expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    expect(shows(await kept())).toBe(false)
    const left = JSON.stringify([told, sent, said, second.snapshot(), owner.snapshot()])
    expect(shows(left)).toBe(false)
  })

  it.each(['it was taken out of the team', 'its keys did not open'] as const)(
    'shows no code after %s',
    async (what) => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const first = await askingComputer(teamId)
      await readCode(owner, teamId, first)
      await first.syncTeam(server.instanceId, teamId)
      const lost = (await secretsOf(secondDevDir, ownerId, teamId))!.device!
      let cipher = fakeCipher()
      if (what === 'its keys did not open') {
        const file = join(teamDir(secondDevDir, ownerId, teamId), 'secrets.enc.json')
        const { decrypt } = cipher
        const unread = readFileSync(file, 'utf8')
        cipher = {
          ...cipher,
          decrypt: async (value) => {
            if (unread.includes(value.toString('base64'))) throw new Error('This does not open')
            return decrypt(value)
          },
        }
      } else {
        expect((await owner.revokeDevice(teamId, lost.deviceId)).ok).toBe(true)
      }
      const second = makeManager(secondDevDir, ownerId, { cipher })
      await second.syncAllTeams()
      expect(summaryOf(second, teamId)?.myDeviceStatus).not.toBe('approved')
      for (let asked = 0; asked < 2; asked++) {
        expect((await second.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
        expect(codeOf(second, teamId)).toBeNull()
      }

      const team = server.teams.get(teamId)!
      const before = { state: team.state, commits: [...team.commits] }
      await approvedBy(ownerDir, teamId)
      await second.syncTeam(server.instanceId, teamId)
      expect(summaryOf(second, teamId)).toMatchObject({
        myDeviceStatus: 'pending-enroll',
        lockState: { level: 'alarm', reasonCode: 'invalid_signature' },
      })

      Object.assign(team, before)
      expect((await askAgain(second, teamId)).ok).toBe(true)
      expect(codeOf(second, teamId)).toBeNull()
      await letInByNumbers(owner, teamId, second)
      expect((await second.confirmMethod4Join(teamId, true)).ok).toBe(true)
      expect(summaryOf(second, teamId)?.myDeviceStatus).toBe('approved')
    },
  )

  it('takes a complete invite after it was taken out of the team', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    await owner.removeOrSuspendMember({ teamId, accountId: memberId, action: 'remove' })
    await member.syncAllTeams()
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')

    const invite = await owner.createInvite({ teamId, targetAccountId: memberId })
    if (!invite.ok) throw new Error('invite failed')
    expect((await member.joinAndEnrollFromInvite(invite.data.nativeLink!)).ok).toBe(true)
    const { requestId, qrPayload } = member.snapshot().byTeamId[teamId]!.myPendingEnrollment!
    expect(qrPayload).toBeNull()
    await owner.syncTeam(server.instanceId, teamId)
    const approval = { teamId, requestId, method: 'invite-link' } as const
    expect((await owner.approveDeviceRequest(approval)).ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
  })

  it('opens a project for its tasks once both chains check out, and asks nothing when locked', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
    expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
    expect(await member.openProject(generateUuidV4(), projectId, true)).toBeNull()

    // What was not read yet is not taken for a project without members or keys.
    const unread = await member.openProject(teamId, projectId)
    expect(unread).toMatchObject({ access: 'ready', chains: null, keys: {} })
    const first = (await member.openProject(teamId, projectId, true))!
    expect(first.access).toBe('ready')
    expect(first.chains!.newestTeam.head![0]).toBe(server.teams.get(teamId)!.state.head![0])
    const project = server.teams.get(teamId)!.projects.get(projectId)!
    expect(first.chains!.newestProject.head![0]).toBe(project.state.head![0])
    expect(Object.keys(first.keys)).toEqual([String(project.state.epoch)])

    sent.length = 0
    const again = (await member.openProject(teamId, projectId, true))!
    expect(sent.map((request) => request.replace(/.*\/(chain|envelopes)\/.*/, '$1'))).toEqual([
      'chain',
      'chain',
    ])
    expect(again.chains!.newestProject).toBe(first.chains!.newestProject)
    drop = { path: /.*/, how: 'network' }
    const offline = (await member.openProject(teamId, projectId, true))!
    expect(offline).toMatchObject({ access: 'ready', failed: { fromServer: false }, chains: null })
    expect((await member.openProject(teamId, projectId))!.chains!.newestProject).toBe(
      first.chains!.newestProject,
    )
    drop = null

    expect((await owner.removeProjectMember(teamId, projectId, memberId)).ok).toBe(true)
    const out = { access: 'no_access', chains: null }
    expect(await member.openProject(teamId, projectId, true)).toMatchObject(out)
    server.administrators.add(memberId)
    const shown = (await member.openProject(teamId, projectId, true))!
    expect(shown.access).toBe('no_access')
    expect(shown.chains!.newestProject.head![0]).toBe(project.state.head![0])
    const last = project.commits.at(-1)!
    project.commits.push({ ...last, seq: last.seq + 1 })
    expect((await member.openProject(teamId, projectId, true))!.access).toBe('locked')
    sent.length = 0
    expect(await member.openProject(teamId, projectId, true)).toMatchObject({
      access: 'locked',
      chains: null,
    })
    expect(sent).toEqual([])
  })

  describe('leaving a membership', () => {
    async function setup(cipher = fakeCipher()) {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'lead' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      const leftProject = vi.fn()
      const wiped = vi.fn()
      const member = makeManager(memberDir, memberId, { leftProject, wiped, cipher })
      await member.syncAllTeams()
      const team = server.teams.get(teamId)!
      const project = team.projects.get(projectId)!
      const input = {
        teamId,
        projectId,
        instanceId: server.instanceId,
        myAccountId: memberId,
        confirmedEmptyProjects: [],
      }
      return { owner, member, team, project, input, leftProject, wiped }
    }

    it('discovers a new computer while idle and retries a lone upload failure after restart', async () => {
      const {
        owner,
        member,
        input: { teamId, projectId },
      } = await setup()
      owner.stop()
      const next = makeManager(secondDevDir, memberId)
      expect((await next.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
      await member.syncTeam(server.instanceId, teamId)
      const requestId = member.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!.requestId
      const path = new RegExp('/projects/' + projectId + '/envelopes$')
      const writes = () => sent.filter((s) => path.test(s))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      let peer = makeManager(ownerDir, ownerId)
      const advance = async (ms: number) => {
        vi.advanceTimersByTime(ms)
        await peer.act(teamId, async () => ({ ok: true, data: undefined }))
      }
      try {
        await peer.syncAllTeams()
        sent.length = 0
        await advance(599_999)
        expect(sent).toEqual([])
        await advance(46_000)
        expect(sent).toEqual([
          `GET /api/v1/teams/${teamId}/chain/from/${peer.snapshot().byTeamId[teamId]!.summary.chainSeq + 1}`,
        ])
        drop = { path, how: 'network' }
        expect(
          (
            await member.approveDeviceRequest({
              teamId,
              requestId,
              method: 'own-qr',
              scannedQrPayload: codeOf(next, teamId)!,
            })
          ).ok,
        ).toBe(true)
        member.stop()
        next.stop()
        sent.length = 0
        await advance(646_000)
        expect(writes()).toHaveLength(1)
        expect(summaryOf(peer, teamId)?.connection).toBe('online')
        const pending = (await secretsOf(ownerDir, ownerId, teamId))!.projectBackfills![projectId]!
        expect(pending.retryAt).toBeGreaterThan(Date.now())
        peer.stop()
        drop = null
        peer = makeManager(ownerDir, ownerId)
        await peer.syncAllTeams()
        await advance(pending.retryAt! - Date.now() - 1)
        expect(writes()).toHaveLength(1)
        await advance(1)
        expect(writes()).toHaveLength(2)
        const done = (await secretsOf(ownerDir, ownerId, teamId))!.projectBackfills![projectId]!
        expect(done.pending).toEqual({})
        expect(done.retryAt).toBeUndefined()
        await advance(646_000)
        expect(writes()).toHaveLength(2)
      } finally {
        peer.stop()
        vi.useRealTimers()
      }
    })

    it('checks the team head on wake and never polls while suspended, offline or stopped', async () => {
      const {
        owner,
        member,
        input: { teamId },
      } = await setup()
      member.stop()
      owner.stop()
      let online = true
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const reader = makeManager(ownerDir, ownerId, { online: () => online })
      const drain = () => reader.act(teamId, async () => ({ ok: true, data: undefined }))
      try {
        await reader.syncAllTeams()
        sent.length = 0
        reader.suspend()
        vi.advanceTimersByTime(700_000)
        await drain()
        expect(sent).toEqual([])
        reader.resumed()
        await drain()
        expect(sent).toHaveLength(1)
        expect(sent[0]).toContain('/chain/from/')
        online = false
        vi.advanceTimersByTime(700_000)
        await drain()
        expect(sent).toHaveLength(1)
        await reader.syncAllTeams()
        expect(sent).toHaveLength(1)
        expect(summaryOf(reader, teamId)?.connection).toBe('offline')
        online = true
        await reader.syncAllTeams()
        expect(summaryOf(reader, teamId)?.connection).toBe('online')
        sent.length = 0
        vi.advanceTimersByTime(646_000)
        await drain()
        expect(sent).toHaveLength(1)
        reader.stop()
        vi.advanceTimersByTime(700_000)
        await drain()
        expect(sent).toHaveLength(1)
      } finally {
        reader.stop()
        vi.useRealTimers()
      }
    })

    it('loads an offline first team list once on resume', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      owner.stop()
      let online = false
      const fresh = makeManager(secondDevDir, ownerId, { online: () => online })
      sent.length = 0
      await fresh.syncAllTeams()
      expect(sent).toEqual([])
      online = true
      await Promise.all([fresh.resumed(), fresh.resumed()])
      expect(summaryOf(fresh, teamId)).toBeDefined()
      expect(sent.filter((s) => s === 'GET /api/v1/teams')).toHaveLength(1)
    })

    it('never schedules an offline first list retry after reading an empty list', async () => {
      let online = true
      const reader = makeManager(ownerDir, ownerId, { online: () => online })
      await reader.syncAllTeams()
      sent.length = 0
      online = false
      await reader.syncAllTeams()
      online = true
      await reader.resumed()
      expect(sent).toEqual([])
    })

    it.each(['limited', 'removed', 'network'])(
      'rechecks a team task without projects (%s)',
      async (reason) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await bootstrapTeam(owner)
        const tasks = server.teams.get(teamId)!.rekeyTasks
        tasks.push({
          id: generateUuidV4(),
          reason: 'wrap_limit',
          createdAt: new Date().toISOString(),
        })
        let posts = 0
        const removed = reason === 'removed'
        const delay = reason === 'network' ? 60_000 : 90_000
        between = async (path, forward) => {
          if (!path.endsWith('/chain') || ++posts > 1) return forward()
          if (reason === 'network') throw new TypeError('fetch failed')
          return Response.json({ error: 'rate_limited', retryAfter: 90 }, { status: 429 })
        }
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        const drain = () => owner.act(teamId, async () => ({ ok: true, data: undefined }))
        try {
          await owner.syncTeam(server.instanceId, teamId)
          expect(posts).toBe(1)
          if (removed) tasks.splice(0)
          vi.advanceTimersByTime(delay - 1)
          await drain()
          expect(posts).toBe(1)
          vi.advanceTimersByTime(1)
          await drain()
          expect(posts).toBe(removed ? 1 : 2)
          expect(summaryOf(owner, teamId)?.rekeyPending).toBe(false)
        } finally {
          owner.stop()
          vi.useRealTimers()
        }
      },
    )

    it.each(['unauthorized', 'device_not_allowed'])(
      'reports a refused last handoff: %s',
      async (code) => {
        const {
          owner,
          member,
          input: { teamId, projectId },
        } = await setup()
        owner.stop()
        const next = makeManager(secondDevDir, memberId)
        expect((await next.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
        await member.syncTeam(server.instanceId, teamId)
        const requestId = member.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!.requestId
        const path = new RegExp('/projects/' + projectId + '/envelopes$')
        drop = { path, how: 'network' }
        expect(
          (
            await member.approveDeviceRequest({
              teamId,
              requestId,
              method: 'own-qr',
              scannedQrPayload: codeOf(next, teamId)!,
            })
          ).ok,
        ).toBe(true)
        member.stop()
        next.stop()
        const peer = makeManager(ownerDir, ownerId)
        drop = {
          path,
          how: {
            status: code === 'unauthorized' ? 401 : 403,
            body: JSON.stringify({ error: code }),
          },
        }
        await peer.syncAllTeams()
        const summary = summaryOf(peer, teamId)
        if (code === 'unauthorized') expect(summary?.connection).toBe('signed-out')
        else expect(summary?.deviceNotAllowed).toBe(true)
        drop = null
        sent.length = 0
        clock += 120_000
        await peer.credentialsRestored('another-instance')
        expect(sent).toHaveLength(0)
        await Promise.all([
          peer.credentialsRestored(server.instanceId),
          peer.credentialsRestored(server.instanceId),
        ])
        if (code === 'unauthorized') {
          expect(summaryOf(peer, teamId)?.connection).toBe('online')
          expect(sent.filter((s) => s.startsWith('POST') && path.test(s))).toHaveLength(1)
        } else expect(sent).toHaveLength(0)
      },
    )

    it.each(['backoff', 'resume', 'removed'])(
      'checks for a late project key without a team head change (%s)',
      async (wake) => {
        const {
          owner,
          member,
          input: { teamId, projectId },
        } = await setup()
        owner.stop()
        const next = makeManager(secondDevDir, memberId)
        expect((await next.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
        await member.syncTeam(server.instanceId, teamId)
        const requestId = member.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!.requestId
        const path = new RegExp('/projects/' + projectId + '/envelopes$')
        drop = { path, how: 'network' }
        expect(
          (
            await member.approveDeviceRequest({
              teamId,
              requestId,
              method: 'own-qr',
              scannedQrPayload: codeOf(next, teamId)!,
            })
          ).ok,
        ).toBe(true)
        member.stop()
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        const name = () =>
          next.snapshot().byTeamId[teamId]?.projects.find((p) => p.projectId === projectId)?.name
        const drain = () => next.act(teamId, async () => ({ ok: true, data: undefined }))
        try {
          await next.syncAllTeams()
          expect(name()).not.toBe('Checkout')
          drop = null
          const peer = makeManager(ownerDir, ownerId)
          sent.length = 0
          await peer.syncAllTeams()
          expect(sent.filter((s) => path.test(s))).toHaveLength(1)
          peer.stop()
          sent.length = 0
          if (wake === 'removed') server.teams.get(teamId)!.projects.delete(projectId)
          if (wake === 'resume') {
            next.suspend()
            await next.resumed()
          } else {
            vi.advanceTimersByTime(59_999)
            await drain()
            expect(sent).toHaveLength(0)
            vi.advanceTimersByTime(1)
          }
          await drain()
          if (wake === 'removed') expect(name()).toBeUndefined()
          else expect(name()).toBe('Checkout')
          sent.length = 0
          vi.advanceTimersByTime(650_000)
          await drain()
          expect(sent.some((s) => s.includes('/envelopes/from'))).toBe(false)
        } finally {
          next.stop()
          vi.useRealTimers()
        }
      },
    )

    it('creates no background work for an account without teams', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const reader = makeManager(ownerDir, ownerId)
      try {
        await reader.syncAllTeams()
        sent.length = 0
        reader.suspend()
        reader.resumed()
        vi.advanceTimersByTime(3_600_000)
        expect(vi.getTimerCount()).toBe(0)
        expect(sent).toEqual([])
      } finally {
        reader.stop()
        vi.useRealTimers()
      }
    })

    it.each(['leave', 'revoke'])(
      'rechecks parked envelopes before confirming %s',
      async (action) => {
        const { member, input } = await setup()
        const { teamId, projectId } = input
        const next = makeManager(secondDevDir, memberId)
        expect((await next.startOwnDeviceEnrollment(teamId, server.instanceId)).ok).toBe(true)
        await member.syncTeam(server.instanceId, teamId)
        const requestId = member.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!.requestId
        const path = new RegExp('/projects/' + projectId + '/envelopes$')
        const full = { status: 409, body: '{"error":"team_conflict"}' }
        drop = { path, how: full }
        expect(
          (
            await member.approveDeviceRequest({
              teamId,
              requestId,
              method: 'own-qr',
              scannedQrPayload: codeOf(next, teamId)!,
            })
          ).ok,
        ).toBe(true)
        const writes = () => sent.filter((s) => path.test(s))
        await member.syncTeam(server.instanceId, teamId)
        await member.syncTeam(server.instanceId, teamId)
        expect(writes()).toHaveLength(3)
        member.stop()
        const restarted = makeManager(memberDir, memberId)
        await restarted.syncAllTeams()
        expect(writes()).toHaveLength(3)
        const { deviceId } = (await secretsOf(memberDir, memberId, teamId))!.device!
        if (action === 'leave') {
          expect((await restarted.leave({ ...input, confirmedEmptyProjects: null })).ok).toBe(true)
          expect(writes()).toHaveLength(3)
        }
        const depart = () =>
          action === 'leave' ? restarted.leave(input) : restarted.revokeDevice(teamId, deviceId)
        for (const [how, code] of [
          ['network', 'network'],
          [{ status: 409, body: '{"error":"restore_replay_mode"}' }, 'restore_replay_mode'],
          [{ status: 429, body: '{"error":"rate_limited","retryAfter":90}' }, 'rate_limited'],
        ] as const) {
          sent.length = 0
          drop = { path, how }
          expect(await depart()).toMatchObject({ ok: false, code })
          expect(writes()).toHaveLength(1)
          expect(sent.some((s) => s.endsWith('/leave') || s.endsWith('/chain'))).toBe(false)
          clock += 90_000
        }
        sent.length = 0
        drop = { path, how: full }
        expect(await depart()).toMatchObject({ ok: true })
        expect(writes()).toHaveLength(1)
        expect(sent.findIndex((s) => s.endsWith('/leave') || s.endsWith('/chain'))).toBeGreaterThan(
          sent.indexOf(writes()[0]!),
        )
      },
    )

    it('drops project keys and cache even for a lead but keeps the team and its other keys', async () => {
      const { member, input, leftProject, wiped, project } = await setup()
      const { teamId, projectId } = input
      const before = (await secretsOf(memberDir, memberId, teamId))!
      expect(before.projectKeys[projectId]).toBeDefined()
      expect((await member.leave(input)).ok).toBe(true)
      expect(sent).toContain(`POST /api/v1/teams/${teamId}/projects/${projectId}/leave`)
      expect(project.members.has(memberId)).toBe(false)
      expect(leftProject).toHaveBeenCalledWith(
        teamId,
        projectId,
        teamDir(memberDir, memberId, teamId),
      )
      expect(wiped).not.toHaveBeenCalled()
      const after = (await secretsOf(memberDir, memberId, teamId))!
      expect(after.teamKeys).toEqual(before.teamKeys)
      expect(after.device).toEqual(before.device)
      expect(after.projectKeys[projectId]).toBeUndefined()
      expect(after.offlineCache!.activations[projectId]).toBeUndefined()
      expect(after.offlineCache!.detail.projects).toEqual([])
      expect(member.snapshot().byTeamId[teamId]!.projects).toEqual([])
    })

    it('checks the current account and the projects that would become empty before leaving a team', async () => {
      const { member, input, project, team, wiped } = await setup()
      const { teamId, projectId } = input
      const leave = { ...input, projectId: null }
      const preview = { ...leave, confirmedEmptyProjects: null }
      expect(member.teamDirs(input)).toEqual([teamDir(memberDir, memberId, teamId)])
      expect(member.teamDirs({ ...input, myAccountId: ownerId })).toEqual([])
      expect(member.teamDirs({ ...input, instanceId: generateUuidV4() })).toEqual([])
      expect((await member.leave({ ...leave, myAccountId: ownerId })).ok).toBe(false)
      expect((await member.leave({ ...leave, instanceId: generateUuidV4() })).ok).toBe(false)
      expect(await member.leave(preview)).toEqual({ ok: true, data: [] })
      project.members.delete(ownerId)
      expect(await member.leave(leave)).toMatchObject({ ok: false, code: 'project_changed' })
      expect(await member.leave(preview)).toMatchObject({ ok: true, data: [{ id: projectId }] })
      expect(sent.some((line) => line.endsWith('/leave'))).toBe(false)
      expect((await member.leave({ ...leave, confirmedEmptyProjects: [projectId] })).ok).toBe(true)
      expect(sent).toContain(`POST /api/v1/teams/${teamId}/leave`)
      expect(team.members.has(memberId)).toBe(false)
      expect(wiped).toHaveBeenCalledWith(teamId, teamDir(memberDir, memberId, teamId))
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
      expect(member.snapshot().byTeamId[teamId]).toBeUndefined()
    })

    it.each(['team', 'project'])(
      'does not send a %s departure if the intent cannot be saved',
      async (scope) => {
        const { member, input } = await setup()
        const request = scope === 'team' ? { ...input, projectId: null } : input
        const write = vi
          .spyOn(jsonFile, 'writeFileAtomic')
          .mockRejectedValueOnce(new Error('disk full'))
        try {
          expect((await member.act(input.teamId, () => member.leave(request))).ok).toBe(false)
          expect(write).toHaveBeenCalled()
          expect(sent.some((line) => line.endsWith('/leave'))).toBe(false)
        } finally {
          write.mockRestore()
        }
        const scopeAfter = await member.openProject(input.teamId, input.projectId)
        expect(Object.keys(scopeAfter?.keys ?? {})).not.toHaveLength(0)
      },
    )

    async function setupTwoProjects() {
      const { owner, member, input, project, leftProject } = await setup()
      const { teamId, projectId } = input
      const made = await owner.createProject({
        teamId,
        name: 'Other',
        enableProjectRecovery: false,
      })
      if (!made.ok) throw new Error('create failed')
      const other = made.data.projectId
      const grant = { teamId, projectId: other, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(grant)).ok).toBe(true)
      await member.syncAllTeams()
      const before = (await secretsOf(memberDir, memberId, teamId))!
      expect(before.projectKeys[other]).toBeDefined()
      expect(before.projectKeys[projectId]).toBeDefined()
      return { member, input, project, other, before, leftProject }
    }

    it.each(['an offline list', 'a failed state write'])(
      'preserves a project and its outbox after a lost receipt and %s',
      async (failure) => {
        const { member, input, project, other, before, leftProject } = await setupTwoProjects()
        const { teamId, projectId } = input
        const dir = teamDir(memberDir, memberId, teamId)
        const store = new TaskStore(dir)
        const requestId = generateUuidV4()
        const pending: StoredSubmission = {
          version: 1,
          teamId,
          projectId,
          taskId: generateUuidV4(),
          requestId,
          command: 'claim',
          wish: 'claim',
          write: { method: 'POST', path: '/claim', key: requestId, body: '{}' },
          step: { seq: 1, hash: 'abc' },
          since: 1,
          lastSentAt: 2,
        }
        await store.writeSubmission(pending)
        const grant = project.members.get(memberId)!
        const original = jsonFile.writeFileAtomic
        const write = vi.spyOn(jsonFile, 'writeFileAtomic')
        let interrupted = false
        drop = { path: /\/leave$/, how: 'lost' }
        between = async (path, forward) => {
          if (!path.endsWith('/projects') || project.members.has(memberId)) return forward()
          if (failure === 'an offline list') {
            interrupted = true
            drop = { path: /.*/, how: 'network' }
            throw new TypeError('offline')
          }
          const response = await forward()
          write.mockImplementation(async (file, ...args) => {
            if (file === join(dir, 'state.json')) {
              interrupted = true
              drop = { path: /.*/, how: 'network' }
              throw new Error('disk full')
            }
            return original(file, ...args)
          })
          return response
        }
        try {
          expect((await member.act(teamId, () => member.leave(input))).ok).toBe(false)
          expect(interrupted).toBe(true)
          expect(project.members.has(memberId)).toBe(false)
          expect((await readTeamState(memberDir, STORAGE_KEY, memberId, teamId)).pendingLeave).toBe(
            projectId,
          )
        } finally {
          write.mockRestore()
          between = null
          member.stop()
        }

        const holdProject = vi.fn()
        for (const network of ['offline', 'online', 'online']) {
          drop = network === 'offline' ? { path: /.*/, how: 'network' } : null
          const restarted = makeManager(memberDir, memberId, { leftProject, holdProject })
          const detail = (await restarted.syncAllTeams()).byTeamId[teamId]
          expect(detail?.projects.map((p) => p.projectId)).toEqual([other])
          expect((await secretsOf(memberDir, memberId, teamId))?.projectKeys).toEqual(
            before.projectKeys,
          )
          expect(leftProject).not.toHaveBeenCalled()
          expect(await restarted.openProject(teamId, projectId, true)).toBeNull()
          expect((await restarted.openProject(teamId, other))?.keys).toEqual(
            before.projectKeys[other],
          )
          expect(await store.readSubmissions()).toEqual([pending])
          restarted.stop()
        }
        expect(holdProject).toHaveBeenCalledWith(dir, projectId)
        expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
        project.members.set(memberId, grant)
        const restored = makeManager(memberDir, memberId)
        await restored.syncAllTeams()
        expect((await restored.openProject(teamId, projectId))?.keys).toEqual(
          before.projectKeys[projectId],
        )
        expect(await store.readSubmissions()).toEqual([pending])
      },
    )

    it('keeps a missing project pending if sync goes offline after a lost leave receipt', async () => {
      const { member, input, project, other, before } = await setupTwoProjects()
      const { teamId, projectId } = input
      const grant = project.members.get(memberId)!
      const pending = async () =>
        (await readTeamState(memberDir, STORAGE_KEY, memberId, teamId)).pendingLeave
      drop = { path: /\/leave$/, how: 'lost' }
      between = async (path, forward) => {
        const response = await forward()
        if (path.endsWith('/projects') && !project.members.has(memberId)) {
          drop = { path: /.*/, how: 'network' }
        }
        return response
      }
      expect(await member.leave(input)).toMatchObject({ ok: false, code: 'network' })
      expect(project.members.has(memberId)).toBe(false)
      expect(drop.how).toBe('network')
      expect(await pending()).toBe(projectId)
      expect(member.snapshot().byTeamId[teamId]?.projects.map((p) => p.projectId)).toEqual([other])
      member.stop()
      between = null

      for (let start = 0; start < 2; start++) {
        const offline = makeManager(memberDir, memberId)
        const detail = (await offline.syncAllTeams()).byTeamId[teamId]
        expect(detail?.projects.map((p) => p.projectId)).toEqual([other])
        expect(await offline.openProject(teamId, projectId)).toBeNull()
        expect((await offline.openProject(teamId, other))?.keys).toEqual(before.projectKeys[other])
        expect(await pending()).toBe(projectId)
        offline.stop()
      }

      drop = null
      const blocked = fakeCipher()
      blocked.encrypt = async () => {
        throw new Error('Could not save')
      }
      const interrupted = makeManager(memberDir, memberId, { cipher: blocked })
      await interrupted.syncAllTeams()
      expect(await pending()).toBe(projectId)
      expect(await interrupted.openProject(teamId, projectId)).toBeNull()
      interrupted.stop()

      const online = makeManager(memberDir, memberId)
      await online.syncAllTeams()
      expect(await pending()).toBeUndefined()
      expect(online.snapshot().byTeamId[teamId]?.projects.map((p) => p.projectId)).toEqual([other])
      expect(await online.openProject(teamId, projectId)).toBeNull()
      expect((await online.openProject(teamId, other))?.keys).toEqual(before.projectKeys[other])
      expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)

      project.members.set(memberId, grant)
      await online.syncAllTeams()
      expect((await online.openProject(teamId, projectId))?.keys).toEqual(
        before.projectKeys[projectId],
      )
    })

    it.each(['team', 'project'])(
      'quarantines a %s across two offline starts if the first write after success fails',
      async (scope) => {
        const { member, input, other, before } = await setupTwoProjects()
        const { teamId, projectId } = input
        const whole = scope === 'team'
        const request = whole ? { ...input, projectId: null } : input
        const write = vi.spyOn(jsonFile, 'writeFileAtomic')
        between = async (path, forward) => {
          const response = await forward()
          if (path.endsWith('/leave')) write.mockRejectedValueOnce(new Error('disk full'))
          return response
        }
        try {
          expect(await member.act(teamId, () => member.leave(request))).toMatchObject({
            ok: true,
            cleanupPending: true,
          })
        } finally {
          member.stop()
          between = null
          write.mockRestore()
        }

        if (!whole) {
          const state = await readTeamState(memberDir, STORAGE_KEY, memberId, teamId)
          expect(state.clearingProject).toBe(projectId)
        }
        drop = { path: /.*/, how: 'network' }
        for (let start = 0; start < 2; start++) {
          const offline = makeManager(memberDir, memberId)
          const detail = (await offline.syncAllTeams()).byTeamId[teamId]
          if (whole) expect(detail).toBeUndefined()
          else {
            expect(detail?.projects.map((p) => p.projectId)).toEqual([other])
            expect((await offline.openProject(teamId, other))?.keys).toEqual(
              before.projectKeys[other],
            )
          }
          expect((await offline.openProject(teamId, projectId))?.keys ?? {}).toEqual({})
          offline.stop()
        }
        const online = makeManager(memberDir, memberId)
        drop = null
        await online.syncAllTeams()
        const after = await secretsOf(memberDir, memberId, teamId)
        if (whole) {
          expect(summaryOf(online, teamId)).toBeUndefined()
          expect(after).toBeNull()
        } else {
          expect(after?.projectKeys[projectId]).toBeUndefined()
          expect(after?.projectKeys[other]).toEqual(before.projectKeys[other])
          expect(after?.teamKeys).toEqual(before.teamKeys)
        }
        expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
      },
    )

    it('restores access after checking a pending request that never reached the server', async () => {
      const { member, input } = await setup()
      const { teamId, projectId } = input
      const before = (await secretsOf(memberDir, memberId, teamId))!
      between = async (path, forward) => {
        if (!path.endsWith('/leave')) return forward()
        cpSync(memberDir, secondDevDir, { recursive: true })
        throw new TypeError('offline')
      }
      expect((await member.leave(input)).ok).toBe(false)
      member.stop()
      between = null
      const restarted = makeManager(secondDevDir, memberId)
      drop = { path: /\/projects$/, how: 'network' }
      await restarted.syncAllTeams()
      expect(restarted.snapshot().byTeamId[teamId]?.projects).toEqual([])
      expect((await restarted.openProject(teamId, projectId))?.keys ?? {}).toEqual({})
      drop = null
      await restarted.syncAllTeams()
      expect((await restarted.openProject(teamId, projectId))?.keys).toEqual(
        before.projectKeys[projectId],
      )
      expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
    })

    it('remembers a confirmed project departure across a failed write and an offline restart', async () => {
      const cipher = fakeCipher()
      const { member, input, leftProject, project } = await setup(cipher)
      const { teamId, projectId } = input
      const before = (await secretsOf(memberDir, memberId, teamId))!
      cipher.encrypt = async () => {
        throw new Error('Could not save')
      }
      const result = await member.act(teamId, () => member.leave(input))
      expect(project.members.has(memberId)).toBe(false)
      expect(result).toMatchObject({ ok: true, cleanupPending: true })
      expect(leftProject).toHaveBeenCalled()
      expect(member.snapshot().byTeamId[teamId]!.projects).toEqual([])
      member.stop()
      drop = { path: /.*/, how: 'network' }
      const restarted = makeManager(memberDir, memberId)
      await restarted.syncAllTeams()
      const after = (await secretsOf(memberDir, memberId, teamId))!
      expect(after.projectKeys[projectId]).toBeUndefined()
      expect(after.teamKeys).toEqual(before.teamKeys)
      expect(restarted.snapshot().byTeamId[teamId]!.projects).toEqual([])
      expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
    })

    it('handles a legacy cache without losing unrelated keys or reporting a refusal', async () => {
      const { member, input, leftProject } = await setup()
      const { teamId, projectId } = input
      const saved = (await secretsOf(memberDir, memberId, teamId))!
      const { projects, resources } = saved.offlineCache!.detail
      Object.assign(saved, { offlineCache: { projects, resources } })
      await writeTeamSecrets(memberDir, STORAGE_KEY, memberId, teamId, fakeCipher(), saved)
      expect(await member.act(teamId, () => member.leave(input))).toEqual({ ok: true, data: [] })
      expect(leftProject).toHaveBeenCalled()
      const after = (await secretsOf(memberDir, memberId, teamId))!
      expect(after.projectKeys[projectId]).toBeUndefined()
      expect(after.teamKeys).toEqual(saved.teamKeys)
      expect(after.offlineCache?.detail.projects ?? []).toEqual([])
    })

    it('keeps run records but does not list a departed team again offline', async () => {
      const { member, input } = await setup()
      const { teamId } = input
      const dir = join(teamDir(memberDir, memberId, teamId), 'task-runs')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'saved.json'), '{}')
      expect((await member.leave({ ...input, projectId: null })).ok).toBe(true)
      member.stop()
      drop = { path: /.*/, how: 'network' }
      const restarted = makeManager(memberDir, memberId)
      await restarted.syncAllTeams()
      expect(readdirSync(dir)).toEqual(['saved.json'])
      expect(summaryOf(restarted, teamId)).toBeUndefined()
    })

    it('retries a blocked team wipe locally without another departure', async () => {
      const { member, input, team, wiped } = await setup()
      const { teamId } = input
      const obstacle = join(teamDir(memberDir, memberId, teamId), 'secrets.enc.blocked')
      mkdirSync(obstacle)
      const reply = await member.act(teamId, () => member.leave({ ...input, projectId: null }))
      expect(team.members.has(memberId)).toBe(false)
      expect(reply).toMatchObject({ ok: true, cleanupPending: true })
      expect(wiped).toHaveBeenCalled()
      expect(summaryOf(member, teamId)).toBeUndefined()
      rmSync(obstacle, { recursive: true })
      drop = { path: /.*/, how: 'network' }
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)).toBeUndefined()
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
      expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
    })

    it('does not turn a lost receipt or a later refusal into a confirmed departure', async () => {
      const { member, input, project } = await setup()
      drop = { path: /\/leave$/, how: 'lost' }
      expect(await member.leave(input)).toMatchObject({ ok: false, code: 'network' })
      expect(project.members.has(memberId)).toBe(false)
      drop = null
      expect(await member.leave(input)).toMatchObject({ ok: false, code: 'not_found' })
      const saved = (await secretsOf(memberDir, memberId, input.teamId))!
      expect(saved.projectKeys[input.projectId]).toBeDefined()
      expect(sent.filter((line) => line.endsWith('/leave'))).toHaveLength(1)
    })

    it('checks earlier projects again if another lead leaves while later projects are read', async () => {
      const { member, input, project, team } = await setup()
      const id = generateUuidV4()
      team.projects.set(id, { ...project, id, members: new Map(project.members) })
      const leave = { ...input, projectId: null }
      expect(await member.leave({ ...leave, confirmedEmptyProjects: null })).toEqual({
        ok: true,
        data: [],
      })
      between = (path, forward) => {
        if (path.endsWith('/' + id + '/members')) project.members.delete(ownerId)
        return forward()
      }
      expect(await member.leave(leave)).toMatchObject({ ok: false, code: 'project_changed' })
      expect(sent.some((line) => line.endsWith('/leave'))).toBe(false)
    })

    it('explains who must take over without asking for a forced removal', async () => {
      const { owner, member, input, project } = await setup()
      const leave = { ...input, projectId: null }
      expect(await owner.leave({ ...leave, myAccountId: ownerId })).toMatchObject({
        ok: false,
        code: 'team_owner',
      })
      project.members.get(ownerId)!.role = 'member'
      for (const request of [leave, input]) {
        expect(await member.leave(request)).toMatchObject({
          ok: false,
          code: 'last_lead',
          projectIds: [input.projectId],
        })
      }
      project.members.delete(ownerId)
      expect(await member.leave(input)).toMatchObject({ ok: false, code: 'last_member' })
      expect(sent.some((line) => line.endsWith('/leave'))).toBe(false)
    })

    it('keeps the keys on a refusal, a frozen team or an unrecognized answer', async () => {
      const { member, input, team, wiped, leftProject } = await setup()
      const { teamId } = input
      const leave = { ...input, projectId: null }
      const saved = await secretsOf(memberDir, memberId, teamId)
      team.restoreReplayMode = true
      expect(await member.leave(leave)).toMatchObject({ ok: false, code: 'restore_replay_mode' })
      team.restoreReplayMode = false
      for (const error of [
        'team_owner',
        'last_member',
        'last_lead',
        'restore_replay_mode',
        'device_not_allowed',
        'not_found',
      ]) {
        const status = error === 'not_found' ? 404 : error === 'device_not_allowed' ? 403 : 409
        drop = { path: /\/leave$/, how: { status, body: JSON.stringify({ error }) } }
        const request = error === 'last_member' ? input : leave
        expect(await member.leave(request)).toMatchObject({ ok: false, code: error })
      }
      drop = {
        path: /\/leave$/,
        how: { status: 200, body: JSON.stringify({ accountId: ownerId }) },
      }
      expect((await member.leave(input)).ok).toBe(false)
      const kept = (await secretsOf(memberDir, memberId, teamId))!
      expect(kept.teamKeys).toEqual(saved!.teamKeys)
      expect(kept.projectKeys).toEqual(saved!.projectKeys)
      expect(wiped).not.toHaveBeenCalled()
      expect(leftProject).not.toHaveBeenCalled()
    })
  })

  it('keeps the keys and lists of a locked project while it is unlisted', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId, resourceId } = await teamWithContent(owner)
    const stopped = await owner.withdrawResourceVersion({
      teamId,
      projectId,
      resourceId,
      version: 1,
      scope: 'project',
      resourceScope: 'team',
      reason: 'superseded',
      mode: 'block-new',
    })
    expect(stopped.ok).toBe(true)
    const member = await addMember(owner, teamId, memberDir, memberId)
    const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
    expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
    await member.syncAllTeams()
    const state = await readTeamState(memberDir, STORAGE_KEY, memberId, teamId)
    state.projectLockStates[projectId] = { level: 'locked' }
    await writeTeamState(memberDir, STORAGE_KEY, memberId, teamId, state)
    expect((await owner.removeProjectMember(teamId, projectId, memberId)).ok).toBe(true)
    await member.syncAllTeams()
    const kept = (await secretsOf(memberDir, memberId, teamId))!
    expect(kept.projectKeys).toHaveProperty(projectId)
    expect(kept.offlineCache!.activations).toHaveProperty(projectId)
    expect(kept.offlineCache!.withdrawals).toHaveProperty(projectId)
  })

  it('says that the member is no longer in a project once their own list was read without it', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId, resourceId } = await teamWithContent(owner)
    const stopped = await owner.withdrawResourceVersion({
      ...{ teamId, projectId, resourceId, version: 1 },
      ...{ scope: 'project', resourceScope: 'team', reason: 'superseded', mode: 'block-new' },
    })
    expect(stopped.ok).toBe(true)
    await addMember(owner, teamId, memberDir, memberId)
    const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
    expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
    const leftProject = vi.fn()
    await makeManager(memberDir, memberId, { leftProject }).syncAllTeams()
    expect(leftProject).not.toHaveBeenCalled()
    const listsKept = async () => {
      const cache = (await secretsOf(memberDir, memberId, teamId))!.offlineCache!
      return [cache.activations, cache.withdrawals].map((lists) => projectId in lists)
    }
    expect(await listsKept()).toEqual([true, true])

    // The app is closed meanwhile.
    expect((await owner.removeProjectMember(teamId, projectId, memberId)).ok).toBe(true)
    const member = makeManager(memberDir, memberId, { leftProject })
    const refused = { status: 404, body: '{"error":"not_found"}' }
    for (const how of ['network', 503, refused] as const) {
      drop = { path: /\/projects$/, how }
      await member.syncAllTeams()
    }
    // First nobody can tell that the server is being restored, then it says so.
    const team = server.teams.get(teamId)!
    team.restoreReplayMode = true
    drop = { path: /\/teams$/, how: 503 }
    await member.syncAllTeams()
    drop = null
    await member.syncAllTeams()
    expect(leftProject).not.toHaveBeenCalled()
    expect((await secretsOf(memberDir, memberId, teamId))!.projectKeys).toHaveProperty(projectId)
    expect(await listsKept()).toEqual([true, true])
    team.restoreReplayMode = false
    await member.syncAllTeams()
    const dir = teamDir(memberDir, memberId, teamId)
    expect(leftProject).toHaveBeenCalledExactlyOnceWith(teamId, projectId, dir)
    expect((await secretsOf(memberDir, memberId, teamId))!.projectKeys).toEqual({})
    expect(await listsKept()).toEqual([false, false])

    // Nothing is deleted at the word of a server whose record of the team did not check out.
    const newest = team.commits.at(-1)!
    team.commits.push({ ...newest, seq: newest.seq + 1 })
    await member.syncAllTeams()
    team.commits.pop()
    await member.syncAllTeams()
    expect(summaryOf(member, teamId)?.lockState.level).toBe('alarm')
    expect(leftProject).toHaveBeenCalledTimes(1)
  })

  it('keeps the keys of a project that the member led', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const project = server.teams.get(teamId)!.projects.get(projectId)!
    server.teams.get(teamId)!.projects.delete(projectId)
    const leftProject = vi.fn()
    await makeManager(ownerDir, ownerId, { leftProject }).syncAllTeams()
    expect(leftProject).toHaveBeenCalled()
    const kept = (await secretsOf(ownerDir, ownerId, teamId))!
    expect(kept.projectKeys).toHaveProperty(projectId)
    expect(kept.offlineCache!.activations).toHaveProperty(projectId)
    server.teams.get(teamId)!.projects.set(projectId, project)
  })

  const refusedAs = (error: string, status = 403) => ({
    status,
    body: JSON.stringify({ error }),
  })

  it.each([
    ['device_not_allowed', { connection: 'partial', deviceNotAllowed: true }],
    ['reauth_required', { connection: 'signed-out' }],
  ] as const)('takes %s for no word about the team, and tells what to do', async (error, shown) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const online = contentOf(owner, teamId)
    // Everything, then only what the server closes to a computer that was shut out.
    for (const path of [/\/teams\/[^/]+\//, /\/(?:rekey|requests|envelopes|withdrawals)(?:\/|$)/]) {
      drop = { path, how: refusedAs(error) }
      await owner.syncTeam(server.instanceId, teamId)
      expect(summaryOf(owner, teamId)).toMatchObject({ ...shown, myDeviceStatus: 'approved' })
      expect(contentOf(owner, teamId)).toEqual(online)
    }
    drop = { path: /\/chain\/from\//, how: refusedAs(error) }
    expect(await owner.syncTeam(server.instanceId, teamId)).toMatchObject({ code: error })
    expect(await owner.openProject(teamId, projectId, true)).toMatchObject({
      access: 'ready',
      failed: { errorCode: error },
    })
    expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(summaryOf(owner, teamId)?.connection).toBe('online')
    expect(summaryOf(owner, teamId)?.deviceNotAllowed).toBeUndefined()
  })

  it('checks a pending restore every ten minutes and on demand alongside other retries', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId: paused } = await bootstrapTeam(owner, 'Restoring')
    const { teamId: busy } = await bootstrapTeam(owner, 'Busy')
    between = async (path, forward) => {
      if (path.includes(paused + '/chain/from/'))
        return Response.json({ error: 'restore_replay_mode' }, { status: 409 })
      if (path.endsWith(busy + '/members')) return new Response('', { status: 503 })
      return forward()
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      await owner.syncAllTeams()
      expect(summaryOf(owner, paused)?.missingInRestore).toBe(true)
      const checks = vi.spyOn(owner, 'syncTeam')
      for (let minute = 1; minute <= 10; minute++) {
        checks.mockClear()
        vi.advanceTimersByTime(60_000)
        await vi.waitFor(() => expect(checks.mock.calls.some(([, id]) => id === busy)).toBe(true))
        await checks.mock.results.at(-1)!.value
        await owner.act(busy, async () => ({ ok: true, data: undefined }))
        expect(checks.mock.calls.some(([, id]) => id === paused)).toBe(minute === 10)
      }
      sent.length = 0
      await owner.syncTeam(server.instanceId, paused)
      await owner.syncAllTeams()
      expect(sent.filter((r) => r.includes(paused + '/chain/from/'))).toHaveLength(2)
      between = null
      await owner.syncTeam(server.instanceId, paused)
      expect(summaryOf(owner, paused)?.connection).toBe('online')
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks about a team that shut this computer out when it is opened, and not by the clock', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId: shut } = await bootstrapTeam(owner, 'Shut')
    const { teamId: busy } = await bootstrapTeam(owner, 'Busy')
    let isBusy = true
    between = async (path, forward) => {
      const { status, body } = refusedAs('device_not_allowed')
      if (path.includes(shut)) return new Response(body, { status })
      return isBusy && path.endsWith('/members') ? new Response('', { status: 503 }) : forward()
    }
    const asked = (teamId: string) => sent.filter((request) => request.includes(teamId)).length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await owner.syncAllTeams()
      expect(summaryOf(owner, shut)?.deviceNotAllowed).toBe(true)
      expect(summaryOf(owner, busy)?.connection).toBe('partial')
      const passes = vi.spyOn(owner, 'syncTeam')
      for (const minute of [1, 2, 3]) {
        sent.length = 0
        isBusy = minute < 3
        vi.advanceTimersByTime(60_000)
        await vi.waitFor(() => expect(passes).toHaveBeenCalledTimes(minute))
        await passes.mock.results.at(-1)!.value
        // The sync shows what it read before its turn ends.
        await owner.act(busy, async () => ({ ok: true, data: undefined }))
        expect(asked(busy)).toBeGreaterThan(0)
        expect(asked(shut)).toBe(0)
      }
      expect(summaryOf(owner, busy)?.connection).toBe('online')
      expect(vi.getTimerCount()).toBe(0)

      owner.setActiveTeam(busy)
      expect(passes).toHaveBeenCalledTimes(3)
      owner.setActiveTeam(shut)
      await vi.waitFor(() => expect(passes).toHaveBeenCalledTimes(4))
      await passes.mock.results.at(-1)!.value
      expect(asked(shut)).toBeGreaterThan(0)
      expect(vi.getTimerCount()).toBe(0)
      between = null
      await owner.syncAllTeams()
      expect(summaryOf(owner, shut)).toMatchObject({ connection: 'online' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends an invite once more after a second when the server was only busy', async () => {
    const waits: number[] = []
    const wait = async (ms: number) => void waits.push(ms)
    const owner = makeManager(ownerDir, ownerId, { wait })
    const { teamId } = await bootstrapTeam(owner)
    let refusals = 0
    const refuse = (times: number, retryAfter: number) => {
      refusals = 0
      sent.length = 0
      waits.length = 0
      between = async (path, forward) =>
        path.endsWith('/invites') && sent.at(-1)!.startsWith('POST') && refusals++ < times
          ? Response.json({ error: 'rate_limited', retryAfter }, { status: 429 })
          : forward()
    }
    const posts = () => sent.filter((r) => r.startsWith('POST') && r.endsWith('/invites')).length

    refuse(1, 1)
    expect((await owner.createInvite({ teamId })).ok).toBe(true)
    expect([posts(), waits]).toEqual([2, [1_000]])
    refuse(9, 1)
    expect((await owner.createInvite({ teamId })).ok).toBe(false)
    expect([posts(), waits]).toEqual([2, [1_000]])
    refuse(9, 1_800)
    expect((await owner.createInvite({ teamId })).ok).toBe(false)
    expect([posts(), waits]).toEqual([1, []])
  })

  it('tells which of its limits a new team or project has reached', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    drop = { path: /\/(?:teams|projects)$/, how: refusedAs('quota_exceeded', 409) }
    const created = await owner.createProject({ teamId, name: 'B', enableProjectRecovery: false })
    expect(created).toEqual({ ok: false, code: 'project_limit' })
    await expect(bootstrapTeam(owner)).rejects.toThrow('team_limit')
  })

  it('learns the receipt key that the server has now when it opens a project for its tasks', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId } = await teamWithContent(owner)
    const earlier = earlierCopy()
    await earlier.syncTeam(server.instanceId, teamId)
    const open = async (renew = false) =>
      (await earlier.openProject(teamId, projectId, true, renew))!
    const unasked = { path: /\/api\/v1\/instance$/, how: 'network' } as const
    const offline = { access: 'ready', failed: { fromServer: false }, chains: null }

    // Its records do not say so yet, but the receipt of a task may.
    server.changeReceiptKey()
    expect((await open()).receiptKeys.map(toBase64)).not.toContain(server.receiptKeys.receiptPk)
    drop = unasked
    expect(await open(true)).toMatchObject(offline)
    drop = null
    expect((await open(true)).receiptKeys.map(toBase64)).toContain(server.receiptKeys.receiptPk)

    server.changeReceiptKey()
    expect((await owner.rotateScopeKeys(teamId, projectId)).ok).toBe(true)
    drop = unasked
    expect(await open()).toMatchObject(offline)
    drop = null
    const now = await open()
    expect(now).toMatchObject({ access: 'ready', failed: null })
    expect(now.receiptKeys.map(toBase64)).toContain(server.receiptKeys.receiptPk)

    // Without any key nothing can be checked, and that is no alarm.
    server.receiptKeys = { receiptPk: '', receiptVerifyKeys: [] }
    expect(await open(true)).toMatchObject(offline)
  })

  it('says what a run loads only from lists that it has just read whole', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId, projectId, resourceId } = await teamWithContent(owner)
    const shared = { teamId, scope: 'team', resourceId } as const
    await owner.publishResourceVersion({ ...shared, kind: 'skill', name: 'Review', body: 'v2' })
    // Another computer of the owner's, which does not know what is withdrawn next.
    const earlier = earlierCopy()
    await earlier.syncAllTeams()
    const before = await earlier.runContent(teamId, projectId)
    expect(before).toMatchObject({
      policyVersion: 3,
      modelOrigins: [{ origin: 'https://ai.shanque.example' }],
      table: 1,
      latest: { activations: 1, teamWithdrawals: 1, projectWithdrawals: 0 },
    })
    expect(before!.resources).toMatchObject([
      { resource: { version: 1, body: 'c' }, withdrawn: null, newerVersion: 2 },
    ])

    const withdrawn = await owner.withdrawResourceVersion({
      ...shared,
      resourceScope: 'team',
      version: 1,
      reason: 'security',
      mode: 'security-stop',
    })
    expect(withdrawn.ok).toBe(true)
    for (const path of [/\/withdrawals$/, /\/chain\/from\/\d+$/, /\/teams$/]) {
      drop = { path, how: 'network' }
      expect(await earlier.runContent(teamId, projectId)).toBeNull()
    }
    // A run that goes on needs no list of model services to hear of what was withdrawn.
    drop = { path: /\/model-origins$/, how: 'network' }
    expect(await earlier.runContent(teamId, projectId)).toMatchObject({ modelOrigins: null })
    drop = null
    const after = await earlier.runContent(teamId, projectId)
    expect(after!.latest.teamWithdrawals).toBe(2)
    expect(after!.resources).toMatchObject([
      { resource: { version: 1 }, withdrawn: { mode: 'security-stop', fromScope: 'team' } },
    ])
    access = 'closed'
    expect(await earlier.runContent(teamId, projectId)).toBeNull()
  })

  describe('once the server went back to a backup', () => {
    const DAY = 24 * 60 * 60_000

    /** Takes the newest version of each record off the server. Returns what puts each one back. */
    function lose(teamId: string, ...records: string[]) {
      const { objects } = server.teams.get(teamId)!
      return records.map((record) => {
        const versions = objects.get(record)!
        const newest = versions.pop()!
        return () => void versions.push(newest)
      })
    }

    /** Publishes one more version of a skill of the team, and has these projects use it. */
    async function useNewVersion(
      owner: TeamManager,
      { teamId, resourceId }: { teamId: string; resourceId: string },
      body: string,
      ...projectIds: string[]
    ) {
      const made = await owner.publishResourceVersion({
        ...{ teamId, scope: 'team', kind: 'skill', name: 'Review', body, resourceId },
      })
      if (!made.ok) throw new Error('publish failed')
      const { version, digestHex } = made.data
      const entries = [{ resourceId, scope: 'team' as const, version, digestHex }]
      for (const projectId of projectIds) {
        const activated = await owner.activateProjectResources({ teamId, projectId, entries })
        if (!activated.ok) throw new Error('activation failed')
      }
    }

    /** Agrees to go on with all that is older. */
    const goOn = (manager: TeamManager, teamId: string) =>
      manager.acceptRolledBack(teamId, rolledBackItems(manager.snapshot().byTeamId[teamId]!))

    async function syncAndAccept(manager: TeamManager, teamId: string) {
      await manager.syncAllTeams()
      expect(await goOn(manager, teamId)).toEqual({ ok: true, data: undefined })
    }

    async function stopVersion(
      owner: TeamManager,
      { teamId, resourceId }: { teamId: string; resourceId: string },
      version: number,
    ) {
      const stopped = await owner.withdrawResourceVersion({
        ...{ teamId, scope: 'team', resourceId, resourceScope: 'team', version },
        ...{ reason: 'security', mode: 'security-stop' },
      })
      expect(stopped.ok).toBe(true)
    }

    it('keeps stopped team content out of a new member snapshot', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      await stopVersion(owner, content, 1)
      const member = await addMember(owner, content.teamId, memberDir, memberId)
      expect(member.snapshot().byTeamId[content.teamId]!.resources).not.toContainEqual(
        expect.objectContaining({ resourceId: content.resourceId, body: 'c' }),
      )
      expect(server.teams.get(content.teamId)!.wraps.has(`team:3:${content.resourceId}:1`)).toBe(
        false,
      )
    })

    it('keeps a historical stop in force after accepting an earlier list', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      await stopVersion(owner, content, 1)
      lose(teamId, `team:5:${teamId}`)
      await syncAndAccept(owner, teamId)
      await addMember(owner, teamId, memberDir, memberId)
      expect(server.teams.get(teamId)!.wraps.has(`team:3:${resourceId}:1`)).toBe(false)
    })

    it('defers active content after an unread withdrawal list and retries the same read', async () => {
      const waits: number[] = []
      const owner = makeManager(ownerDir, ownerId, {
        wait: async (ms) => {
          waits.push(ms)
        },
      })
      const { teamId, resourceId } = await teamWithContent(owner)
      drop = { path: /objects\/wraps/, how: 'network' }
      await addMember(owner, teamId, memberDir, memberId)
      drop = { path: /withdrawals/, how: 503 }
      await owner.syncAllTeams()
      const shared = () => server.teams.get(teamId)!.wraps.has(`team:3:${resourceId}:1`)
      expect(shared()).toBe(false)
      drop = null
      let limited = -1
      between = async (path, forward) => {
        if (limited >= 0 || !path.includes('/withdrawals')) return forward()
        limited = sent.length - 1
        return Response.json({ error: 'rate_limited', retryAfter: 19 }, { status: 429 })
      }
      await owner.syncAllTeams()
      expect(waits).toEqual([19_000])
      expect(sent[limited + 1]).toBe(sent[limited])
      expect(shared()).toBe(true)
    })

    it('honors a project block on a team version for new readers', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      expect(
        (
          await owner.withdrawResourceVersion({
            ...content,
            scope: 'project',
            resourceScope: 'team',
            version: 1,
            reason: 'superseded',
            mode: 'block-new',
          })
        ).ok,
      ).toBe(true)
      await addMember(owner, teamId, memberDir, memberId)
      expect(server.teams.get(teamId)!.wraps.has(`team:3:${resourceId}:1`)).toBe(false)
    })

    it('shares only the replacement selected by the project', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'current', projectId)
      const member = await addMember(owner, teamId, memberDir, memberId)
      expect(server.teams.get(teamId)!.wraps.has(`team:3:${resourceId}:1`)).toBe(false)
      expect(member.snapshot().byTeamId[teamId]!.resources).toContainEqual(
        expect.objectContaining({ resourceId, version: 2, body: 'current' }),
      )
    })

    it('shares the project stop notice without its stopped content', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const scope = { teamId, projectId, scope: 'project' } as const
      const skill = await owner.publishResourceVersion({
        ...scope,
        kind: 'skill',
        name: 'Build',
        body: 'stopped',
      })
      if (!skill.ok) throw new Error('publish failed')
      const { resourceId, version, digestHex } = skill.data
      const entries = [{ resourceId, version, digestHex, scope: 'project' as const }]
      expect((await owner.activateProjectResources({ teamId, projectId, entries })).ok).toBe(true)
      expect(
        (
          await owner.withdrawResourceVersion({
            ...scope,
            resourceId,
            version,
            resourceScope: 'project',
            reason: 'security',
            mode: 'security-stop',
          })
        ).ok,
      ).toBe(true)
      const member = await addMember(owner, teamId, memberDir, memberId)
      expect(
        (
          await owner.setProjectMemberRole({
            teamId,
            projectId,
            accountId: memberId,
            role: 'member',
          })
        ).ok,
      ).toBe(true)
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { withdrawn: { mode: 'security-stop' }, resource: null },
      ])
    })

    it('resumes active content within a 120 request minute', { timeout: 180_000 }, async () => {
      const waits: number[] = []
      let remaining = 120
      const owner = makeManager(ownerDir, ownerId, {
        wait: async (ms) => {
          waits.push(ms)
          remaining = 120
        },
      })
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      for (let version = 2; version < 122; version++)
        await useNewVersion(owner, content, String(version))
      await useNewVersion(owner, content, 'current', projectId)
      drop = { path: /objects\/wraps/, how: 'network' }
      const member = await addMember(owner, teamId, memberDir, memberId)
      expect(
        (
          await owner.setProjectMemberRole({
            teamId,
            projectId,
            accountId: memberId,
            role: 'member',
          })
        ).ok,
      ).toBe(true)
      drop = null
      sent.length = 0
      const limited: number[] = []
      between = async (path, forward) => {
        // Other requests on the same account fill the first window just before the write.
        if (!limited.length && path.endsWith('/objects/wraps')) remaining = 0
        if (remaining-- > 0) return forward()
        limited.push(sent.length - 1)
        return Response.json({ error: 'rate_limited', retryAfter: 37 }, { status: 429 })
      }
      for (let minute = 0; minute < 3; minute++) {
        remaining = 120
        await owner.syncAllTeams()
      }
      between = null
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { resource: { body: 'current' } },
      ])
      expect(waits).toEqual([37_000])
      expect(sent[limited[0]! + 1]).toBe(sent[limited[0]!])
      expect(sent.some((path) => path.includes(resourceId) && path.endsWith('/versions/1'))).toBe(
        false,
      )
    })

    it('shares active team and project versions with a new member', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const firstTeam = owner
        .snapshot()
        .byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)!
      await useNewVersion(owner, content, 'newer')
      const skill = { teamId, projectId, scope: 'project', kind: 'skill', name: 'Build' } as const
      const first = await owner.publishResourceVersion({ ...skill, body: 'active' })
      if (!first.ok) throw new Error('publish failed')
      const id = first.data.resourceId
      const second = await owner.publishResourceVersion({ ...skill, resourceId: id, body: 'next' })
      if (!second.ok) throw new Error('update failed')
      const entries = [
        { resourceId, scope: 'team' as const, version: 1, digestHex: firstTeam.digestHex },
        { resourceId: id, scope: 'project' as const, version: 1, digestHex: first.data.digestHex },
      ]
      expect((await owner.activateProjectResources({ teamId, projectId, entries })).ok).toBe(true)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { resource: { body: 'c' } },
        { resource: { body: 'active' } },
      ])
      const { wraps } = server.teams.get(teamId)!
      expect(wraps.has(`proj:${projectId}:3:${id}:2`)).toBe(false)
      expect(wraps.has(`team:3:${resourceId}:1`)).toBe(true)
      expect(wraps.has(`team:3:${resourceId}:2`)).toBe(false)
      expect(member.snapshot().byTeamId[teamId]!.resources).not.toContainEqual(
        expect.objectContaining({ body: 'newer' }),
      )
      await owner.syncAllTeams()
      sent.length = 0
      await owner.syncAllTeams()
      expect(sent.filter((path) => path.includes('/versions/1'))).toEqual([])
    })

    it('retries missing wraps on sync and leaves current wraps alone', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      drop = { path: /objects\/wraps/, how: 'network' }
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      drop = null
      expect(await member.runContent(teamId, projectId)).toBeNull()
      await makeManager(ownerDir, ownerId).syncAllTeams()
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { resource: { body: 'c' } },
      ])
      sent.length = 0
      await owner.syncAllTeams()
      expect(sent.filter((path) => path.includes('/objects/wraps'))).toEqual([])
    })

    it('shares accepted lists and resources after a restore', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'newer', projectId)
      await stopVersion(owner, content, 2)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await member.syncAllTeams()
      lose(teamId, `team:3:${resourceId}`, `proj:${projectId}:4:${projectId}`, `team:5:${teamId}`)
      server.teams.get(teamId)!.wraps.clear()
      await syncAndAccept(owner, teamId)
      await syncAndAccept(member, teamId)
      expect((await member.runContent(teamId, projectId))?.resources).toMatchObject([
        { resource: { body: 'c' } },
      ])
    })

    async function newProjectMember(owner: TeamManager, teamId: string, projectId: string) {
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await member.syncAllTeams()
      return member
    }

    it.each([
      ['without the published version', { storedVersion: 1 }, 1],
      ['without the stored version', { publishedVersion: 2 }, 1],
      ['ahead of the verified chain', { publishedVersion: 3, storedVersion: 1 }, 1],
      ['on both attempts', { publishedVersion: 2, storedVersion: 1 }, 2],
    ] as const)('list gap stops on a conflict %s', async (_, versions, limit) => {
      server.listGaps = true
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
      expect(disabled.ok).toBe(true)
      const key = `proj:${projectId}:4:${projectId}`
      lose(teamId, key)
      await syncAndAccept(owner, teamId)

      const path = `/api/v1/teams/${teamId}/projects/${projectId}`
      const attempts: number[] = []
      sent.length = 0
      between = async (_path, forward) => {
        if (sent.at(-1) !== `PUT ${path}/activations`) return forward()
        attempts.push(sent.length - 1)
        // Break a faulty retry loop and fail the request-count assertion below.
        if (attempts.length > limit) return new Response(null, { status: 400 })
        return Response.json({ error: 'version_conflict', ...versions }, { status: 409 })
      }
      expect((await owner.republishRestoredList(teamId, projectId, 'activations')).ok).toBe(false)
      expect(attempts).toHaveLength(limit)
      if (limit === 2) {
        const reads = sent.slice(attempts[0]! + 1, attempts[1])
        expect(reads.some((request) => request.startsWith(`GET ${path}/chain/from/`))).toBe(true)
        expect(reads).toContain(`GET ${path}/activations`)
      }
      expect(server.teams.get(teamId)!.objects.get(key)!.at(-1)!.version).toBe(1)
    })

    it('list gap reads a concurrent signed publication instead of replacing it', async () => {
      server.listGaps = true
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const entry = (await owner.runContent(teamId, projectId))!.resources[0]!.entry
      const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
      expect(disabled.ok).toBe(true)
      const other = earlierCopy()
      await other.syncAllTeams()
      const key = `proj:${projectId}:4:${projectId}`
      const [restore] = lose(teamId, key)
      await syncAndAccept(owner, teamId)
      let published = false
      const put = `PUT /api/v1/teams/${teamId}/projects/${projectId}/activations`
      sent.length = 0
      between = async (_, forward) => {
        const writing = sent.at(-1) === put
        const response = await forward()
        if (writing && response.status === 409) {
          between = null
          restore!()
          const changed = await other.activateProjectResources({
            teamId,
            projectId,
            entries: [entry],
          })
          published = changed.ok
        }
        return response
      }
      const result = await owner.republishRestoredList(teamId, projectId, 'activations')
      expect(published).toBe(true)
      expect(result.ok).toBe(false)
      expect(sent.filter((r) => r === put)).toHaveLength(2) // One from each computer.
      expect(owner.snapshot().byTeamId[teamId]!.restoredLists ?? []).toEqual([])
      expect(await owner.runContent(teamId, projectId)).toMatchObject({
        table: 3,
        resources: [{ entry }],
      })
    })

    it.each(['original', 'legacy cache'])(
      'list gap restores reviewed lists after a restart with the %s',
      async (copy) => {
        server.listGaps = true
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        const target = { teamId, projectId, scope: 'project' as const }
        const skill = await owner.publishResourceVersion({
          ...target,
          kind: 'skill',
          name: 'Local',
          body: 'old',
        })
        if (!skill.ok) throw new Error('publish failed')
        const blocked = await owner.withdrawResourceVersion({
          ...target,
          resourceId: skill.data.resourceId,
          resourceScope: 'project',
          version: 1,
          reason: 'superseded',
          mode: 'block-new',
        })
        expect(blocked.ok).toBe(true)
        await stopVersion(owner, content, 1)
        const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
        expect(disabled.ok).toBe(true)
        const team = server.teams.get(teamId)!
        const project = team.projects.get(projectId)!
        const records = [
          { key: `team:5:${teamId}`, projectId: null, kind: 'withdrawals' },
          { key: `proj:${projectId}:5:${projectId}`, projectId, kind: 'withdrawals' },
          { key: `proj:${projectId}:4:${projectId}`, projectId, kind: 'activations' },
        ] as const
        const originals = records.map(({ key }) => team.objects.get(key)!.at(-1)!)
        const legacy = copy === 'legacy cache'
        if (legacy) {
          const saved = (await secretsOf(ownerDir, ownerId, teamId))!
          const lists = saved.offlineCache!
          for (const list of [
            lists.activations[projectId]!,
            lists.withdrawals.team!,
            lists.withdrawals[projectId]!,
          ]) {
            Reflect.deleteProperty(list, 'original')
          }
          await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)
        }
        lose(teamId, ...records.map((r) => r.key))
        await syncAndAccept(owner, teamId)
        owner.stop()
        const restarted = makeManager(ownerDir, ownerId)
        await restarted.syncAllTeams()
        for (const [index, record] of records.entries()) {
          const { key, projectId: scope, kind } = record
          const chain = scope ? project : team
          const before = chain.commits.length
          const { version, header, ciphertext, signature } = originals[index]!
          if (legacy) {
            expect(await restarted.republishRestoredList(teamId, scope, kind)).toMatchObject({
              ok: false,
              code: 'list_original_needed',
            })
            expect(chain.commits).toHaveLength(before)
            expect(team.objects.get(key)!.at(-1)?.version ?? 0).toBe(version - 1)
          }
          const restored = legacy
            ? await restarted.rebuildRestoredList(teamId, scope, kind, version)
            : await restarted.republishRestoredList(teamId, scope, kind)
          expect(restored).toMatchObject({ ok: true })
          const current = team.objects.get(key)!.at(-1)!
          expect(chain.commits).toHaveLength(before + Number(legacy))
          if (legacy) expect(current.version).toBe(version + 1)
          else expect(current).toMatchObject({ version, header, ciphertext, signature })
        }
        expect(restarted.snapshot().byTeamId[teamId]!.restoredLists ?? []).toEqual([])
        const member = await newProjectMember(restarted, teamId, projectId)
        const run = await member.runContent(teamId, projectId)
        expect(run?.resources).toEqual([])
        expect(run?.withdrawn.get(`team:${resourceId}:1`)).toMatchObject({
          mode: 'security-stop',
          fromScope: 'team',
        })
        expect(run?.withdrawn.get(`project:${skill.data.resourceId}:1`)).toMatchObject({
          mode: 'block-new',
          fromScope: 'project',
        })
        expect(run?.withdrawn.size).toBe(3)
      },
    )

    it.each(['team', 'project'] as const)(
      'republishes a restored %s withdrawal list with the earlier stop for new members',
      async (scope) => {
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        const target = { ...content, scope, resourceScope: 'team' as const }
        const stop = { version: 1, reason: 'security', mode: 'security-stop' } as const
        expect((await owner.withdrawResourceVersion({ ...target, ...stop })).ok).toBe(true)
        const key = scope === 'team' ? `team:5:${teamId}` : `proj:${projectId}:5:${projectId}`
        lose(teamId, key)
        await syncAndAccept(owner, teamId)

        // Version 1 remains active in the table, but its stop now lives only on this computer.
        await useNewVersion(owner, content, 'newer')
        const block = { version: 2, reason: 'superseded', mode: 'block-new' } as const
        expect((await owner.withdrawResourceVersion({ ...target, ...block })).ok).toBe(true)
        const stored = server.teams.get(teamId)!.objects.get(key)!
        expect(stored.map((r) => r.version)).toEqual(scope === 'team' ? [1, 3] : [2])

        const member = await newProjectMember(owner, teamId, projectId)
        const run = await member.runContent(teamId, projectId)
        expect(run?.withdrawn.get(`team:${resourceId}:1`)).toEqual({
          mode: 'security-stop',
          reason: 'security',
          fromScope: scope,
        })
        expect(run?.withdrawn.get(`team:${resourceId}:2`)).toEqual({
          mode: 'block-new',
          reason: 'superseded',
          fromScope: scope,
        })
        expect(run?.withdrawn.size).toBe(3) // Also includes the team's original block on S.
      },
    )

    it('list gap republishes each list only on a computer that read its original', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const skill = await owner.publishResourceVersion({
        teamId,
        projectId,
        scope: 'project',
        kind: 'skill',
        name: 'Project review',
        body: 'review',
      })
      if (!skill.ok) throw new Error('publish failed')
      await stopVersion(owner, content, 1)
      const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
      expect(disabled.ok).toBe(true)

      // Only the other computer saw the first project list before it was lost.
      const other = earlierCopy()
      await other.syncAllTeams()
      const blocked = await other.withdrawResourceVersion({
        teamId,
        projectId,
        resourceId: skill.data.resourceId,
        scope: 'project',
        resourceScope: 'project',
        version: 1,
        reason: 'superseded',
        mode: 'block-new',
      })
      expect(blocked.ok).toBe(true)
      lose(
        teamId,
        `team:5:${teamId}`,
        `proj:${projectId}:5:${projectId}`,
        `proj:${projectId}:4:${projectId}`,
      )
      const pending = () => owner.snapshot().byTeamId[teamId]!.restoredLists ?? []
      await owner.syncAllTeams()
      expect(pending()).toEqual([])
      expect((await goOn(owner, teamId)).ok).toBe(true)
      await syncAndAccept(other, teamId)
      const lists = [
        { projectId, kind: 'withdrawals' },
        { projectId: null, kind: 'withdrawals' },
        { projectId, kind: 'activations' },
      ] as const
      expect(pending()).toHaveLength(lists.length)
      sent.length = 0
      expect(await owner.republishRestoredList(teamId, projectId, 'withdrawals')).toMatchObject({
        ok: false,
        code: 'list_original_needed',
      })
      expect(await owner.rebuildRestoredList(teamId, projectId, 'withdrawals', 1)).toMatchObject({
        ok: false,
        code: 'list_withdrawals_incomplete',
      })
      // An ordinary edit also replaces the entire list. It must not skip the same check.
      expect(
        await owner.withdrawResourceVersion({
          teamId,
          projectId,
          scope: 'project',
          resourceScope: 'team',
          resourceId,
          version: 1,
          reason: 'security',
          mode: 'security-stop',
        }),
      ).toMatchObject({ ok: false, code: 'list_original_needed' })
      const path = `/api/v1/teams/${teamId}/projects/${projectId}/withdrawals`
      expect(sent).not.toContain(`PUT ${path}`)
      expect(server.teams.get(teamId)!.objects.get(`proj:${projectId}:5:${projectId}`)).toEqual([])
      for (const list of lists) {
        expect(pending()).toContainEqual(expect.objectContaining(list))
        const device = list === lists[0] ? other : owner
        const publish = () => device.republishRestoredList(teamId, list.projectId, list.kind)
        expect((await publish()).ok).toBe(true)
        if (device === other) await owner.syncAllTeams()
        expect(pending()).not.toContainEqual(expect.objectContaining(list))
        expect((await publish()).ok).toBe(false)
      }
      expect(pending()).toEqual([])

      const member = await newProjectMember(owner, teamId, projectId)
      const run = await member.runContent(teamId, projectId)
      expect(run).toMatchObject({
        latest: { activations: 3, teamWithdrawals: 3, projectWithdrawals: 2 },
        resources: [],
      })
      expect(run?.withdrawn.get(`team:${resourceId}:1`)).toMatchObject({
        mode: 'security-stop',
        fromScope: 'team',
      })
      expect(run?.withdrawn.get(`project:${skill.data.resourceId}:1`)).toMatchObject({
        mode: 'block-new',
        fromScope: 'project',
      })
    })

    it('list gap rebuilds an unseen activation table only at its reviewed version', async () => {
      server.listGaps = true
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const other = earlierCopy()
      await other.syncAllTeams()
      const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
      expect(disabled.ok).toBe(true)
      const key = `proj:${projectId}:4:${projectId}`
      lose(teamId, key)
      await syncAndAccept(other, teamId)
      sent.length = 0
      expect(
        await other.activateProjectResources({ teamId, projectId, entries: [] }),
      ).toMatchObject({
        ok: false,
        code: 'list_original_needed',
      })
      expect(await other.republishRestoredList(teamId, projectId, 'activations')).toMatchObject({
        ok: false,
        code: 'list_original_needed',
      })
      const rebuild = (version: number) =>
        other.rebuildRestoredList(teamId, projectId, 'activations', version)
      expect((await rebuild(1)).ok).toBe(false)
      expect(sent.some((r) => r.startsWith('PUT ') && r.endsWith('/activations'))).toBe(false)
      expect((await other.createInvite({ teamId })).ok).toBe(true)
      expect((await rebuild(2)).ok).toBe(true)
      const member = await newProjectMember(other, teamId, projectId)
      expect(await member.runContent(teamId, projectId)).toMatchObject({ table: 3, resources: [] })
    })

    it('list gap keeps a digest-only stop pending until signed history returns', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const entry = (await owner.runContent(teamId, projectId))!.resources[0]!.entry
      const disabled = await owner.activateProjectResources({ teamId, projectId, entries: [] })
      expect(disabled.ok).toBe(true)
      await useNewVersion(owner, content, 'newer')
      owner.stop()

      // Older clients kept the digest but no target. The old version is no longer active
      // and has left the latest-resource snapshot.
      const saved = (await secretsOf(ownerDir, ownerId, teamId))!
      const cache = saved.offlineCache!
      expect(cache.activations[projectId]!.entries).toEqual([])
      expect(cache.detail.resources.some((r) => r.digestHex === entry.digestHex)).toBe(false)
      const name = `team:${entry.digestHex}`
      const stop = { reason: 'security', mode: 'security-stop' } as const
      saved.withdrawnContent = { [name]: stop }
      await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)

      const history = server.teams.get(teamId)!.objects.get(`team:3:${resourceId}`)!
      const original = history.shift()!
      const waits: number[] = []
      const restarted = makeManager(ownerDir, ownerId, {
        wait: async (ms) => void waits.push(ms),
      })
      await restarted.syncAllTeams()
      const publish = () =>
        restarted.withdrawResourceVersion({
          teamId,
          scope: 'team',
          resourceScope: 'team',
          resourceId,
          version: 2,
          reason: 'superseded',
          mode: 'block-new',
        })
      sent.length = 0
      expect(await publish()).toMatchObject({ ok: false, code: 'list_withdrawals_incomplete' })
      expect(sent).not.toContain(`PUT /api/v1/teams/${teamId}/withdrawals`)
      const pending = (await secretsOf(ownerDir, ownerId, teamId))!.withdrawnContent!
      expect(pending[name]).toMatchObject(stop)

      history.unshift({ ...original, signature: toBase64(new Uint8Array(64)) })
      expect(await publish()).toMatchObject({ ok: false, code: 'list_withdrawals_incomplete' })
      expect(sent).not.toContain(`PUT /api/v1/teams/${teamId}/withdrawals`)
      history[0] = original
      // A long history can span a request window. Restarting the scan on each manual
      // attempt would never reach the matching resource near the end of the search.
      let limited = -1
      between = async (path, forward) => {
        if (limited >= 0 || !path.endsWith(`/resources/${resourceId}/versions/1`)) return forward()
        limited = sent.length - 1
        return Response.json({ error: 'rate_limited', retryAfter: 23 }, { status: 429 })
      }
      expect((await publish()).ok).toBe(true)
      expect(waits).toEqual([23_000])
      expect(sent[limited + 1]).toBe(sent[limited])
      between = null
      const restored = (await secretsOf(ownerDir, ownerId, teamId))!.withdrawnContent!
      expect(restored[name]?.target).toEqual({ scope: 'team', resourceId, version: 1 })
      const member = await newProjectMember(restarted, teamId, projectId)
      const run = await member.runContent(teamId, projectId)
      expect(run?.withdrawn.get(`team:${resourceId}:1`)).toMatchObject(stop)
      expect(run?.withdrawn.get(`team:${resourceId}:2`)).toMatchObject({ mode: 'block-new' })
    })

    it('republishes withdrawals without applying an old stop to a reused number', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)
      lose(teamId, `team:3:${resourceId}`, `proj:${projectId}:4:${projectId}`, `team:5:${teamId}`)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement', projectId)
      await stopVersion(owner, content, 1)

      const member = await newProjectMember(owner, teamId, projectId)
      const run = await member.runContent(teamId, projectId)
      expect(run?.withdrawn.get(`team:${resourceId}:1`)).toMatchObject({ mode: 'security-stop' })
      expect(run?.resources).toMatchObject([
        { resource: { body: 'replacement', version: 2 }, withdrawn: null },
      ])
    })

    it('republishes a deactivated entry only on explicit activation after a restart', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId, resourceId } = await teamWithContent(owner)
      const entry = (await owner.runContent(teamId, projectId))!.resources[0]!.entry
      expect(entry).toMatchObject({ resourceId, version: 1 })
      const project = { teamId, projectId }
      expect((await owner.activateProjectResources({ ...project, entries: [] })).ok).toBe(true)
      lose(teamId, `proj:${projectId}:4:${projectId}`)
      await syncAndAccept(owner, teamId)
      owner.stop()

      const restarted = makeManager(ownerDir, ownerId)
      await restarted.syncAllTeams()
      expect(await restarted.runContent(teamId, projectId)).toMatchObject({ resources: [] })
      expect(contentOf(restarted, teamId).resources).toContainEqual({
        name: 'Review',
        version: 1,
        active: false,
        withdrawn: null,
      })
      const enabled = await restarted.activateProjectResources({ ...project, entries: [entry] })
      expect(enabled.ok).toBe(true)
      expect(await restarted.runContent(teamId, projectId)).toMatchObject({
        table: 3,
        resources: [{ entry, resource: { body: 'c' }, withdrawn: null }],
      })
    })

    it('republishes a missing repository under its original ID and refreshes on conflict', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const repo = {
        teamId,
        projectId,
        hostType: 'gitlab' as const,
        remoteUrl: 'git@git.shanque.example:mobile/app.git',
      }
      const registered = await owner.registerProjectRepo(repo)
      if (!registered.ok) throw new Error('register failed')
      const { repoId } = registered.data
      const record = `proj:${projectId}:2:${repoId}`
      lose(teamId, record)
      await syncAndAccept(owner, teamId)
      const other = earlierCopy()
      await other.syncAllTeams()
      expect(await owner.registerProjectRepo({ ...repo, defaultBranch: 'main' })).toMatchObject({
        ok: true,
        data: { repoId },
      })
      const stale = await other.registerProjectRepo({ ...repo, defaultBranch: 'stale' })
      expect(stale.ok).toBe(false)
      expect(other.snapshot().byTeamId[teamId]!.projects[0]!.repo).toMatchObject({
        repoId,
        version: 2,
        defaultBranch: 'main',
      })
      expect(server.teams.get(teamId)!.objects.get(record)).toHaveLength(1)
    })

    it('republishes project info, repository and activations after a gap for new members', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const project = { teamId, projectId }
      const update = (name: string) => owner.updateProjectMetadata({ ...project, name })
      const register = (defaultBranch: string) =>
        owner.registerProjectRepo({
          ...project,
          hostType: 'gitlab',
          remoteUrl: 'git@git.shanque.example:mobile/app.git',
          defaultBranch,
        })
      const deactivate = () => owner.activateProjectResources({ ...project, entries: [] })
      const first = await register('main')
      if (!first.ok) throw new Error('register failed')
      const { repoId } = first.data
      expect((await register('lost')).ok).toBe(true)
      expect((await update('Lost')).ok).toBe(true)
      expect((await deactivate()).ok).toBe(true)
      const keys = [`1:${projectId}`, `2:${repoId}`, `4:${projectId}`].map(
        (key) => `proj:${projectId}:${key}`,
      )
      lose(teamId, ...keys)
      await syncAndAccept(owner, teamId)
      expect((await owner.runContent(teamId, projectId))?.table).toBe(1)
      expect((await update('Restored')).ok).toBe(true)
      expect(await register('release')).toMatchObject({ ok: true, data: { repoId } })
      expect((await deactivate()).ok).toBe(true)
      for (const key of keys) {
        const stored = server.teams.get(teamId)!.objects.get(key)!
        expect(stored.map((r) => r.version)).toEqual([1, 3])
      }

      const member = await newProjectMember(owner, teamId, projectId)
      expect(member.snapshot().byTeamId[teamId]!.projects).toMatchObject([
        { name: 'Restored', repo: { repoId, version: 3, defaultBranch: 'release' } },
      ])
      expect(await member.runContent(teamId, projectId)).toMatchObject({ table: 3, resources: [] })
      expect((await register('next')).ok).toBe(true)
      await member.syncAllTeams()
      expect(member.snapshot().byTeamId[teamId]!.projects[0]!.repo).toMatchObject({
        repoId,
        version: 4,
        defaultBranch: 'next',
      })
    })

    it('1 goes on with the older content that is left once the user agreed to all of it', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId, resourceId } = await teamWithContent(owner)
      const goBack = server.backUp()
      const publish = (name: string, body: string, id?: string) =>
        owner.publishResourceVersion({
          ...{ teamId, scope: 'team', kind: 'skill', name, body },
          ...(id ? { resourceId: id } : {}),
        })
      const withdraw = (version: number) =>
        owner.withdrawResourceVersion({
          ...{ teamId, scope: 'team', resourceId, resourceScope: 'team', version },
          ...{ reason: 'security', mode: 'security-stop' },
        })
      const newer = await publish('Review', 'v2', resourceId)
      const added = await publish('Added', 'c')
      if (!newer.ok || !added.ok) throw new Error('publish failed')
      const { digestHex } = newer.data
      const entries = [{ resourceId, scope: 'team' as const, version: 2, digestHex }]
      const activate = () => owner.activateProjectResources({ teamId, projectId, entries })
      for (const act of [activate, () => withdraw(1), () => withdraw(2)]) {
        expect((await act()).ok).toBe(true)
      }
      server.restore(goBack)
      await owner.syncTeam(server.instanceId, teamId)
      const inTeam = { projectId: null }
      const wentBack: TeamRolledBackItem[] = [
        { ...inTeam, kind: 'withdrawals', id: teamId, known: 3, found: 1 },
        { ...inTeam, kind: 'resource', id: added.data.resourceId, known: 1, found: 0 },
        { ...inTeam, kind: 'resource', id: resourceId, known: 2, found: 1 },
        { projectId, kind: 'activations', id: projectId, known: 2, found: 1 },
      ]
      const shown = () => owner.snapshot().byTeamId[teamId]!
      expect(rolledBackItems(shown())).toEqual(wentBack)

      // The records have to be whole first, and then it is up to the user.
      const refused = (code: string) => ({ ok: false, code })
      expect(await owner.acceptRolledBack(teamId, wentBack)).toEqual(refused('records_missing'))
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
      server.restoring = false
      expect(await owner.resyncScope(teamId)).toEqual(refused('scope_locked'))
      const some = wentBack.slice(1)
      expect(await owner.acceptRolledBack(teamId, some)).toEqual(refused('rolled_back_changed'))
      expect(rolledBackItems(shown())).toEqual(wentBack)
      expect(await owner.acceptRolledBack(teamId, wentBack)).toEqual({ ok: true, data: undefined })

      for (const manager of [owner, makeManager(ownerDir, ownerId)]) {
        await manager.syncAllTeams()
        const { summary, projects } = manager.snapshot().byTeamId[teamId]!
        expect([summary, ...projects].map((s) => s.lockState.level)).toEqual(['none', 'none'])
        // What is known to be withdrawn stays so, even if the server does not know it any more.
        expect(contentOf(manager, teamId).resources).toEqual([
          { name: 'S', version: 1, active: false, withdrawn: 'block-new' },
          { name: 'Review', version: 1, active: false, withdrawn: 'security-stop' },
        ])
      }
      expect(await owner.runContent(teamId, projectId)).toMatchObject({
        latest: { activations: 1, teamWithdrawals: 1, projectWithdrawals: 0 },
        resources: [{ resource: { version: 1 }, withdrawn: { mode: 'security-stop' } }],
      })
      // The new version 2 is another one than the one that was withdrawn.
      expect(await publish('Review', 'again', resourceId)).toMatchObject({ data: { version: 2 } })
      expect(contentOf(owner, teamId).resources?.[1]).toMatchObject({ version: 2, withdrawn: null })
      server.legacyObjectVersions = true
      expect(await withdraw(1)).toEqual(refused('list_rolled_back'))
      expect(await activate()).toEqual(refused('list_rolled_back'))
      expect(rolledBackItems(shown())).toEqual([])
    })

    it('1 shows no newer version once the user agreed, even if the older one does not open', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId, resourceId } = await teamWithContent(owner)
      const goBack = server.backUp()
      // The older version was wrapped before this member had any key.
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      const newer = await owner.publishResourceVersion({
        ...{ teamId, scope: 'team', kind: 'skill', name: 'Review', body: 'v2', resourceId },
      })
      if (!newer.ok) throw new Error('publish failed')
      const { digestHex } = newer.data
      const entries = [{ resourceId, scope: 'team' as const, version: 2, digestHex }]
      const activated = await owner.activateProjectResources({ teamId, projectId, entries })
      expect(activated.ok).toBe(true)
      await member.syncAllTeams()

      server.restore(goBack)
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
      server.restoring = false
      await member.syncAllTeams()
      const reviews = () => contentOf(member, teamId).resources?.filter((r) => r.name === 'Review')
      expect(reviews()).toMatchObject([{ version: 2 }])
      const wentBack = rolledBackItems(member.snapshot().byTeamId[teamId]!)
      expect(wentBack.map(({ kind, found }) => [kind, found])).toEqual([
        ['resource', 1],
        ['activations', 1],
      ])
      const done = { ok: true, data: undefined }
      expect(await member.acceptRolledBack(teamId, wentBack)).toEqual(done)
      expect(reviews()).toEqual([])
      await member.syncAllTeams()
      expect(reviews()).toEqual([])
      expect(summaryOf(member, teamId)).toMatchObject({ connection: 'online' })
    })

    it('1 keeps a stopped version stopped when the server brings it back', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'bad', projectId)
      await stopVersion(owner, content, 2)

      // The server has all three only as they were before, and then two of them again.
      const lists = [`proj:${projectId}:4:${projectId}`, `team:5:${teamId}`]
      const [version, table] = lose(teamId, `team:3:${resourceId}`, ...lists)
      await owner.syncAllTeams()
      expect(await goOn(owner, teamId)).toEqual({ ok: true, data: undefined })
      version!()
      table!()
      const loaded = async () => (await owner.runContent(teamId, projectId))!.resources
      expect(await loaded()).toMatchObject([
        { entry: { version: 2 }, withdrawn: { mode: 'security-stop', fromScope: 'team' } },
      ])
      const shown = { version: 2, active: false, withdrawn: 'security-stop' }
      expect(contentOf(owner, teamId).resources?.[1]).toMatchObject(shown)

      // The same text published again is a version of its own, which nobody has stopped.
      await useNewVersion(owner, content, 'bad', projectId)
      expect(await loaded()).toMatchObject([{ entry: { version: 3 }, withdrawn: null }])
    })

    it.each([
      { seen: false, published: 'before confirmation' },
      { seen: true, published: 'before confirmation' },
      { seen: false, published: 'after confirmation' },
      { seen: true, published: 'after confirmation' },
      { seen: false, published: 'after upgrade' },
    ])(
      '1 keeps a stopped version withdrawn across restores (seen: $seen, replacement $published)',
      async ({ seen, published }) => {
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        const away = seen ? null : earlierCopy()
        await useNewVersion(owner, content, 'original', projectId)
        await stopVersion(owner, content, 2)
        const computer = away ?? earlierCopy()
        await useNewVersion(owner, content, 'current', projectId)
        await computer.syncAllTeams()

        const skill = `team:3:${resourceId}`
        const table = `proj:${projectId}:4:${projectId}`
        const stops = `team:5:${teamId}`
        const [, stoppedOne, , itsTable] = lose(teamId, skill, skill, table, table, stops)
        const replaced = published === 'before confirmation'
        if (replaced) {
          await syncAndAccept(owner, teamId)
          await useNewVersion(owner, content, 'replacement')
        }
        await computer.syncAllTeams()
        expect(rolledBackItems(computer.snapshot().byTeamId[teamId]!)).toContainEqual({
          kind: 'resource',
          id: resourceId,
          projectId: null,
          known: 3,
          found: replaced ? 2 : 1,
        })
        expect(summaryOf(computer, teamId)?.lockState.reasonCode).toBe('content_rolled_back')
        expect((await goOn(computer, teamId)).ok).toBe(true)
        expect(summaryOf(computer, teamId)?.lockState.level).toBe('none')

        if (published === 'after upgrade') {
          // An older app accepted version 1 without marking the missing digest.
          const saved = (await secretsOf(secondDevDir, ownerId, teamId))!
          const entries = saved.offlineCache!.withdrawals.team!.entries
          delete entries.find((e) => e.resourceId === resourceId)!.digestHex
          await writeTeamSecrets(secondDevDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)
        }
        if (!replaced) await useNewVersion(computer, content, 'replacement')
        // Only a computer that read the original can tell the replacement apart.
        const { resources } = computer.snapshot().byTeamId[teamId]!
        expect(resources.find((r) => r.resourceId === resourceId)).toMatchObject({
          version: 2,
          body: 'replacement',
          withdrawn: seen ? null : { mode: 'security-stop' },
        })

        lose(teamId, skill)
        await syncAndAccept(computer, teamId)
        stoppedOne!()
        itsTable!()
        await syncAndAccept(computer, teamId)
        expect(await computer.runContent(teamId, projectId)).toMatchObject({
          resources: [
            { resource: { version: 2, body: 'original' }, withdrawn: { mode: 'security-stop' } },
          ],
        })
      },
    )

    it('distinguishes a replacement of an inactive withdrawn version', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      const backup = server.backUp()
      await useNewVersion(owner, content, 'original')
      await stopVersion(owner, content, 2)
      const current = () =>
        owner
          .snapshot()
          .byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId && r.version === 2)
      expect(current()).toMatchObject({ body: 'original', withdrawn: { mode: 'security-stop' } })
      server.restore(backup)
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
      server.restoring = false
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement')
      expect(current()).toMatchObject({ body: 'replacement', withdrawn: null })
    })

    it.each(['reused number', 'conflicting digests'])(
      'keeps a number-only stop when a later table looks conclusive (%s)',
      async (cause) => {
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        await useNewVersion(owner, content, 'original', projectId)
        await stopVersion(owner, content, 2)
        const cache = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!
        const stop = (copy: typeof cache) =>
          copy.withdrawals.team!.entries.find((e) => e.resourceId === resourceId)!
        const table = cache.activations[projectId]!
        const entry = table.entries[0]!
        const other = { ...entry, digestHex: 'f'.repeat(64) }
        const ambiguous = structuredClone(cache)
        if (cause === 'reused number') {
          ambiguous.activations[projectId]!.entries = [other]
        } else {
          ambiguous.activations[generateUuidV4()] = { ...table, entries: [other] }
        }
        delete stop(ambiguous).digestHex
        noteDigests(ambiguous)
        expect(stop(ambiguous).digestHex).toBeNull()
        delete stop(cache).digestHex
        noteDigests(cache, ambiguous)
        expect(stop(cache).digestHex).toBeNull()
      },
    )

    it('keeps inactive withdrawal digests in the 0.2.17 cache format', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      await useNewVersion(owner, content, 'original')
      const before = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!
      const original = before.detail.resources.find((r) => r.resourceId === resourceId)!
      await stopVersion(owner, content, 2)
      // The 0.2.17 reader opens the same envelope and merges the JSON into empty secrets.
      const saved = (await secretsOf(ownerDir, ownerId, teamId))!
      const cache = saved.offlineCache!
      expect(saved.version).toBe(1)
      expect(cache.resourceHeads?.[original.digestHex]).toBeDefined()
      expect(cache.activations).toEqual(before.activations)
      expect(cache.withdrawals.team!.entries).toEqual([
        ...before.withdrawals.team!.entries,
        expect.objectContaining({ resourceId, version: 2, digestHex: original.digestHex }),
      ])
      delete cache.resourceHeads
      delete cache.withdrawals.team!.entries.at(-1)!.digestHex
      await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)
      owner.stop()
      const restarted = makeManager(ownerDir, ownerId)
      await restarted.syncAllTeams()
      const legacy = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!
      expect(legacy.withdrawals.team!.entries.at(-1)!.digestHex).toBeNull()
      expect(legacy.withdrawals.team!.entries[0]).toEqual(before.withdrawals.team!.entries[0])
    })

    it('distinguishes inactive replacements on both the publisher and a member computer', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const member = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'lead' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await member.syncAllTeams()
      const backup = server.backUp()
      await useNewVersion(owner, content, 'original')
      await member.syncAllTeams()
      await stopVersion(owner, content, 2)
      await member.syncAllTeams()
      const current = (m: TeamManager) =>
        m.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
      for (const m of [owner, member]) {
        expect(current(m)).toMatchObject({
          body: 'original',
          active: false,
          withdrawn: { mode: 'security-stop' },
        })
      }
      server.restore(backup)
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
      server.restoring = false
      for (const m of [owner, member]) await syncAndAccept(m, teamId)
      await useNewVersion(owner, content, 'replacement', projectId)
      await member.syncAllTeams()
      for (const m of [owner, member]) {
        expect(current(m)).toMatchObject({ body: 'replacement', version: 2, withdrawn: null })
        expect(await m.runContent(teamId, projectId)).toMatchObject({
          resources: [{ resource: { body: 'replacement', version: 2 }, withdrawn: null }],
        })
      }
    })

    it('remembers the inactive version when rereading its body fails during withdrawal', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      await useNewVersion(owner, content, 'original')
      const original = owner
        .snapshot()
        .byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)!
      drop = { path: new RegExp(`/resources/${resourceId}$`), how: 503 }
      await stopVersion(owner, content, 2)
      drop = null
      const cache = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!
      expect(cache.withdrawals.team!.entries.at(-1)).toMatchObject({
        resourceId,
        version: 2,
        digestHex: original.digestHex,
      })
    })

    it('keeps a late inactive stop by number if only the replacement was read', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      const computer = earlierCopy()
      await useNewVersion(owner, content, 'original')
      await stopVersion(owner, content, 2)
      const skill = `team:3:${resourceId}`
      const stops = `team:5:${teamId}`
      const [original, stop] = lose(teamId, skill, stops)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement')
      stop!()
      await computer.syncAllTeams()
      const cache = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
      expect(cache.withdrawals.team!.entries.at(-1)!.digestHex).toBeNull()
      lose(teamId, skill, stops)
      await syncAndAccept(computer, teamId)
      original!()
      await computer.syncAllTeams()
      expect(computer.snapshot().byTeamId[teamId]!.resources).toContainEqual(
        expect.objectContaining({
          body: 'original',
          withdrawn: expect.objectContaining({ mode: 'security-stop' }),
        }),
      )
    })

    it('uses the project chain for an inactive project prompt', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const prompt = { teamId, projectId, scope: 'project', kind: 'prompt', name: 'P' } as const
      const first = await owner.publishResourceVersion({ ...prompt, body: 'first' })
      if (!first.ok) throw new Error('publish failed')
      const { resourceId } = first.data
      const publish = (body: string) =>
        owner.publishResourceVersion({ ...prompt, resourceId, body })
      expect((await publish('original')).ok).toBe(true)
      const stopped = await owner.withdrawResourceVersion({
        ...{ teamId, projectId, resourceId, scope: 'project', resourceScope: 'project' },
        ...{ version: 2, reason: 'security', mode: 'security-stop' },
      })
      expect(stopped.ok).toBe(true)
      lose(teamId, `proj:${projectId}:3:${resourceId}`, `proj:${projectId}:5:${projectId}`)
      await syncAndAccept(owner, teamId)
      const replacement = await publish('replacement')
      if (!replacement.ok) throw new Error('publish failed')
      const entries = [{ ...replacement.data, scope: 'project' as const }]
      expect((await owner.activateProjectResources({ teamId, projectId, entries })).ok).toBe(true)
      expect(await owner.runContent(teamId, projectId)).toMatchObject({
        resources: [{ resource: { body: 'replacement', version: 2 }, withdrawn: null }],
      })
    })

    it.each(['withdrawals', 'detail'] as const)(
      'refreshes a legacy cache without %s',
      async (field) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId } = await teamWithContent(owner)
        const saved = (await secretsOf(ownerDir, ownerId, teamId))!
        Reflect.deleteProperty(saved.offlineCache!, field)
        await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)
        const computer = makeManager(ownerDir, ownerId)
        expect((await computer.syncTeam(server.instanceId, teamId)).ok).toBe(true)
        expect((await secretsOf(ownerDir, ownerId, teamId))!.offlineCache![field]).toBeDefined()
      },
    )

    it('indexes previous withdrawals once per list', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await teamWithContent(owner)
      const cache = (await secretsOf(ownerDir, ownerId, teamId))!.offlineCache!
      const list = cache.withdrawals.team!
      const entry = list.entries[0]!
      let reads = 0
      list.entries = Array.from({ length: 200 }, (_, i) => ({
        ...entry,
        get resourceId() {
          reads++
          return String(i)
        },
        digestHex: null,
      }))
      const next = structuredClone(cache)
      reads = 0
      noteDigests(next, cache)
      expect(reads).toBeLessThan(400)
      expect(next.withdrawals.team!.entries.every((e) => e.digestHex === null)).toBe(true)
    })

    it('1 distinguishes a replacement when only the lists went back', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const made = await owner.createProject({ teamId, name: 'B', enableProjectRecovery: false })
      if (!made.ok) throw new Error('create failed')
      const other = made.data.projectId
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)
      const computer = earlierCopy()

      const skill = `team:3:${resourceId}`
      const table = `proj:${projectId}:4:${projectId}`
      const [original, activation] = lose(teamId, skill, table, `team:5:${teamId}`)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement', other)

      // The computer last saw v2 and still sees v2, so no resource went back.
      await computer.syncAllTeams()
      const items = rolledBackItems(computer.snapshot().byTeamId[teamId]!)
      expect(items.map((i) => i.kind).sort()).toEqual(['activations', 'withdrawals'])
      expect((await goOn(computer, teamId)).ok).toBe(true)
      expect(await computer.runContent(teamId, other)).toMatchObject({
        resources: [{ resource: { version: 2, body: 'replacement' }, withdrawn: null }],
      })

      lose(teamId, skill, `proj:${other}:4:${other}`)
      await syncAndAccept(computer, teamId)
      original!()
      activation!()
      expect(await computer.runContent(teamId, projectId)).toMatchObject({
        resources: [
          { resource: { version: 2, body: 'original' }, withdrawn: { mode: 'security-stop' } },
        ],
      })
    })

    it('matches a cached withdrawal to the original content before confirmation', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)
      const computer = earlierCopy()
      lose(teamId, `team:3:${resourceId}`, `proj:${projectId}:4:${projectId}`, `team:5:${teamId}`)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement')
      drop = { path: new RegExp(`/teams/${teamId}/withdrawals$`), how: 'network' }
      await computer.syncAllTeams()
      const shown = computer.snapshot().byTeamId[teamId]!
      expect(shown.resources.find((r) => r.resourceId === resourceId)).toMatchObject({
        body: 'replacement',
        withdrawn: null,
      })
    })

    it('1 keeps a team stop when its list is unread and the version number is reused', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const computer = earlierCopy()
      const shown = () =>
        computer.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
      const savedStop = async () => {
        const saved = (await secretsOf(secondDevDir, ownerId, teamId))!
        const entries = saved.offlineCache!.withdrawals.team!.entries
        return entries.find((e) => e.resourceId === resourceId)!
      }

      // Only the stop reaches this computer. Seeing v3 would pause the team on the next read.
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)
      drop = { path: new RegExp(`/resources/${resourceId}(/versions/2)?$`), how: 'network' }
      await computer.syncAllTeams()
      drop = null
      const before = await savedStop()
      expect(before).toMatchObject({ version: 2, mode: 'security-stop' })
      expect(before.digestHex).toBeUndefined()
      expect(shown()?.version).toBe(1)

      const skill = `team:3:${resourceId}`
      const table = `proj:${projectId}:4:${projectId}`
      const [restoreOriginal, restoreTable] = lose(teamId, skill, table, `team:5:${teamId}`)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement')
      drop = { path: new RegExp(`/teams/${teamId}/withdrawals$`), how: 'network' }
      await computer.syncAllTeams()
      drop = null
      expect(summaryOf(computer, teamId)).toMatchObject({
        connection: 'partial',
        lockState: { level: 'none' },
      })
      const withdrawn = { mode: 'security-stop', fromScope: 'team' }
      expect(shown()).toMatchObject({ version: 2, body: 'replacement', withdrawn })
      expect.soft((await savedStop()).digestHex).toBeNull()

      await syncAndAccept(computer, teamId)
      lose(teamId, skill)
      await syncAndAccept(computer, teamId)
      restoreOriginal!()
      restoreTable!()
      expect(await computer.runContent(teamId, projectId)).toMatchObject({
        resources: [{ resource: { version: 2, body: 'original' }, withdrawn }],
      })
      expect(shown()).toMatchObject({ version: 2, body: 'original', active: false, withdrawn })
    })

    const delays = [
      { body: 1, table: 0 },
      { body: 3, table: 0 },
      { body: 0, table: 1 },
      { body: 0, table: 3 },
      { body: 1, table: 1 },
      { body: 2, table: 1 },
      { body: 3, table: 2 },
      { body: 1, table: 3 },
      { body: 3, table: 3 },
    ]
    it.each(delays)(
      '1 keeps a team stop after caching a replacement (body delayed $body, table $table)',
      checkLateStop,
    )

    async function checkLateStop(delay: (typeof delays)[number]) {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const computer = earlierCopy()
      const shown = () =>
        computer.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)

      // This computer goes straight from v1 to the replacement, without either list.
      const skill = `team:3:${resourceId}`
      const table = `proj:${projectId}:4:${projectId}`
      const stops = `team:5:${teamId}`
      const [original, activation, stop] = lose(teamId, skill, table, stops)
      await syncAndAccept(owner, teamId)
      await useNewVersion(owner, content, 'replacement')
      drop = { path: /\/(activations|withdrawals)$/, how: 'network' }
      await computer.syncAllTeams()
      expect(shown()).toMatchObject({ version: 2, body: 'replacement', withdrawn: null })

      // When the body is readable first, the server still has the replacement. Serving the
      // original as latest before confirmation would pause the team for an older chain head.
      if (delay.body >= delay.table) {
        lose(teamId, skill)
        original!()
      }
      activation!()
      stop!()
      const withdrawn = { mode: 'security-stop', fromScope: 'team' }
      for (let pass = 0; pass < Math.max(delay.body, delay.table); pass++) {
        const missing = []
        if (pass < delay.body) missing.push(`resources/${resourceId}(/versions/2)?`)
        if (pass < delay.table) missing.push('activations')
        drop = { path: new RegExp(`/(${missing.join('|')})$`), how: 503 }
        await computer.syncAllTeams()
        drop = null
        expect(shown()).toMatchObject({ version: 2, body: 'replacement', active: false, withdrawn })
        const saved = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
        const entry = saved.activations[projectId]!.entries[0]!
        expect(entry).toMatchObject({ resourceId, version: pass < delay.table ? 1 : 2 })
        expect(entry.digestHex).not.toBe(shown()!.digestHex)
        const stopped = saved.withdrawals.team!.entries.find((e) => e.resourceId === resourceId)!
        expect.soft(stopped.digestHex).toBeNull()
      }

      lose(teamId, skill, table, stops)
      await syncAndAccept(computer, teamId)
      original!()
      activation!()
      expect(await computer.runContent(teamId, projectId)).toMatchObject({
        resources: [{ resource: { version: 2, body: 'original' }, withdrawn }],
      })
      expect(shown()).toMatchObject({ version: 2, body: 'original', active: false, withdrawn })
    }

    it.each([
      { stop: 'early', table: 'unread' },
      { stop: 'late', table: 'unread' },
      { stop: 'early', table: 'current' },
      { stop: 'late', table: 'current' },
      { stop: 'after confirmation', table: 'accepted' },
      { stop: 'after confirmation', table: 'current' },
    ])(
      '1 keeps a team stop across two projects reusing v2 (stop $stop, table $table)',
      async ({ stop, table: tableState }) => {
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        const made = await owner.createProject({ teamId, name: 'B', enableProjectRecovery: false })
        if (!made.ok) throw new Error('create failed')
        const other = made.data.projectId
        const computer = earlierCopy()
        const shown = () =>
          computer.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
        await useNewVersion(owner, content, 'original', projectId)
        await stopVersion(owner, content, 2)
        if (stop === 'early') {
          // The stop reaches this computer before either copy of v2.
          drop = { path: new RegExp(`/resources/${resourceId}(/versions/2)?$`), how: 503 }
          await computer.syncAllTeams()
          drop = null
          expect(shown()?.version).toBe(1)
        }

        const skill = `team:3:${resourceId}`
        const table = `proj:${projectId}:4:${projectId}`
        const otherTable = `proj:${other}:4:${other}`
        const stops = `team:5:${teamId}`
        const [original, activation, stopList] = lose(teamId, skill, table, stops)
        await syncAndAccept(owner, teamId)
        await useNewVersion(owner, content, 'replacement', other)
        // The owner saw the original and can distinguish the two copies.
        expect(await owner.runContent(teamId, other)).toMatchObject({
          resources: [{ resource: { body: 'replacement', version: 2 }, withdrawn: null }],
        })
        const accepted = stop === 'after confirmation'
        if (accepted) {
          // Accept A's v1 table and the older team list while B already uses the replacement.
          await syncAndAccept(computer, teamId)
          const cache = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
          expect(cache.activations[projectId]!.entries[0]!.version).toBe(1)
          expect(shown()).toMatchObject({ body: 'replacement', version: 2, withdrawn: null })
        }
        if (tableState !== 'accepted') activation!()
        if (accepted && tableState === 'current') await computer.syncAllTeams()
        if (stop === 'late') {
          drop = { path: new RegExp(`/teams/${teamId}/withdrawals$`), how: 503 }
          await computer.syncAllTeams()
          drop = null
          expect(shown()).toMatchObject({ body: 'replacement', version: 2, withdrawn: null })
        }

        stopList!()
        const partial = tableState === 'unread'
        if (partial) drop = { path: new RegExp(`/projects/${projectId}/activations$`), how: 503 }
        await computer.syncAllTeams()
        drop = null
        const saved = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
        expect(saved.detail.summary.connection).toBe(partial ? 'partial' : 'online')
        if (accepted) {
          expect(saved.activations[projectId]!.entries[0]!.version).toBe(
            tableState === 'accepted' ? 1 : 2,
          )
        }
        expect(shown()).toMatchObject({ body: 'replacement', version: 2, active: false })
        expect(saved.activations[other]!.entries[0]!.digestHex).toBe(shown()!.digestHex)
        const stopped = saved.withdrawals.team!.entries.find((e) => e.resourceId === resourceId)!
        expect.soft(stopped.digestHex).toBeNull()
        if (tableState === 'accepted') activation!()
        await computer.syncAllTeams()
        await computer.syncAllTeams()
        if (accepted) {
          const cache = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
          expect(cache.activations[projectId]!.entries[0]!.version).toBe(2)
          expect(cache.activations[projectId]!.entries[0]!.digestHex).not.toBe(shown()!.digestHex)
        }

        lose(teamId, skill, table, otherTable, stops)
        await syncAndAccept(computer, teamId)
        original!()
        activation!()
        const withdrawn = { mode: 'security-stop', fromScope: 'team' }
        expect.soft(await computer.runContent(teamId, projectId)).toMatchObject({
          resources: [{ resource: { version: 2, body: 'original' }, withdrawn }],
        })
        expect(shown()).toMatchObject({ body: 'original', version: 2, active: false, withdrawn })
      },
    )

    it.each([1, 3])(
      '1 keeps a project stop by number when the body precedes its table (syncs: %i)',
      async (delay) => {
        const owner = makeManager(ownerDir, ownerId)
        const content = await teamWithContent(owner)
        const { teamId, projectId, resourceId } = content
        const computer = earlierCopy()
        await useNewVersion(owner, content, 'original', projectId)
        const stopped = await owner.withdrawResourceVersion({
          ...{ teamId, projectId, resourceId, scope: 'project', resourceScope: 'team' },
          ...{ version: 2, reason: 'security', mode: 'security-stop' },
        })
        expect(stopped.ok).toBe(true)

        drop = { path: /\/activations$/, how: 503 }
        for (let pass = 0; pass < delay; pass++) await computer.syncAllTeams()
        drop = null
        const saved = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
        const copy = saved.detail.resources.find((r) => r.resourceId === resourceId)
        expect(copy).toMatchObject({ body: 'original', version: 2, active: false })
        expect(saved.activations[projectId]!.entries[0]!.version).toBe(1)
        expect(saved.withdrawals[projectId]!.entries[0]).toMatchObject({
          resourceId,
          version: 2,
          digestHex: null,
        })
        const withdrawn = { mode: 'security-stop', fromScope: 'project' }
        expect(await computer.runContent(teamId, projectId)).toMatchObject({
          resources: [{ resource: { version: 2, body: 'original' }, withdrawn }],
        })
      },
    )

    const interruptions = ['rollback', 'unread lists', 'cache write', 'state write'] as const
    it.each(interruptions)('1 keeps a project stop after an interrupted read (%s)', checkStop)

    async function checkStop(interruption: (typeof interruptions)[number]) {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const prompt = { teamId, projectId, scope: 'project', kind: 'prompt', name: 'P' } as const
      const first = await owner.publishResourceVersion({ ...prompt, body: 'first' })
      if (!first.ok) throw new Error('publish failed')
      const { resourceId } = first.data
      let computer = earlierCopy()
      const publish = (body: string) =>
        owner.publishResourceVersion({ ...prompt, resourceId, body })
      const original = await publish('original')
      if (!original.ok) throw new Error('publish failed')
      const entries = [{ ...original.data, scope: 'project' as const }]
      expect((await owner.activateProjectResources({ teamId, projectId, entries })).ok).toBe(true)
      const stopped = await owner.withdrawResourceVersion({
        ...{ teamId, projectId, resourceId, scope: 'project', resourceScope: 'project' },
        ...{ version: 2, reason: 'security', mode: 'security-stop' },
      })
      expect(stopped.ok).toBe(true)

      // The stop arrives even though both requests for the prompt fail.
      drop = { path: new RegExp(`/resources/${resourceId}(/versions/2)?$`), how: 'network' }
      await computer.syncAllTeams()
      drop = null
      const savedStop = async () => {
        const saved = (await secretsOf(secondDevDir, ownerId, teamId))!
        return saved.offlineCache!.withdrawals[projectId]!.entries[0]!
      }
      const before = await savedStop()
      expect(before).toMatchObject({ resourceId, version: 2, mode: 'security-stop' })
      expect(before.digestHex).toBeUndefined()

      const prefix = `proj:${projectId}:`
      const record = `${prefix}3:${resourceId}`
      const [restoreOriginal, restoreTable] = lose(
        teamId,
        record,
        `${prefix}4:${projectId}`,
        `${prefix}5:${projectId}`,
      )
      await syncAndAccept(owner, teamId)
      const replacement = await publish('replacement')
      if (!replacement.ok) throw new Error('publish failed')
      expect(replacement.data.version).toBe(2)
      expect(replacement.data.digestHex).not.toBe(original.data.digestHex)
      const shown = (manager: TeamManager) =>
        manager.snapshot().byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
      expect(shown(owner)).toMatchObject({ body: 'replacement', withdrawn: null })

      const withdrawn = { mode: 'security-stop', fromScope: 'project' }
      if (interruption === 'unread lists') {
        const path = new RegExp(`/projects/${projectId}/(activations|withdrawals)$`)
        // Two unanswered requests would end the sync before it could fetch the replacement.
        drop = { path, how: 503 }
        await computer.syncAllTeams()
        drop = null
        const partial = computer.snapshot().byTeamId[teamId]!
        expect(partial.summary.connection).toBe('partial')
        expect(rolledBackItems(partial)).toEqual([])
        expect(shown(computer)).toMatchObject({ body: 'replacement', withdrawn })
        expect.soft((await savedStop()).digestHex).toBeNull()
      }

      if (interruption === 'cache write' || interruption === 'state write') {
        // The alarm is already on disk when the cache and then the final state are written.
        const fail = () => Promise.reject(new Error(interruption))
        const save = computer['saveSecrets'].bind(computer)
        computer['saveSecrets'] = async (...args) => {
          if (interruption === 'cache write') return fail()
          await save(...args)
          computer['saveState'] = fail
        }
        expect(await computer.syncTeam(server.instanceId, teamId)).toMatchObject({
          ok: false,
          message: interruption,
        })
        computer.stop()
        computer = makeManager(secondDevDir, ownerId)
        // Read the persisted alarm before a successful sync could recreate it.
        access = 'closed'
      }
      await computer.syncAllTeams()
      access = 'open'
      const detail = computer.snapshot().byTeamId[teamId]!
      const items = rolledBackItems(detail)
      expect(detail.summary.lockState.level).toBe('none')
      expect(items.map((i) => i.kind).sort()).toEqual(['activations', 'withdrawals'])
      const expectedDigest = interruption === 'cache write' ? undefined : null
      expect.soft((await savedStop()).digestHex).toBe(expectedDigest)
      expect((await goOn(computer, teamId)).ok).toBe(true)
      expect(shown(computer)).toMatchObject({ body: 'replacement', withdrawn })

      computer.stop()
      const restarted = makeManager(secondDevDir, ownerId)
      lose(teamId, record)
      await syncAndAccept(restarted, teamId)
      restoreOriginal!()
      restoreTable!()
      expect(await restarted.runContent(teamId, projectId)).toMatchObject({
        resources: [{ resource: { body: 'original', version: 2 }, withdrawn }],
      })
    }

    it('1 keeps an unread project list separate from a freshly read one', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const made = await owner.createProject({ teamId, name: 'B', enableProjectRecovery: false })
      if (!made.ok) throw new Error('create failed')
      const other = made.data.projectId
      const computer = earlierCopy()
      await useNewVersion(owner, content, 'original', projectId, other)
      for (const id of [projectId, other]) {
        const stopped = await owner.withdrawResourceVersion({
          ...{ teamId, projectId: id, scope: 'project', resourceId, resourceScope: 'team' },
          ...{ version: 2, reason: 'security', mode: 'security-stop' },
        })
        expect(stopped.ok).toBe(true)
      }

      const digests = async () => {
        const { withdrawals } = (await secretsOf(secondDevDir, ownerId, teamId))!.offlineCache!
        return [projectId, other].map((id) => withdrawals[id]!.entries[0]!.digestHex)
      }
      drop = { path: new RegExp(`/resources/${resourceId}(/versions/2)?$`), how: 'network' }
      await computer.syncAllTeams()
      expect(await digests()).toEqual([undefined, undefined])
      drop = { path: new RegExp(`/projects/${projectId}/withdrawals$`), how: 'network' }
      await computer.syncAllTeams()
      drop = null
      const { resources } = computer.snapshot().byTeamId[teamId]!
      const original = resources.find((r) => r.resourceId === resourceId && r.version === 2)!
      expect(await digests()).toEqual([null, original.digestHex])
    })

    it('1 recognizes a stopped version from the content saved by an older app', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'original', projectId)
      await stopVersion(owner, content, 2)
      lose(teamId, `team:3:${resourceId}`, `proj:${projectId}:4:${projectId}`, `team:5:${teamId}`)
      await owner.syncAllTeams()
      const saved = (await secretsOf(ownerDir, ownerId, teamId))!
      for (const entry of saved.offlineCache!.withdrawals.team!.entries) delete entry.digestHex
      await writeTeamSecrets(ownerDir, STORAGE_KEY, ownerId, teamId, fakeCipher(), saved)

      expect((await goOn(owner, teamId)).ok).toBe(true)
      await useNewVersion(owner, content, 'replacement')
      expect(contentOf(owner, teamId).resources?.[1]).toMatchObject({ version: 2, withdrawn: null })
    })

    it('1 keeps a stop when an older list only blocks new use of the same version', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'original', projectId)
      const blocked = await owner.withdrawResourceVersion({
        ...{ teamId, scope: 'team', resourceId, resourceScope: 'team', version: 2 },
        ...{ reason: 'superseded', mode: 'block-new' },
      })
      expect(blocked.ok).toBe(true)
      await stopVersion(owner, content, 2)
      const skill = `team:3:${resourceId}`
      const table = `proj:${projectId}:4:${projectId}`
      const stops = `team:5:${teamId}`
      const records = [skill, table, stops]
      const [version, activation, , block] = lose(teamId, ...records, stops)
      await syncAndAccept(owner, teamId)
      version!()
      activation!()
      block!()
      await syncAndAccept(owner, teamId)
      lose(teamId, ...records)
      await syncAndAccept(owner, teamId)
      version!()
      activation!()
      expect(await owner.runContent(teamId, projectId)).toMatchObject({
        resources: [{ entry: { version: 2 }, withdrawn: { mode: 'security-stop' } }],
      })
    })

    it('1 keeps to the project what was only stopped there, and a stop over a block', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      const made = await owner.createProject({ teamId, name: 'B', enableProjectRecovery: false })
      if (!made.ok) throw new Error('create failed')
      const other = made.data.projectId
      await useNewVersion(owner, content, 'bad', projectId, other)
      const version = { teamId, resourceId, resourceScope: 'team', version: 2 } as const
      for (const list of [
        { scope: 'project', projectId, reason: 'security', mode: 'security-stop' },
        { scope: 'team', reason: 'superseded', mode: 'block-new' },
      ] as const) {
        expect((await owner.withdrawResourceVersion({ ...version, ...list })).ok).toBe(true)
      }

      const tables = [projectId, other].map((id) => `proj:${id}:4:${id}`)
      const stops = [`team:5:${teamId}`, `proj:${projectId}:5:${projectId}`]
      const giveBack = lose(teamId, `team:3:${resourceId}`, ...tables, ...stops)
      await owner.syncAllTeams()
      expect(await goOn(owner, teamId)).toEqual({ ok: true, data: undefined })
      for (const give of giveBack.slice(0, 3)) give()
      for (const [id, withdrawn] of [
        [projectId, { mode: 'security-stop', fromScope: 'project' }],
        [other, { mode: 'block-new', fromScope: 'team' }],
      ] as const) {
        const content = await owner.runContent(teamId, id)
        expect(content!.resources).toMatchObject([{ entry: { version: 2 }, withdrawn }])
      }
      const shown = owner
        .snapshot()
        .byTeamId[teamId]!.resources.find((r) => r.resourceId === resourceId)
      expect(shown).toMatchObject({
        version: 2,
        active: false,
        withdrawn: { mode: 'security-stop', fromScope: 'project' },
      })
    })

    it('1 goes by the newer lists again once the server has them', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'v2', projectId)
      const withdrawn = await owner.withdrawResourceVersion({
        ...{ teamId, scope: 'team', resourceId, resourceScope: 'team', version: 1 },
        ...{ reason: 'superseded', mode: 'block-new' },
      })
      expect(withdrawn.ok).toBe(true)
      const lists = [`proj:${projectId}:4:${projectId}`, `team:5:${teamId}`]
      const giveBack = lose(teamId, `team:3:${resourceId}`, ...lists)
      await owner.syncAllTeams()
      expect(await goOn(owner, teamId)).toEqual({ ok: true, data: undefined })
      const goesBy = async (version: number) =>
        expect(await owner.runContent(teamId, projectId)).toMatchObject({
          table: version,
          latest: { activations: version, teamWithdrawals: version },
          resources: [{ resource: { version } }],
        })
      await goesBy(1)
      for (const give of giveBack) give()
      await goesBy(2)
    })

    it('1 signs nothing for a project while something of the team is older', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, projectId, resourceId } = content
      await useNewVersion(owner, content, 'v2')
      server.teams.get(teamId)!.rekeyTasks.push({
        ...{ id: generateUuidV4(), projectId, reason: 'wrap_limit' },
        createdAt: new Date().toISOString(),
      })
      lose(teamId, `team:3:${resourceId}`)
      const signed = () => sent.filter((line) => /^POST .*\/chain$/.test(line))
      sent = []
      await owner.syncAllTeams()
      expect(summaryOf(owner, teamId)?.lockState.reasonCode).toBe('content_rolled_back')
      expect(signed()).toEqual([])
      expect(await goOn(owner, teamId)).toEqual({ ok: true, data: undefined })
      expect(signed()).toEqual([`POST /api/v1/teams/${teamId}/projects/${projectId}/chain`])
    })

    it('2 brings back the team and every project that this computer is in', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const records = () => {
        const { commits, projects } = server.teams.get(teamId)!
        return structuredClone([commits, projects.get(projectId)!.commits])
      }
      const goBack = server.backUp()
      await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'lead' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      const later = { teamId, name: 'Later', enableProjectRecovery: false }
      const made = await owner.createProject(later)
      if (!made.ok) throw new Error('create failed')
      const whole = records()

      server.restore(goBack)
      expect(records()).not.toEqual(whole)
      const left = [{ projectId: made.data.projectId, reason: 'absent' }]
      expect(await owner.replayRestoreHistory(teamId)).toEqual({
        ok: true,
        data: { applied: 2, left },
      })
      expect(records()).toEqual(whole)
      expect(server.exitRestore(teamId)).toEqual([])
      expect(contentOf(owner, teamId).projects).toEqual(['Checkout', 'Later'])
    })

    it('2 says nothing of a project that was left before the backup', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const lead = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'lead' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await lead.syncTeam(server.instanceId, teamId)
      expect((await lead.removeProjectMember(teamId, projectId, ownerId)).ok).toBe(true)
      await owner.syncTeam(server.instanceId, teamId)
      expect(contentOf(owner, teamId).projects).toEqual([])
      // Who led a project keeps its keys, and has no record of being taken out of it.
      expect((await secretsOf(ownerDir, ownerId, teamId))!.projectKeys).toHaveProperty(projectId)

      server.restore(server.backUp())
      for (const manager of [owner, makeManager(ownerDir, ownerId)]) {
        await manager.syncAllTeams()
        const nothing = { ok: true, data: { applied: 0, left: [] } }
        expect(await manager.replayRestoreHistory(teamId)).toEqual(nothing)
      }
    })

    it('2 says nothing of a project when its record ends without this account', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const lead = await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'lead' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      await lead.syncTeam(server.instanceId, teamId)
      expect((await lead.removeProjectMember(teamId, projectId, ownerId)).ok).toBe(true)
      // Only who runs the server gets to read that, here before the list of their projects.
      server.administrators.add(ownerId)
      const opened = await owner.openProject(teamId, projectId, true)
      expect(opened).toMatchObject({ access: 'no_access' })

      server.restore(server.backUp())
      await owner.syncAllTeams()
      expect(contentOf(owner, teamId).projects).toEqual(['Checkout'])
      const nothing = { ok: true, data: { applied: 0, left: [] } }
      expect(await owner.replayRestoreHistory(teamId)).toEqual(nothing)
    })

    it('3 compares the records of a server that lacks nothing', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await teamWithContent(owner)
      server.restore(server.backUp())
      await owner.syncTeam(server.instanceId, teamId)
      expect(restoreStep(summaryOf(owner, teamId)!)).toBe('compare')
      expect(server.exitRestore(teamId)).toEqual(['team: not compared', 'P-1: not compared'])
      const nothing = { ok: true, data: { applied: 0, left: [] } }
      expect(await owner.replayRestoreHistory(teamId)).toEqual(nothing)
      expect(server.exitRestore(teamId)).toEqual([])
      server.restoring = false
      expect(await owner.replayRestoreHistory(teamId)).toEqual({ ok: false, code: 'restore_over' })
    })

    it.each(['team', 'project'] as const)(
      'locks a %s on a conflicting head at a known sequence',
      async (which) => {
        const owner = makeManager(ownerDir, ownerId)
        const { teamId, projectId } = await teamWithContent(owner)
        const team = server.teams.get(teamId)!
        const project = which === 'project'
        const scope = project ? team.projects.get(projectId)! : team
        const prefix = `/api/v1/teams/${teamId}${project ? '/projects/' + projectId : ''}/chain/from/`
        const lock = () => {
          const detail = owner.snapshot().byTeamId[teamId]!
          return (project ? detail.projects[0]! : detail.summary).lockState
        }
        const last = scope.commits.at(-1)!
        const earlier = scope.commits.at(-2)!
        let head = { seq: earlier.seq, hash: earlier.hash }
        between = async (path, forward) =>
          path.startsWith(prefix) ? Response.json({ head, commits: [], hasMore: false }) : forward()
        await owner.syncAllTeams()
        expect(lock().level).toBe('none')
        head = { seq: project ? earlier.seq : last.seq, hash: toBase64(randomBytes(32)) }
        await owner.syncAllTeams()
        expect(lock()).toMatchObject({ level: 'alarm', reasonCode: 'chain_conflict' })
      },
    )

    it('expires unused consent when the latest resource is available', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const content = await teamWithContent(owner)
      const { teamId, resourceId } = content
      await useNewVersion(owner, content, 'newer')
      const key = `team:3:${resourceId}`
      const [restore] = lose(teamId, key)
      await owner.syncAllTeams()
      restore!()
      expect((await goOn(owner, teamId)).ok).toBe(true)
      lose(teamId, key)
      await owner.syncAllTeams()
      expect(summaryOf(owner, teamId)?.lockState.reasonCode).toBe('content_rolled_back')
    })

    it('ignores an empty entry in saved version choices', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await teamWithContent(owner)
      const state = await readTeamState(ownerDir, STORAGE_KEY, ownerId, teamId)
      state.acceptedVersions = { [`team:5:${teamId}`]: null! }
      await writeTeamState(ownerDir, STORAGE_KEY, ownerId, teamId, state)
      expect((await owner.syncTeam(server.instanceId, teamId)).ok).toBe(true)
    })

    it('bounds the restore grace period after a clock correction', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      const member = await addMember(owner, teamId, memberDir, memberId)
      server.restore(goBack)
      clock = 365 * DAY
      await member.syncAllTeams()
      server.restoring = false
      server.teams.get(teamId)!.restoreReplayMode = false
      clock = 0
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
      clock = 8 * DAY
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')
    })

    it('retains local team data on a restore response', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      const member = await addMember(owner, teamId, memberDir, memberId)
      server.restore(goBack)
      server.restoring = false
      await member.syncAllTeams()
      expect(keyFiles(memberDir, memberId, teamId)).toEqual(['secrets.enc.json'])
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
    })

    it('waits for this team even on the first sync after server maintenance', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      const member = await addMember(owner, teamId, memberDir, memberId)
      server.restore(goBack)
      server.restoring = false
      await member.syncAllTeams()
      expect(restoreStep(summaryOf(member, teamId)!)).toBe('wait')
      server.teams.get(teamId)!.restoreReplayMode = false
      clock = DAY
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('approved')
    })

    it('checks each missing membership independently', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const other = await bootstrapTeam(member)
      server.teams.get(other.teamId)!.restoreReplayMode = true
      server.teams.get(teamId)!.members.delete(memberId)
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)?.myDeviceStatus).toBe('removed')
    })

    it('4 keeps the keys of someone who joined since until the records are back', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      const goBack = server.backUp()
      await addMember(owner, teamId, memberDir, memberId)
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      const wiped = vi.fn()
      const leftProject = vi.fn()
      const member = makeManager(memberDir, memberId, { wiped, leftProject })
      await member.syncAllTeams()
      const online = contentOf(member, teamId)
      const staysWith = async (summary: Record<string, unknown>) => {
        await member.syncAllTeams()
        expect(summaryOf(member, teamId)).toMatchObject({ myDeviceStatus: 'approved', ...summary })
        expect(contentOf(member, teamId)).toEqual(online)
        expect((await secretsOf(memberDir, memberId, teamId))!.projectKeys).toHaveProperty(
          projectId,
        )
        expect([wiped, leftProject].flatMap((told) => told.mock.calls)).toEqual([])
      }
      server.restore(goBack)
      // An older server reports only instance maintenance.
      server.teams.get(teamId)!.restoreReplayMode = false
      between = async (path, forward) =>
        path === '/api/v1/teams' && sent.at(-1)!.startsWith('POST')
          ? Response.json({ error: 'rate_limited', retryAfter: 60 }, { status: 429 })
          : forward()
      await staysWith({ connection: 'offline' })
      between = null
      const waiting = { restoreReplayMode: true, missingInRestore: true, connection: 'partial' }
      await staysWith(waiting)
      expect(restoreStep(summaryOf(member, teamId)!)).toBe('wait')
      server.teams.get(teamId)!.restoreReplayMode = true
      server.restoring = false
      await staysWith(waiting)
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
      await staysWith({ connection: 'online', restoreReplayMode: false })
      expect(restoreStep(summaryOf(member, teamId)!)).toBeNull()
    })

    it('4 believes in a removal again when the restore is a week ago', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      const member = await addMember(owner, teamId, memberDir, memberId)
      server.restore(goBack)
      await member.syncAllTeams()
      server.restoring = false
      server.teams.get(teamId)!.restoreReplayMode = false
      for (const [days, status] of [
        [6, 'approved'],
        [8, 'removed'],
      ] as const) {
        clock = days * DAY
        await member.syncAllTeams()
        expect(summaryOf(member, teamId)?.myDeviceStatus).toBe(status)
      }
      expect(keyFiles(memberDir, memberId, teamId)).toEqual([])
    })

    it('4 deletes no keys of a team that is missing while the server is being restored', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      server.teams.delete(teamId)
      await owner.syncAllTeams()
      expect(summaryOf(owner, teamId)?.lockState.reasonCode).toBe('team_missing')
      server.restoring = true
      const refused = { ok: false, code: 'restore_replay_mode' }
      expect(await owner.dismissRemovedTeam(teamId)).toEqual(refused)
      expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
    })

    it('4 waits for no team that the server does not have after the restore', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const goBack = server.backUp()
      const { teamId } = await bootstrapTeam(owner)
      server.restore(goBack)
      await owner.syncAllTeams()
      expect(restoreStep(summaryOf(owner, teamId)!)).toBe('wait')
      server.restoring = false
      await owner.syncAllTeams()
      expect(summaryOf(owner, teamId)?.lockState.reasonCode).toBe('team_missing')
      expect(restoreStep(summaryOf(owner, teamId)!)).toBeNull()
      expect(keyFiles(ownerDir, ownerId, teamId)).toEqual(['secrets.enc.json'])
    })

    it('4 keeps the keys of a project when the server went back without saying so', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, projectId } = await teamWithContent(owner)
      await addMember(owner, teamId, memberDir, memberId)
      const goBack = server.backUp()
      const role = { teamId, projectId, accountId: memberId, role: 'member' as const }
      expect((await owner.setProjectMemberRole(role)).ok).toBe(true)
      expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
      const leftProject = vi.fn()
      const member = makeManager(memberDir, memberId, { leftProject })
      await member.syncAllTeams()
      goBack()
      await member.syncAllTeams()
      expect(summaryOf(member, teamId)?.restoreReplayMode).toBe(false)
      expect(leftProject).not.toHaveBeenCalled()
      expect((await secretsOf(memberDir, memberId, teamId))!.projectKeys).toHaveProperty(projectId)
    })

    it('5 waits for the owner of now, not for the one that the server has', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId, ytrkCode } = await bootstrapTeam(owner)
      const member = await addMember(owner, teamId, memberDir, memberId)
      const goBack = server.backUp()
      const { recoveryDraftToken, confirmedGroups } = await newCode(member)
      const accept = { teamId, recoveryDraftToken, confirmedGroups }
      expect((await member.prepareTransferAccept(accept)).ok).toBe(true)
      await owner.syncTeam(server.instanceId, teamId)
      const transfer = { teamId, newOwnerAccountId: memberId, oldRecoveryCode: ytrkCode }
      expect((await owner.executeOwnerTransfer(transfer)).ok).toBe(true)
      await member.syncTeam(server.instanceId, teamId)

      server.restore(goBack)
      for (const manager of [owner, member]) {
        await manager.syncTeam(server.instanceId, teamId)
        const detail = manager.snapshot().byTeamId[teamId]!
        expect(restoreWaitsFor(detail)).toEqual({ ownerId: memberId, others: [] })
        expect(detail.members.filter((m) => m.role === 'owner')).toHaveLength(1)
      }
      expect((await owner.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual(['team: not compared'])
      expect((await member.replayRestoreHistory(teamId)).ok).toBe(true)
      expect(server.exitRestore(teamId)).toEqual([])
    })

    it('6 does not count as compared when it broke off half-way', async () => {
      const waits: number[] = []
      const wait = async (ms: number) => void waits.push(ms)
      const owner = makeManager(ownerDir, ownerId, { replayBatch: 2, wait })
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      const onServer = () => server.teams.get(teamId)!.commits.length
      while (onServer() < 5) await owner.rotateScopeKeys(teamId)
      server.restore(goBack)
      between = async (path, forward) => {
        if (path.endsWith('/chain/replay') && onServer() > 1) throw new TypeError('fetch failed')
        return forward()
      }
      expect(await owner.replayRestoreHistory(teamId)).toMatchObject({ ok: false, code: 'network' })
      expect(server.exitRestore(teamId)).toEqual(['team: 3 missing'])

      // The next time it goes on from there, and waits after too many requests.
      sent = []
      const replays = () => sent.filter((line) => line.endsWith('/chain/replay')).length
      between = async (path, forward) =>
        path.endsWith('/chain/replay') && replays() === 2
          ? Response.json({ error: 'rate_limited', retryAfter: 40 }, { status: 429 })
          : forward()
      const all = { ok: true, data: { applied: 3, left: [] } }
      expect(await owner.replayRestoreHistory(teamId)).toEqual(all)
      expect(waits).toEqual([40_000])
      // The end once more, and what is missing in two parts, of which the first is sent twice.
      expect(replays()).toBe(4)
      expect(server.exitRestore(teamId)).toEqual([])
    })

    it('6 does not count as compared when another computer brought back more meanwhile', async () => {
      const owner = makeManager(ownerDir, ownerId)
      const { teamId } = await bootstrapTeam(owner)
      const goBack = server.backUp()
      expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
      const earlier = earlierCopy()
      await earlier.syncAllTeams()
      expect((await owner.rotateScopeKeys(teamId)).ok).toBe(true)
      server.restore(goBack)
      between = async (path, forward) => {
        if (!path.endsWith('/chain/replay')) return forward()
        between = null
        await owner.replayRestoreHistory(teamId)
        return forward()
      }
      const behind = { ok: false, code: 'chain_conflict' }
      expect(await earlier.replayRestoreHistory(teamId)).toEqual(behind)
      const nothing = { ok: true, data: { applied: 0, left: [] } }
      expect(await earlier.replayRestoreHistory(teamId)).toEqual(nothing)
    })
  })
})
