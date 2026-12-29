import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { instanceDataDir, removeInstanceStorage } from '../instances/storage'
import * as jsonFile from '../json-file'
import { readTeamState, teamDirPath } from './storage'
import { approvedDesktop, pendingReply } from './testing-member'

describe('removing a company server during team sync', () => {
  it.each([
    { route: '/api/v1/teams', readd: true },
    { route: '/chain/from/', readd: false },
    { route: '/members', readd: true },
  ])('discards a late $route response (re-added: $readd)', async ({ route, readd }) => {
    const { teams, owner, teamId, dir, accounts, changes, answerWith } = await approvedDesktop()
    const { storageKey, instanceId, accountId } = owner
    const root = instanceDataDir(dir, storageKey)
    const teamDir = teamDirPath(dir, storageKey, accountId, teamId)
    expect(existsSync(teamDir)).toBe(true)
    const reply = pendingReply()
    const listing = route === '/api/v1/teams'
    answerWith(async (path) => {
      if (listing ? path === route : path.includes(route)) await reply.wait()
    })
    // A list is requested before any of its teams has entered the per-team queue.
    const sync = listing
      ? teams.syncAllTeams()
      : teams.act(teamId, () => teams.syncTeam(instanceId, teamId))
    await reply.started
    try {
      accounts.length = 0
      // Removal must not need a response from the server it is removing.
      await teams.invalidateInstance(storageKey)
      await teams.syncAllTeams()
      await removeInstanceStorage(dir, storageKey)
      expect(existsSync(root)).toBe(false)
      expect(teams.snapshot().byTeamId[teamId]).toBeUndefined()
      changes.length = 0
      // The directory key, account and URL are all identical on a second sign-in.
      if (readd) accounts.push({ ...owner })
    } finally {
      reply.release()
      await sync
    }

    expect.soft(existsSync(root)).toBe(false)
    expect.soft(existsSync(teamDir)).toBe(false)
    expect.soft(changes.some((snapshot) => snapshot.byTeamId[teamId])).toBe(false)
    expect(teams.snapshot().byTeamId[teamId]).toBeUndefined()
  })

  it('allows new teams to sync after adding the same server and account again', async () => {
    const desk = await approvedDesktop()
    const { teams, owner, teamId, accounts, dir, changes } = desk
    const { storageKey, instanceId, accountId } = owner
    const gate = pendingReply()
    desk.answerWith(async (path) => {
      if (path.endsWith(`/${teamId}/members`)) await gate.wait()
    })
    const old = teams.act(teamId, () => teams.syncTeam(instanceId, teamId))
    await gate.started
    let fresh: string
    try {
      accounts.length = 0
      await teams.invalidateInstance(storageKey)
      await teams.syncAllTeams()
      await removeInstanceStorage(dir, storageKey)
      changes.length = 0
      accounts.push({ ...owner })
      // Create a new team with its own approved device instead of reusing the old team's keys.
      fresh = await desk.createTeam('New team')
      desk.members[0]!.displayName = 'Taylor'
      const read = await teams.act(fresh, () => teams.syncTeam(instanceId, fresh))
      expect(read.ok).toBe(true)
    } finally {
      gate.release()
      await old
    }

    expect(changes.some((snapshot) => snapshot.byTeamId[teamId])).toBe(false)
    expect(existsSync(teamDirPath(dir, storageKey, accountId, teamId))).toBe(false)
    expect(teams.snapshot().byTeamId[fresh]?.summary.myDeviceStatus).toBe('approved')
    const saved = await readTeamState(dir, storageKey, accountId, fresh)
    expect(saved.cachedMemberNames?.[accountId]).toBe('Taylor')
  })

  it('drops the old account before any async work on an account change', async () => {
    const { teams, accounts, changes, teamId } = await approvedDesktop()
    changes.length = 0
    accounts.length = 0
    teams.accountsChanged()
    expect(teams.snapshot().byTeamId[teamId]).toBeUndefined()
    expect(changes.at(-1)?.byTeamId).toEqual({})
  })

  it('does not write a newly created team after its server was removed and added again', async () => {
    const { teams, owner, accounts, dir, answerWith, createTeam } = await approvedDesktop()
    const gate = pendingReply()
    answerWith(async (path, init) => {
      if (path === '/api/v1/teams' && init?.method === 'POST') await gate.wait()
    })
    const creating = createTeam('Later').catch(() => null)
    await gate.started
    try {
      accounts.length = 0
      await teams.invalidateInstance(owner.storageKey)
      await removeInstanceStorage(dir, owner.storageKey)
      accounts.push({ ...owner })
    } finally {
      gate.release()
    }
    await creating
    expect(existsSync(instanceDataDir(dir, owner.storageKey))).toBe(false)
  })

  it('does not select a new team if its first sync finishes after removal', async () => {
    const { teams, owner, accounts, dir, answerWith, createTeam, changes } = await approvedDesktop()
    const gate = pendingReply()
    answerWith(async (path) => {
      if (path.endsWith('/members')) await gate.wait()
    })
    const creating = createTeam('Another').catch(() => null)
    await gate.started
    try {
      accounts.length = 0
      teams.accountsChanged()
      await teams.invalidateInstance(owner.storageKey)
      await removeInstanceStorage(dir, owner.storageKey)
      changes.length = 0
    } finally {
      gate.release()
    }
    await creating
    expect(changes.every((next) => next.activeTeamId === null)).toBe(true)
    expect(teams.snapshot().activeTeamId).toBeNull()
  })

  it('waits for a save already in progress before allowing directory cleanup', async () => {
    const { teams, owner, teamId, dir, accounts } = await approvedDesktop()
    const { instanceId, storageKey } = owner
    const gate = pendingReply()
    const order: string[] = []
    const original = jsonFile.writeFileAtomic
    const writes = vi.spyOn(jsonFile, 'writeFileAtomic').mockImplementation(async (...args) => {
      if (args[0].endsWith('secrets.enc.json')) await gate.wait()
      await original(...args)
      order.push('saved')
    })
    try {
      const sync = teams.act(teamId, () => teams.syncTeam(instanceId, teamId))
      await gate.started
      accounts.length = 0
      order.length = 0
      const invalidating = teams.invalidateInstance(storageKey).then(() => {
        order.push('cleared')
      })
      // Let any removal that ignores the pending write finish before opening the gate.
      await new Promise<void>((resolve) => setImmediate(resolve))
      gate.release()
      await invalidating
      await removeInstanceStorage(dir, storageKey)
      await sync
      expect(order).toEqual(['saved', 'cleared'])
      expect(existsSync(instanceDataDir(dir, storageKey))).toBe(false)
    } finally {
      gate.release()
      writes.mockRestore()
    }
  })
})
