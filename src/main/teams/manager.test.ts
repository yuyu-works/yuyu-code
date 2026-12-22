import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { encode, fields } from '@shared/team-crypto/cbor'
import { apply, initial, type State } from '@shared/team-crypto/chain'
import { parseCommit } from '@shared/team-crypto/commit'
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

/**
 * In-memory fake C2 + C3a + C3b server speaking the exact v5.1 HTTP/JSON wire contract.
 * Signs real Ed25519 receipts with its receipt key and enforces chain continuity, SAS
 * commitment-reveal, invite preview/claim/chain, envelopes, objects, rekey, transfer, and replay.
 */
class FakeTeamServer {
  readonly instanceId = generateUuidV4()
  readonly origin = 'https://yuyu.shanque.example'
  readonly receiptSeed = randomBytes(32)
  readonly receiptPk = ed25519.getPublicKey(this.receiptSeed)
  readonly users = new Map<string, { id: string; name: string }>()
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
          inviteId: string
          token: string
          inviterId: string
          targetAccountId: string | null
          projectId: string | null
          status: 'open' | 'pending' | 'claimed' | 'revoked'
          expiresAt: string
          createdAt: string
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
        }
      >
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
      alarms: Array<Record<string, unknown>>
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

  fetcherFor(accountId: string): (url: string, init?: RequestInit) => Promise<Response> {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      const parsed = new URL(url)
      const path = parsed.pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}

      // List teams
      if (method === 'GET' && path === '/api/v1/teams') {
        const list = [...this.teams.values()]
          .filter((t) => t.members.has(accountId))
          .map((t) => ({
            id: t.id,
            name: t.name,
            ownerId: t.ownerId,
            recovery: t.recoveryMode,
            role: t.members.get(accountId)?.role ?? 'member',
            memberStatus: t.members.get(accountId)?.status ?? 'active',
            restoreReplayMode: t.restoreReplayMode,
          }))
        return this.json(200, { teams: list })
      }

      // Create team (genesis)
      if (method === 'POST' && path === '/api/v1/teams') {
        const teamId = String(body.id)
        const name = String(body.name)
        const commitObj = body.commit as { body: string; signature: string }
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
          objects: new Map(),
          alarms: [],
        }
        const envs = (body.envelopes as Array<{ deviceId: string; envelope: string }>) ?? []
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
        return this.json(201, { id: teamId, teamSeq: 0, teamEpoch: 1, receipt })
      }

      // Invite preview / chain / claim
      if (method === 'POST' && path === '/api/v1/team-invites/preview') {
        const token = String(body.token)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token) {
              return this.json(200, {
                teamId: t.id,
                teamName: t.name,
                inviterId: inv.inviterId,
                inviterName: this.users.get(inv.inviterId)?.name ?? 'Owner',
                projectId: inv.projectId,
                recovery: t.recoveryMode,
                directed: inv.targetAccountId !== null,
                expiresAt: inv.expiresAt,
              })
            }
          }
        }
        return this.json(404, { error: 'expired' })
      }
      if (method === 'POST' && path === '/api/v1/team-invites/chain') {
        const token = String(body.token)
        const fromSeq = Number(body.fromSeq ?? 0)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token) {
              const head = t.commits[t.commits.length - 1]!
              return this.json(200, {
                teamId: t.id,
                head: { seq: head.seq, hash: head.hash },
                commits: t.commits.filter((c) => c.seq >= fromSeq),
                hasMore: false,
              })
            }
          }
        }
        return this.json(404, { error: 'not_found' })
      }
      if (method === 'POST' && path === '/api/v1/team-invites/claim') {
        const token = String(body.token)
        for (const t of this.teams.values()) {
          for (const inv of t.invites.values()) {
            if (inv.token === token) {
              const status = inv.targetAccountId ? 'active' : 'pending'
              inv.status = inv.targetAccountId ? 'claimed' : 'pending'
              if (!t.members.has(accountId)) {
                t.members.set(accountId, {
                  accountId,
                  role: 'member',
                  status: status === 'active' ? 'active' : 'pending',
                })
              }
              return this.json(200, { teamId: t.id, inviteId: inv.inviteId, status })
            }
          }
        }
        return this.json(404, { error: 'expired' })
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
          })),
        })
      }

      if (method === 'POST' && sub === '/invites') {
        const inviteId = generateUuidV4()
        const token = Buffer.from(randomBytes(32)).toString('base64url')
        const inv = {
          inviteId,
          token,
          inviterId: accountId,
          targetAccountId: typeof body.targetAccountId === 'string' ? body.targetAccountId : null,
          projectId: typeof body.projectId === 'string' ? body.projectId : null,
          status: 'open' as const,
          expiresAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
          createdAt: new Date().toISOString(),
        }
        team.invites.set(inviteId, inv)
        return this.json(201, {
          inviteId,
          link: `${this.origin}/team/invite#${token}`,
          expiresAt: inv.expiresAt,
          createdAt: inv.createdAt,
        })
      }

      if (method === 'GET' && sub === '/invites') {
        return this.json(200, {
          invites: [...team.invites.values()].map((inv) => ({
            inviteId: inv.inviteId,
            targetAccountId: inv.targetAccountId,
            projectId: inv.projectId,
            status: inv.status,
            link: `${this.origin}/team/invite#${inv.token}`,
            expiresAt: inv.expiresAt,
            createdAt: inv.createdAt,
          })),
        })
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
        const parsedReq = await import('@shared/team-crypto/identity').then((m) =>
          m.verifyEnrollment({ body: rawBody, signature: fromBase64(String(body.signature)) }),
        )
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
          return this.json(200, {
            requestId: req.requestId,
            accountId: req.accountId,
            deviceId: req.deviceId,
            status: req.status,
            revealedNonce: req.revealedNonce,
            challenges: req.challenges,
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
          return this.json(200, {
            teamSeq: next.head![0],
            teamEpoch: next.epoch,
            teamReceipt: receipt,
          })
        }
      }

      // Envelopes
      const mEnv = /^\/devices\/([^/]+)\/envelopes\/from\/(\d+)$/.exec(sub)
      if (method === 'GET' && mEnv) {
        const devId = mEnv[1]!
        const fromEpoch = Number(mEnv[2])
        const envs = team.envelopes
          .filter((e) => e.scopeProjectId === '' && e.deviceId === devId && e.epoch >= fromEpoch)
          .map((e) => ({ epoch: e.epoch, senderDeviceId: e.senderDeviceId, envelope: e.envelope }))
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

      // Security alarms
      if (method === 'POST' && sub === '/security-alarms') {
        team.alarms.push(body)
        return this.json(202, { ok: true })
      }

      // Team resources & withdrawals
      if (method === 'GET' && sub === '/resources') {
        const items: Array<Record<string, unknown>> = []
        for (const [k, vers] of team.objects.entries()) {
          if (k.startsWith('team:3:')) {
            const resourceId = k.slice('team:3:'.length)
            for (const v of vers) items.push({ resourceId, ...v })
          }
        }
        return this.json(200, { resources: items })
      }
      if ((method === 'POST' || method === 'PUT') && sub.startsWith('/resources')) {
        const resourceId = String(body.resourceId ?? sub.split('/')[2])
        const key = `team:3:${resourceId}`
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
        return this.json(200, { resourceId, version })
      }
      if (method === 'PUT' && sub === '/withdrawals') {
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
        const key = `team:5:${team.id}`
        const list = team.objects.get(key) ?? []
        const obj = body.object as { header: string; ciphertext: string; signature: string }
        list.push({ version: list.length + 1, ...obj, createdAt: new Date().toISOString() })
        team.objects.set(key, list)
        return this.json(200, { seq: next.head![0], receipt })
      }

      // Team objects GET
      const mTeamObj = /^\/objects\/(\d+)\/([^/]+)\/(latest|versions\/(\d+))$/.exec(sub)
      if (method === 'GET' && mTeamObj) {
        const key = `team:${mTeamObj[1]}:${mTeamObj[2]}`
        const list = team.objects.get(key) ?? []
        const found =
          mTeamObj[3] === 'latest'
            ? list[list.length - 1]
            : list.find((v) => v.version === Number(mTeamObj[4]))
        if (!found) return this.json(404, { error: 'not_found' })
        return this.json(200, found)
      }

      // Projects
      if (method === 'GET' && sub === '/projects') {
        return this.json(200, {
          projects: [...team.projects.values()].map((p) => ({ id: p.id, code: p.code })),
        })
      }
      if (method === 'POST' && sub === '/projects') {
        const projectId = String(body.id)
        const c0 = body.genesisCommit as { body: string; signature: string }
        const c1 = body.metadataCommit as { body: string; signature: string }
        const metaObj = body.metadataObject as {
          header: string
          ciphertext: string
          signature: string
        }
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
        })
        team.objects.set(`proj:${projectId}:1:${projectId}`, [
          { version: 1, ...metaObj, createdAt: new Date().toISOString() },
        ])
        const parsed0 = parseCommit(raw0)
        const senderDev = bytesToUuid(parsed0.signer)
        for (const e of (body.envelopes as Array<{ deviceId: string; envelope: string }>) ?? []) {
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
          code: `P-${team.projects.size}`,
          projectSeq: 1,
          projectEpoch: 1,
          receipts: [r0, r1],
        })
      }

      const mProj = /^\/projects\/([^/]+)(\/.*)?$/.exec(sub)
      if (mProj) {
        const proj = team.projects.get(mProj[1]!)
        if (!proj) return this.json(404, { error: 'not_found' })
        const pSub = mProj[2] ?? ''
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
        const mPEnv = /^\/devices\/([^/]+)\/envelopes\/from\/(\d+)$/.exec(pSub)
        if (method === 'GET' && mPEnv) {
          const envs = team.envelopes
            .filter(
              (e) =>
                e.scopeProjectId === proj.id &&
                e.deviceId === mPEnv[1] &&
                e.epoch >= Number(mPEnv[2]),
            )
            .map((e) => ({
              epoch: e.epoch,
              senderDeviceId: e.senderDeviceId,
              envelope: e.envelope,
            }))
          return this.json(200, { envelopes: envs })
        }
        if (method === 'POST' && pSub === '/repositories') {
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
          const obj = body.object as { header: string; ciphertext: string; signature: string }
          const key = `proj:${proj.id}:2:${repoId}`
          const list = team.objects.get(key) ?? []
          list.push({ version: list.length + 1, ...obj, createdAt: new Date().toISOString() })
          team.objects.set(key, list)
          return this.json(201, { id: repoId, seq: next.head![0], receipt })
        }
        if (method === 'PUT' && pSub === '/activations') {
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
          const obj = body.object as { header: string; ciphertext: string; signature: string }
          const key = `proj:${proj.id}:4:${proj.id}`
          const list = team.objects.get(key) ?? []
          list.push({ version: list.length + 1, ...obj, createdAt: new Date().toISOString() })
          team.objects.set(key, list)
          return this.json(200, { seq: next.head![0], receipt })
        }
        if (method === 'PUT' && pSub === '/withdrawals') {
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
          const obj = body.object as { header: string; ciphertext: string; signature: string }
          const key = `proj:${proj.id}:5:${proj.id}`
          const list = team.objects.get(key) ?? []
          list.push({ version: list.length + 1, ...obj, createdAt: new Date().toISOString() })
          team.objects.set(key, list)
          return this.json(200, { seq: next.head![0], receipt })
        }
        if (method === 'GET' && pSub === '/resources') {
          const items: Array<Record<string, unknown>> = []
          for (const [k, vers] of team.objects.entries()) {
            if (k.startsWith(`proj:${proj.id}:3:`)) {
              const resourceId = k.slice(`proj:${proj.id}:3:`.length)
              for (const v of vers) items.push({ resourceId, ...v })
            }
          }
          return this.json(200, { resources: items })
        }
        if ((method === 'POST' || method === 'PUT') && pSub.startsWith('/resources')) {
          const resourceId = String(body.resourceId ?? pSub.split('/')[2])
          const key = `proj:${proj.id}:3:${resourceId}`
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
          return this.json(200, { resourceId, version })
        }
        const mPObj = /^\/objects\/(\d+)\/([^/]+)\/(latest|versions\/(\d+))$/.exec(pSub)
        if (method === 'GET' && mPObj) {
          const key = `proj:${proj.id}:${mPObj[1]}:${mPObj[2]}`
          const list = team.objects.get(key) ?? []
          const found =
            mPObj[3] === 'latest'
              ? list[list.length - 1]
              : list.find((v) => v.version === Number(mPObj[4]))
          if (!found) return this.json(404, { error: 'not_found' })
          return this.json(200, found)
        }
      }

      return this.json(404, { error: 'not_found' })
    }
  }
}

