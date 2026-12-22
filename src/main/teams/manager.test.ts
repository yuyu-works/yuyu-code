import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { decode, encode, fields } from '@shared/team-crypto/cbor'
import { apply, initial, type State } from '@shared/team-crypto/chain'
import { parseCommit } from '@shared/team-crypto/commit'
import { verifyEnrollment } from '@shared/team-crypto/identity'
import { deviceID, digest, message, scopeValues } from '@shared/team-crypto/suite'
import { bytesToUuid, fromBase64, generateUuidV4, toBase64, uuidToBytes } from '@shared/teams'
import type { IdentityCipher } from '../remote-identity'
import { TeamManager, type TeamTransportContext } from './manager'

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

/**
 * In-memory fake team server enforcing exact server routes, response shapes,
 * and `DisallowUnknownFields` request-body schemas.
 */
class FakeTeamServer {
  readonly instanceId = generateUuidV4()
  readonly origin = 'https://yuyu.shanque.example'
  readonly receiptSeed = randomBytes(32)
  readonly receiptPk = ed25519.getPublicKey(this.receiptSeed)
  readonly users = new Map<string, { id: string; name: string }>()
  envelopePageSize = 500
  inviteChainPageSize = 500
  failWithdrawalFetch = false
  rollbackResourceVersion: { resourceId: string; version: number } | null = null
  tamperSasChallengeNonce: string | null = null
  confirmOpenInviteCalls = 0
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
        { accountId: string; role: 'owner' | 'admin' | 'member'; status: string }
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