describe('TeamManager end-to-end protocol workflows against fake C3b server', () => {
  let ownerDir: string
  let memberDir: string
  let server: FakeTeamServer
  const ownerId = generateUuidV4()
  const memberId = generateUuidV4()

  beforeEach(() => {
    ownerDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-owner-'))
    memberDir = mkdtempSync(join(tmpdir(), 'yuyu-tm-member-'))
    server = new FakeTeamServer()
    server.users.set(ownerId, { id: ownerId, name: 'Lin Xiao' })
    server.users.set(memberId, { id: memberId, name: 'Chen Mo' })
  })

  afterEach(() => {
    rmSync(ownerDir, { recursive: true, force: true })
    rmSync(memberDir, { recursive: true, force: true })
  })

  function makeManager(dir: string, accountId: string, cipher = fakeCipher()): TeamManager {
    const transport: TeamTransportContext = {
      instanceId: server.instanceId,
      instanceUuid: server.instanceId,
      storageKey: 'a'.repeat(32),
      origin: server.origin,
      name: 'Shanque Internal',
      mode: 'self-hosted',
      egress: 'internal',
      recovery: 'members-only',
      receiptPk: toBase64(server.receiptPk),
      allowedGitHosts: ['git.shanque.example'],
      accountId,
      accountName: server.users.get(accountId)?.name ?? null,
      instanceAdmin: false,
      bearer: 'test-bearer',
      fetcher: server.fetcherFor(accountId),
    }
    return new TeamManager({
      userDataPath: dir,
      cipher,
      resolveTransport: async (id) => (id === server.instanceId ? transport : null),
      listSignedInInstanceIds: () => [server.instanceId],
      rekeyJitterMs: 0,
      changed: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })
  }

  it('runs team creation (with 4-group YTRK check), directed 4-part invite, project/repo/plain-text resource publish/activate/withdraw, SAS enrollment, transfer, and YCRS rejection', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)

    // 1. Create team requires valid 4-group YTRK confirmation.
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

    // 2. Owner creates a directed invite -> native 4-part link keeps secret `v` off https:// web link.
    const inv = await owner.createInvite({
      teamId,
      targetAccountId: memberId,
      targetLabel: 'Chen Mo',
    })
    expect(inv.ok).toBe(true)
    if (!inv.ok) return
    expect(inv.data.nativeLink).toContain(`yuyu://team/invite/${server.instanceId}#`)
    expect(inv.data.webLink.split('#')[1]).not.toContain('.') // web link fragment has ONLY 1-part token

    // 3. Member previews & joins using native 4-part link (verifies chain anchor!) and enrolls device.
    const preview = await member.previewInviteWithChain(inv.data.nativeLink!)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.data.anchorVerified).toBe(true)

    const joined = await member.joinAndEnrollFromInvite(inv.data.nativeLink!)
    expect(joined.ok).toBe(true)

    // 4. Owner syncs, sees verified link-MAC enrollment request, and approves member's first device.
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

    // 5. Member syncs and unlocks TK_2 automatically.
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('approved')

    // 6. Owner creates a project (with YPRK), registers repository locator, publishes plain-text skill, activates, then withdraws.
    const preparedYprk = await owner.prepareRecoveryCode(4)
    expect(preparedYprk.ok).toBe(true)
    if (!preparedYprk.ok) return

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

    const resV1 = await owner.publishResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      kind: 'skill',
      name: 'Mobile Coding Guide',
      body: '# Mobile Guide\n\nWrite failing tests first.',
      summary: 'Initial guide',
    })
    expect(resV1.ok).toBe(true)
    if (!resV1.ok) return

    // Draft is NOT active until activated via type 4 op 28.
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.resources[0]!.active).toBe(false)

    const activated = await owner.activateProjectResources({
      teamId,
      projectId,
      entries: [
        {
          resourceId: resV1.data.resourceId,
          scope: 'project',
          version: resV1.data.version,
          digestHex: resV1.data.digestHex,
        },
      ],
    })
    expect(activated.ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.resources[0]!.active).toBe(true)

    // Withdraw overrides activation (mode 2 security withdrawal).
    const withdrawn = await owner.withdrawResourceVersion({
      teamId,
      scope: 'project',
      projectId,
      resourceId: resV1.data.resourceId,
      resourceScope: 'project',
      version: resV1.data.version,
      reason: 'security',
      mode: 'security-stop',
    })
    expect(withdrawn.ok).toBe(true)
    await owner.syncTeam(server.instanceId, teamId)
    expect(owner.snapshot().byTeamId[teamId]!.resources[0]!.active).toBe(false)
    expect(owner.snapshot().byTeamId[teamId]!.resources[0]!.withdrawn?.mode).toBe('security-stop')

    // 7. Online client rejects YCRS company recovery shares immediately.
    const ycrsReject = await owner.recoverTeamWithCode({
      teamId,
      recoveryCode: 'YCRS-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF',
    })
    expect(ycrsReject.ok).toBe(false)
    if (!ycrsReject.ok) expect(ycrsReject.code).toBe('offline_only')

    // 8. Atomic owner transfer: member pre-signs transfer-accept, owner executes single-commit transfer.
    const memberNewYtrk = await member.prepareRecoveryCode(3)
    expect(memberNewYtrk.ok).toBe(true)
    if (!memberNewYtrk.ok) return

    const acceptRes = await member.prepareTransferAccept({
      teamId,
      recoveryDraftToken: memberNewYtrk.data.draftToken,
      confirmedGroups: memberNewYtrk.data.verifyGroups.map((g) => ({
        index: g.index,
        value: g.expected,
      })),
    })
    expect(acceptRes.ok).toBe(true)

    await owner.syncTeam(server.instanceId, teamId)
    const transferred = await owner.executeOwnerTransfer({
      teamId,
      newOwnerAccountId: memberId,
      oldRecoveryCode: preparedYtrk.data.code,
    })
    expect(transferred.ok).toBe(true)

    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myRole).toBe('owner')
  })

  it('enforces commitment-reveal SAS 3-group check without skipping, method-4 secondary confirmation, auto-rekey shrink-only alarm, and restore replay', async () => {
    const owner = makeManager(ownerDir, ownerId)
    const member = makeManager(memberDir, memberId)

    const ytrk = await owner.prepareRecoveryCode(3)
    if (!ytrk.ok) throw new Error('prep failed')
    const created = await owner.createTeam({
      instanceId: server.instanceId,
      name: 'Pay Team',
      recoveryMode: 'members-only',
      recoveryDraftToken: ytrk.data.draftToken,
      confirmedGroups: ytrk.data.verifyGroups.map((g) => ({ index: g.index, value: g.expected })),
    })
    if (!created.ok) throw new Error('create failed')
    const teamId = created.data.teamId

    // Open invite (1-part web link -> method 4 -> unverified preview, requires SAS + secondary confirm).
    const openInv = await owner.createInvite({ teamId })
    if (!openInv.ok) throw new Error('invite failed')
    const prev4 = await member.previewInviteWithChain(openInv.data.webLink)
    expect(prev4.ok).toBe(true)
    if (!prev4.ok) return
    expect(prev4.data.anchorVerified).toBe(false)

    await member.joinAndEnrollFromInvite(openInv.data.webLink)
    await owner.syncTeam(server.instanceId, teamId)
    const req = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!

    // Approver sends SAS challenge; applicant locks approver & reveals nonce.
    const ch = await owner.startSasChallenge(teamId, req.requestId)
    expect(ch.ok).toBe(true)

    await member.syncTeam(server.instanceId, teamId)
    const myEnroll = member.snapshot().byTeamId[teamId]!.myPendingEnrollment!
    expect(myEnroll.challenges).toHaveLength(1)

    const revealed = await member.lockAndRevealSas(teamId, myEnroll.challenges[0]!.approverDeviceId)
    expect(revealed.ok).toBe(true)
    if (!revealed.ok) return

    // Approver computes matching 3-group 5-digit safety code.
    await owner.syncTeam(server.instanceId, teamId)
    const approverReq = owner.snapshot().byTeamId[teamId]!.enrollmentRequests[0]!
    expect(approverReq.safetyCode).toBe(revealed.data.safetyCode)

    // Approving with wrong or missing safety code groups MUST fail (no skip!).
    const wrongSas = await owner.approveDeviceRequest({
      teamId,
      requestId: req.requestId,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: ['00000', '00000', '00000'],
    })
    expect(wrongSas.ok).toBe(false)
    if (!wrongSas.ok) expect(wrongSas.code).toBe('sas_mismatch')

    // Approving with exact 3 groups succeeds.
    const okSas = await owner.approveDeviceRequest({
      teamId,
      requestId: req.requestId,
      method: 'admin-sas',
      confirmedSafetyCodeGroups: revealed.data.safetyCode.split(' '),
    })
    expect(okSas.ok).toBe(true)

    // Member syncs -> must confirm method-4 verified recovery mode before unlocking!
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('needs-method4-confirm')
    const confirmed = await member.confirmMethod4Join(teamId, true)
    expect(confirmed.ok).toBe(true)
    expect(member.snapshot().byTeamId[teamId]!.summary.myDeviceStatus).toBe('approved')

    // Auto-rekey rejects malicious server task asking to remove the owner and raises security alarm!
    const teamRec = server.teams.get(teamId)!
    teamRec.rekeyTasks.push({
      id: generateUuidV4(),
      reason: 'member_removed',
      targetAccountId: ownerId,
      createdAt: new Date().toISOString(),
    })
    await member.syncTeam(server.instanceId, teamId)
    expect(member.snapshot().byTeamId[teamId]!.summary.lockState.level).toBe('alarm')
    expect(teamRec.alarms.length).toBeGreaterThanOrEqual(1)

    // Restore replay mode uploads stored verified chain commits + receipts cleanly.
    teamRec.rekeyTasks = []
    teamRec.restoreReplayMode = true
    // Truncate server tail to simulate backup restore.
    const savedTail = teamRec.commits.pop()!
    teamRec.state = initial(
      { instance: uuidToBytes(server.instanceId), team: uuidToBytes(teamId) },
      2,
    )
    for (const c of teamRec.commits) {
      teamRec.state = apply(teamRec.state, {
        body: fromBase64(c.body),
        signature: fromBase64(c.signature),
      })
    }
    const replayed = await owner.replayRestoreHistory(teamId)
    expect(replayed.ok).toBe(true)
    if (replayed.ok) expect(replayed.data.applied).toBe(1)
    expect(teamRec.commits[teamRec.commits.length - 1]!.hash).toBe(savedTail.hash)
  })
})