  private applyAttachedProjectGrant(
    team: NonNullable<ReturnType<FakeTeamServer['teams']['get']>>,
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
            restoreReplayMode: t.restoreReplayMode,
          }))
        return this.json(200, { teams: list })
      }

      // Create team (cloud teamInput: id, name, recovery, teamCommit, teamEnvelopes)
      if (method === 'POST' && path === '/api/v1/teams') {
        if (!rejectUnknownFields(body, ['id', 'name', 'recovery', 'teamCommit', 'teamEnvelopes'])) {
          return this.json(400, { error: 'invalid_request' })
        }
        const teamId = String(body.id)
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

      // Invite preview / chain / claim (exact cloud shapes)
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

      if (method === 'GET' && sub === '/members') {
        return this.json(200, {
          members: [...team.members.values()].map((m) => ({
            accountId: m.accountId,
            displayName: this.users.get(m.accountId)?.name ?? m.accountId.slice(0, 8),
            role: m.role,
            status: m.status,
            generation: 1,
          })),
        })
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

      // Invites (exact cloud schema: accountId / id / inviterId / claimedBy)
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
          expiresAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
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
        if (team.restoreReplayMode) return this.json(409, { error: 'restore_replay_mode' })
        const commitObj = body.commit as { body: string; signature: string }
        const rawBody = fromBase64(commitObj.body)
        const rawSig = fromBase64(commitObj.signature)
        const next = apply(team.state, { body: rawBody, signature: rawSig })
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
        const parsedC = parseCommit(rawBody)
        const senderDev = bytesToUuid(parsedC.signer)
        for (const e of (body.envelopes as Array<{ deviceId: string; envelope: string }>) ?? []) {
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
        for (const task of team.rekeyTasks) {
          if (!task.projectId && !task.doneSeq) task.doneSeq = next.head![0]
        }
        return this.json(200, {
          seq: next.head![0],
          hash: toBase64(hash),
          epoch: next.epoch,
          receipt,
        })
      }

      if (method === 'POST' && sub === '/chain/replay') {
        if (!team.restoreReplayMode) return this.json(409, { error: 'not_in_restore_mode' })
        const list =
          (body.commits as Array<{ body: string; signature: string; receipt: string }>) ?? []
        let applied = 0
        for (const item of list) {
          const rawBody = fromBase64(item.body)
          const parsedC = parseCommit(rawBody)
          if (parsedC.seq < team.commits.length) continue
          const next = apply(team.state, { body: rawBody, signature: fromBase64(item.signature) })
          team.state = next
          team.commits.push({
            seq: parsedC.seq,
            hash: toBase64(digest('commit-hash', rawBody)),
            body: item.body,
            signature: item.signature,
            receipt: item.receipt,
          })
          applied++
        }
        const head = team.commits[team.commits.length - 1]!
        return this.json(200, { head: { seq: head.seq, hash: head.hash }, applied })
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
        const expiresAt = new Date(Date.now() + 48 * 3600_000).toISOString()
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
            .filter((r) => r.status === 'pending')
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
        if (!req) return this.json(404, { error: 'not_found' })
        const action = mReq[2] ?? ''
        if (method === 'GET' && action === '') {
          const challenges = req.challenges.map((c) => ({
            ...c,
            nonce: this.tamperSasChallengeNonce ?? c.nonce,
          }))
          return this.json(200, {
            requestId: req.requestId,
            accountId: req.accountId,
            deviceId: req.deviceId,
            kind: req.kind,
            body: req.body,
            signature: req.signature,
            status: req.status,
            expiresAt: req.expiresAt,
            revealedNonce: req.revealedNonce,
            inviteId: req.inviteId,
            challenges,
          })
        }
        if (method === 'POST' && action === '/sas') {
          const approverDeviceId = String(body.approverDeviceId)
          const dev = team.state.devices.get(approverDeviceId.replace(/-/g, ''))
          if (!dev) return this.json(403, { error: 'forbidden' })
          const expiresAt = new Date(Date.now() + 600_000).toISOString()
          if (!req.challenges.some((c) => c.approverDeviceId === approverDeviceId)) {
            req.challenges.push({
              approverAccountId: accountId,
              approverDeviceId,
              signPk: toBase64(dev.sign),
              kemPk: toBase64(dev.kem),
              nonce: String(body.nonce),
              expiresAt,
            })
          }
          return this.json(200, { expiresAt })
        }
        if (method === 'POST' && action === '/reveal') {
          if (req.revealedNonce) return this.json(409, { error: 'already_revealed' })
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
          team.members.set(req.accountId, {
            accountId: req.accountId,
            role: team.members.get(req.accountId)?.role ?? 'member',
            status: 'active',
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

      // Rekey tasks
      if (method === 'GET' && sub === '/rekey') {
        return this.json(200, { tasks: team.rekeyTasks.filter((t) => !t.doneSeq) })
      }

      // Transfer accept & transfer
      if (sub === '/transfer/accept') {
        if (method === 'POST') {
          const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString()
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
          const found =
            requestedVer !== undefined
              ? list.find((v) => v.version === requestedVer)
              : list[list.length - 1]
          if (!found) return this.json(404, { error: 'not_found' })
          return this.json(200, { id, ...found })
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
        const key = `team:5:${team.id}`
        const list = team.objects.get(key) ?? []
        if (method === 'GET') {
          if (this.failWithdrawalFetch) return this.json(404, { error: 'not_found' })
          const found = mTeamW[1]
            ? list.find((v) => v.version === Number(mTeamW[1]))
            : list[list.length - 1]
          if (!found) return this.json(404, { error: 'not_found' })
          return this.json(200, { id: team.id, ...found })
        }
        if (method === 'PUT' && !mTeamW[1]) {
          if (!rejectUnknownFields(body, ['header', 'ciphertext', 'signature', 'commit'])) {
            return this.json(400, { error: 'invalid_request' })
          }
          const c = body.commit as { body: string; signature: string }
          const rawBody = fromBase64(c.body)
          const next = apply(team.state, { body: rawBody, signature: fromBase64(c.signature) })
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, undefined, next.head![0], hash)
          team.state = next
          team.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: c.body,
            signature: c.signature,
            receipt,
          })
          list.push({
            version: list.length + 1,
            header: String(body.header),
            ciphertext: String(body.ciphertext),
            signature: String(body.signature),
            createdAt: new Date().toISOString(),
          })
          team.objects.set(key, list)
          return this.json(200, {
            id: team.id,
            version: list.length,
            seq: next.head![0],
            receipt,
          })
        }
      }

      // Projects (exact cloud flat schema!)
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

        // Type 1: project metadata read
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

        // §5.5: Project object wraps
        if (method === 'POST' && pSub === '/objects/wraps') {
          if (!rejectUnknownFields(body, ['wraps'])) {
            return this.json(400, { error: 'invalid_request' })
          }
          const incoming = (body.wraps as Array<{ record: string; signature: string }>) ?? []
          for (const w of incoming) {
            const raw = fromBase64(w.record)
            const m = decode(raw) as Map<number, unknown>
            const objType = Number(m.get(4))
            const objId = bytesToUuid(m.get(5) as Uint8Array)
            const ver = Number(m.get(6))
            const key = `proj:${proj.id}:${objType}:${objId}:${ver}`
            const existing = team.wraps.get(key) ?? []
            existing.push(w)
            team.wraps.set(key, existing)
          }
          return this.json(200, { stored: incoming.length })
        }

        // Project members PUT / DELETE
        const mPMember = /^\/members\/([^/]+)$/.exec(pSub)
        if (mPMember && method === 'PUT') {
          if (!rejectUnknownFields(body, ['role', 'projectCommit', 'projectEnvelopes'])) {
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
          proj.members.set(targetId, { accountId: targetId, role })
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
          // Enforce cloud's countMissingBackfillEpochs check on final empty-project recovery commits!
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
          for (const task of team.rekeyTasks) {
            if (task.projectId === proj.id && !task.doneSeq && !next.recovering) {
              task.doneSeq = next.head![0]
            }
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
          if (!rejectUnknownFields(body, ['id', 'header', 'ciphertext', 'signature', 'commit'])) {
            return this.json(400, { error: 'invalid_request' })
          }
          const c = body.commit as { body: string; signature: string }
          const rawBody = fromBase64(c.body)
          const next = apply(
            proj.state,
            { body: rawBody, signature: fromBase64(c.signature) },
            team.state,
          )
          const hash = digest('commit-hash', rawBody)
          const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
          proj.state = next
          proj.commits.push({
            seq: next.head![0],
            hash: toBase64(hash),
            body: c.body,
            signature: c.signature,
            receipt,
          })
          const repoId = String(body.id)
          const key = `proj:${proj.id}:2:${repoId}`
          const list = team.objects.get(key) ?? []
          list.push({
            version: list.length + 1,
            header: String(body.header),
            ciphertext: String(body.ciphertext),
            signature: String(body.signature),
            createdAt: new Date().toISOString(),
          })
          team.objects.set(key, list)
          return this.json(201, {
            id: repoId,
            version: list.length,
            seq: next.head![0],
            receipt,
          })
        }
        const mRepo = /^\/repositories\/([^/]+)(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mRepo && method === 'GET') {
          const list = team.objects.get(`proj:${proj.id}:2:${mRepo[1]}`) ?? []
          const found = mRepo[2]
            ? list.find((v) => v.version === Number(mRepo[2]))
            : list[list.length - 1]
          if (!found) return this.json(404, { error: 'not_found' })
          return this.json(200, { id: mRepo[1], ...found })
        }

        // Type 4: Activations
        const mAct = /^\/activations(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mAct) {
          const key = `proj:${proj.id}:4:${proj.id}`
          const list = team.objects.get(key) ?? []
          if (method === 'GET') {
            const found = mAct[1]
              ? list.find((v) => v.version === Number(mAct[1]))
              : list[list.length - 1]
            if (!found) return this.json(404, { error: 'not_found' })
            return this.json(200, { id: proj.id, ...found })
          }
          if (method === 'PUT' && !mAct[1]) {
            if (!rejectUnknownFields(body, ['header', 'ciphertext', 'signature', 'commit'])) {
              return this.json(400, { error: 'invalid_request' })
            }
            const c = body.commit as { body: string; signature: string }
            const rawBody = fromBase64(c.body)
            const next = apply(
              proj.state,
              { body: rawBody, signature: fromBase64(c.signature) },
              team.state,
            )
            const hash = digest('commit-hash', rawBody)
            const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
            proj.state = next
            proj.commits.push({
              seq: next.head![0],
              hash: toBase64(hash),
              body: c.body,
              signature: c.signature,
              receipt,
            })
            list.push({
              version: list.length + 1,
              header: String(body.header),
              ciphertext: String(body.ciphertext),
              signature: String(body.signature),
              createdAt: new Date().toISOString(),
            })
            team.objects.set(key, list)
            return this.json(200, {
              id: proj.id,
              version: list.length,
              seq: next.head![0],
              receipt,
            })
          }
        }

        // Type 5: Project withdrawals
        const mPW = /^\/withdrawals(?:\/versions\/(\d+))?$/.exec(pSub)
        if (mPW) {
          const key = `proj:${proj.id}:5:${proj.id}`
          const list = team.objects.get(key) ?? []
          if (method === 'GET') {
            if (this.failWithdrawalFetch) return this.json(404, { error: 'not_found' })
            const found = mPW[1]
              ? list.find((v) => v.version === Number(mPW[1]))
              : list[list.length - 1]
            if (!found) return this.json(404, { error: 'not_found' })
            return this.json(200, { id: proj.id, ...found })
          }
          if (method === 'PUT' && !mPW[1]) {
            if (!rejectUnknownFields(body, ['header', 'ciphertext', 'signature', 'commit'])) {
              return this.json(400, { error: 'invalid_request' })
            }
            const c = body.commit as { body: string; signature: string }
            const rawBody = fromBase64(c.body)
            const next = apply(
              proj.state,
              { body: rawBody, signature: fromBase64(c.signature) },
              team.state,
            )
            const hash = digest('commit-hash', rawBody)
            const receipt = this.signReceipt(team.id, proj.id, next.head![0], hash)
            proj.state = next
            proj.commits.push({
              seq: next.head![0],
              hash: toBase64(hash),
              body: c.body,
              signature: c.signature,
              receipt,
            })
            list.push({
              version: list.length + 1,
              header: String(body.header),
              ciphertext: String(body.ciphertext),
              signature: String(body.signature),
              createdAt: new Date().toISOString(),
            })
            team.objects.set(key, list)
            return this.json(200, {
              id: proj.id,
              version: list.length,
              seq: next.head![0],
              receipt,
            })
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
            const found =
              requestedVer !== undefined
                ? list.find((v) => v.version === requestedVer)
                : list[list.length - 1]
            if (!found) return this.json(404, { error: 'not_found' })
            return this.json(200, { id, ...found })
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
  let drop: { path: RegExp; how: 'network' | 'lost' | number } | null = null
  const ownerId = generateUuidV4()
  const memberId = generateUuidV4()

  beforeEach(() => {
    drop = null
    ownerDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-owner-'))
    memberDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-member-'))
    secondDevDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-dev2-'))
    server = new FakeTeamServer()
    server.users.set(ownerId, { id: ownerId, name: 'Lin Xiao' })
    server.users.set(memberId, { id: memberId, name: 'Chen Mo' })
  })

  afterEach(() => {
    rmSync(ownerDir, { recursive: true, force: true })
    rmSync(memberDir, { recursive: true, force: true })
    rmSync(secondDevDir, { recursive: true, force: true })
  })

  function makeManager(
    dir: string,
    accountId: string,
    opts?: { cipher?: IdentityCipher; omitReceiptPk?: boolean },
  ): TeamManager {
    const transport: TeamTransportContext = {
      instanceId: server.instanceId,
      instanceUuid: server.instanceId,
      storageKey: 'a'.repeat(32),
      origin: server.origin,
      name: 'Shanque Internal',
      mode: 'self-hosted',
      egress: 'internal',
      recovery: 'members-only',
      ...(opts?.omitReceiptPk ? {} : { receiptPk: toBase64(server.receiptPk) }),
      allowedGitHosts: ['git.shanque.example'],
      accountId,
      accountName: server.users.get(accountId)?.name ?? null,
      instanceAdmin: false,
      bearer: 'test-bearer',
      fetcher: async (url: string, init?: RequestInit) => {
        if (!drop?.path.test(new URL(url).pathname)) return server.fetcherFor(accountId)(url, init)
        // Number: gateway or maintenance page without structured team-server JSON error.
        if (typeof drop.how === 'number') return new Response('<html></html>', { status: drop.how })
        // 'lost': server received and processed the request, but the HTTP response was lost in flight.
        if (drop.how === 'lost') await server.fetcherFor(accountId)(url, init)
        throw new TypeError('fetch failed')
      },
    }
    return new TeamManager({
      userDataPath: dir,
      cipher: opts?.cipher ?? fakeCipher(),
      resolveTransport: async (id) => (id === server.instanceId ? transport : null),
      listAccounts: () => [{ ...transport, access: 'open' }],
      rekeyJitterMs: 0,
      changed: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })
  }

  async function bootstrapTeam(owner: TeamManager, name = 'Shanque Mobile') {
    const prep = await owner.prepareRecoveryCode(3)
    if (!prep.ok) throw new Error('prep failed')
    const created = await owner.createTeam({
      instanceId: server.instanceId,
      name,
      recoveryMode: 'members-only',
      recoveryDraftToken: prep.data.draftToken,
      confirmedGroups: prep.data.verifyGroups.map((g) => ({ index: g.index, value: g.expected })),
    })
    if (!created.ok) throw new Error(`createTeam failed: ${created.code}`)
    return { teamId: created.data.teamId, ytrkCode: prep.data.code }
  }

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
    })
    expect(ycrsReject.ok).toBe(false)
    if (!ycrsReject.ok) expect(ycrsReject.code).toBe('offline_only')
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
      confirmedSafetyCodeGroups: codeGroups,
    })
    expect(approved.ok).toBe(true)
    expect(server.confirmOpenInviteCalls).toBe(1)

    // Member sees method-4 secondary confirmation, confirms it, and immediately unlocks the attached project!
    await member.syncTeam(server.instanceId, teamId)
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
    const transferred = await owner.executeOwnerTransfer({
      teamId,
      newOwnerAccountId: memberId,
      oldRecoveryCode: ytrkCode,
    })
    expect(transferred.ok).toBe(true)
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myRole).toBe('owner')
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
    const ownerProj = owner.snapshot().byTeamId[teamId]!.projects[0]!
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
    if (!enroll2.ok) return

    await owner.syncTeam(server.instanceId, teamId)
    const ownReq = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    expect(ownReq.isOwnDevice).toBe(true)
    const approved2 = await owner.approveDeviceRequest({
      teamId,
      requestId: ownReq.requestId,
      method: 'own-qr',
      scannedQrPayload: enroll2.data.qrPayload,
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
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.reasonCode).toBe('chain_conflict')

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
    expect(ownerB.snapshot().byTeamId[teamB]!.summary.lockState.reasonCode).toBe('invalid_object')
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

  it.each([403, 404] as const)('1 keeps the team keys when a gateway answers %s', async (how) => {
    const owner = makeManager(ownerDir, ownerId)
    const { teamId } = await bootstrapTeam(owner)
    drop = { path: /.*/, how }
    await owner.syncTeam(server.instanceId, teamId)
    drop = null
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('approved')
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
    const saved = (manager: TeamManager) => {
      const detail = manager.snapshot().byTeamId[teamId]
      return {
        projects: detail?.projects.map((p) => p.name),
        resources: detail?.resources.map((r) => r.name),
        members: detail?.members.map((m) => m.displayName),
      }
    }
    const online = saved(owner)
    drop = { path: /.*/, how: 'network' }
    await owner.syncTeam(server.instanceId, teamId)
    const restarted = makeManager(ownerDir, ownerId)
    await restarted.syncAllTeams()
    expect({ offline: saved(owner), restarted: saved(restarted) }).toEqual({
      offline: online,
      restarted: online,
    })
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
    const first = await makeManager(secondDevDir, ownerId).startOwnDeviceEnrollment(
      teamId,
      server.instanceId,
    )
    const second = await makeManager(memberDir, ownerId).startOwnDeviceEnrollment(
      teamId,
      server.instanceId,
    )
    if (!first.ok || !second.ok) throw new Error('request failed')
    await owner.syncTeam(server.instanceId, teamId)
    const approve = (scannedQrPayload: string) =>
      owner.approveDeviceRequest({
        teamId,
        requestId: first.data.requestId,
        method: 'own-qr',
        scannedQrPayload,
      })
    expect((await approve(second.data.qrPayload)).ok).toBe(false)
    expect(owner.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('none')
    expect(await approve(first.data.qrPayload)).toEqual({ ok: true, data: undefined })
  })

  it('4 does not call a timed out check a mismatch', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)
    const { teamId, requestId, approverDeviceId } = await startedCheck(owner, member)
    const shown = await member.lockAndRevealSas(teamId, approverDeviceId)
    if (!shown.ok) throw new Error('reveal failed')
    // Real server only returns active SAS challenges; once 10 min passes, challenges is empty.
    server.teams.get(teamId)!.requests.get(requestId)!.challenges = []
    const result = await owner.approveDeviceRequest({
      teamId,
      requestId,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: shown.data.safetyCode.split(' '),
    })
    expect(result.ok ? 'ok' : result.code).not.toBe('sas_mismatch')
    expect(result.ok ? 'ok' : result.code).toBe('sas_expired')

    // Applicant observes timeout, and can re-request cleanly (discarding old request).
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.myPendingEnrollment?.sasTimedOut).toBe(true)
    const reReq = await member.startOwnDeviceEnrollment(teamId, server.instanceId)
    expect(reReq.ok).toBe(true)
    if (!reReq.ok) return
    expect(reReq.data.requestId).not.toBe(requestId)
    expect(member.snapshot().byTeamId[teamId]!.myPendingEnrollment?.sasTimedOut).toBe(false)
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
})
