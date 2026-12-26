import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IdentityCipher } from '../remote-identity'
import {
  emptyTeamSecrets,
  KeyringUnavailableError,
  readTeamRepoBindings,
  readTeamSecrets,
  readTeamState,
  teamDirPath,
  TeamFileUnreadableError,
  wipeTeamSecretsAndCache,
  writeTeamRepoBindings,
  writeTeamSecrets,
  writeTeamState,
} from './storage'

function fakeEncryptedCipher(available = true, plainText = false): IdentityCipher {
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
      if (!text.startsWith('enc:')) throw new Error('bad ciphertext')
      return {
        result: Buffer.from(text.slice(4), 'base64').toString('utf8'),
        shouldReEncrypt: false,
      }
    },
  }
}

describe('main team vault storage isolation and keyring guard', () => {
  let tmpDir: string
  const storageKeyA = 'a'.repeat(32)
  const storageKeyB = 'b'.repeat(32)
  const accountId = '11111111-1111-4111-8111-111111111111'
  const team1 = '22222222-2222-4222-8222-222222222222'
  const team2 = '33333333-3333-4333-8333-333333333333'

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'yuyu-team-storage-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses storing or reading team keys when system keyring is unavailable (Linux basic_text)', async () => {
    const basicTextCipher = fakeEncryptedCipher(true, true)
    await expect(
      writeTeamSecrets(tmpDir, storageKeyA, accountId, team1, basicTextCipher, {
        version: 1,
        device: null,
        pendingEnrollment: null,
        approverChallenges: {},
        inviteSecrets: {},
        pendingTransferAccept: null,
        teamKeys: { '1': 'secret-tk' },
        projectKeys: {},
      }),
    ).rejects.toBeInstanceOf(KeyringUnavailableError)
  })

  it('isolates secrets, chains, and local repo bindings per (instance, account, team) and wipes cleanly on revocation', async () => {
    const cipher = fakeEncryptedCipher()
    await writeTeamSecrets(tmpDir, storageKeyA, accountId, team1, cipher, {
      version: 1,
      device: {
        deviceId: '44444444-4444-4444-8444-444444444444',
        kind: 1,
        seedB64: 'seed-team-1',
        secretB64: 'sec-team-1',
        signB64: 'sign-1',
        kemB64: 'kem-1',
      },
      pendingEnrollment: null,
      approverChallenges: {},
      inviteSecrets: {},
      pendingTransferAccept: null,
      teamKeys: { '1': 'tk-team-1' },
      projectKeys: {},
    })
    await writeTeamSecrets(tmpDir, storageKeyA, accountId, team2, cipher, {
      version: 1,
      device: null,
      pendingEnrollment: null,
      approverChallenges: {},
      inviteSecrets: {},
      pendingTransferAccept: null,
      teamKeys: { '1': 'tk-team-2' },
      projectKeys: {},
    })
    await writeTeamSecrets(tmpDir, storageKeyB, accountId, team1, cipher, {
      version: 1,
      device: null,
      pendingEnrollment: null,
      approverChallenges: {},
      inviteSecrets: {},
      pendingTransferAccept: null,
      teamKeys: { '1': 'tk-other-instance' },
      projectKeys: {},
    })

    if (process.platform !== 'win32') {
      const dirMode = statSync(teamDirPath(tmpDir, storageKeyA, accountId, team1)).mode & 0o777
      expect(dirMode).toBe(0o700)
    }

    await writeTeamRepoBindings(tmpDir, storageKeyA, accountId, team1, {
      '55555555-5555-4555-8555-555555555555': {
        projectId: '55555555-5555-4555-8555-555555555555',
        repoId: '66666666-6666-4666-8666-666666666666',
        localPath: '/Users/dev/code/mobile-app',
        remoteName: 'origin',
        detectedRemoteUrl: 'https://git.shanque.example/mobile/app',
        detectedBranch: 'main',
        baselineCommit: null,
        status: 'bound',
        checkedAt: 1000,
      },
    })

    // Wipe team1 on instance A (as happens on self-revocation/removal).
    await wipeTeamSecretsAndCache(tmpDir, storageKeyA, accountId, team1, {
      byName: 'Lin Xiao',
      at: 2000,
      keysCleared: true,
    })

    // Team 1 secrets on instance A are gone, state records removal notice, other team & instance untouched.
    expect(await readTeamSecrets(tmpDir, storageKeyA, accountId, team1, cipher)).toBeNull()
    const wipedState = await readTeamState(tmpDir, storageKeyA, accountId, team1)
    expect(wipedState.removedInfo?.keysCleared).toBe(true)
    expect(
      (await readTeamSecrets(tmpDir, storageKeyA, accountId, team2, cipher))?.teamKeys['1'],
    ).toBe('tk-team-2')
    expect(
      (await readTeamSecrets(tmpDir, storageKeyB, accountId, team1, cipher))?.teamKeys['1'],
    ).toBe('tk-other-instance')
    expect(
      Object.keys(await readTeamRepoBindings(tmpDir, storageKeyA, accountId, team1)),
    ).toHaveLength(1)

    // Also test writeTeamState round-trip.
    await writeTeamState(tmpDir, storageKeyA, accountId, team2, {
      ...wipedState,
      removedInfo: null,
      lockState: { level: 'locked', reasonCode: 'chain_conflict' },
    })
    expect((await readTeamState(tmpDir, storageKeyA, accountId, team2)).lockState.level).toBe(
      'locked',
    )
  })

  const cipher = fakeEncryptedCipher()
  const secretsAt = (ofCipher = cipher) =>
    readTeamSecrets(tmpDir, storageKeyA, accountId, team1, ofCipher)
  const save = (teamKeys: Record<string, string>, unread = false) =>
    writeTeamSecrets(
      tmpDir,
      storageKeyA,
      accountId,
      team1,
      cipher,
      { ...emptyTeamSecrets(), teamKeys },
      unread,
    )
  const folder = () => teamDirPath(tmpDir, storageKeyA, accountId, team1)
  const contents = () =>
    readdirSync(folder())
      .filter((name) => name.startsWith('secrets.enc'))
      .map((name) => readFileSync(join(folder(), name), 'utf8'))

  it.each(['secrets.enc.json', 'secrets.enc.copy'])(
    'keeps the pause across an interruption at %s and finishes clearing keys',
    async (name) => {
      await save({ '1': 'old' })
      const file = join(folder(), 'secrets.enc.json')
      const saved = readFileSync(file)
      const block = join(folder(), name)
      rmSync(block, { force: true })
      mkdirSync(block)
      const lockState = { level: 'alarm', reasonCode: 'approver_mismatch' } as const
      const path = [tmpDir, storageKeyA, accountId, team1] as const
      const stopped = { ...(await readTeamState(...path)), lockState }
      await expect(wipeTeamSecretsAndCache(...path, null, stopped)).rejects.toThrow()
      const record = () => JSON.parse(readFileSync(join(folder(), 'state.json'), 'utf8'))
      expect(record()).toMatchObject({ safetyCodeOnly: true, lockState })
      rmSync(block, { recursive: true })
      // Restart with the keys that were still on disk at this point.
      writeFileSync(block, saved)
      const resumed = await readTeamState(...path)
      expect(resumed).toMatchObject({ safetyCodeOnly: true, lockState })
      expect(contents()).toEqual([])
      expect(await readTeamState(...path)).toEqual(resumed)
    },
  )

  it('moves damaged keys aside, and a wipe takes that copy too', async () => {
    await save({ '1': 'old' })
    const damaged = contents()[0]!.slice(0, 40)
    writeFileSync(join(folder(), 'secrets.enc.json'), damaged)
    expect(await secretsAt()).toBeNull()
    await save({ '2': 'new' })
    expect(contents()).toContain(damaged)
    expect((await secretsAt())?.teamKeys).toEqual({ '2': 'new' })
    await wipeTeamSecretsAndCache(tmpDir, storageKeyA, accountId, team1, null)
    expect(contents()).toEqual([])
  })

  it('writes over keys that the keyring refused only once they are aside', async () => {
    await save({ '1': 'old' })
    const [before] = contents()
    const refusing: IdentityCipher = {
      ...cipher,
      decrypt: async () => {
        throw new Error('This item cannot be decrypted')
      },
    }
    await expect(secretsAt(refusing)).rejects.toBeInstanceOf(KeyringUnavailableError)
    expect(contents()).toEqual([before])
    await save({ '2': 'new' }, true)
    expect(contents()).toContain(before)
    expect((await secretsAt())?.teamKeys).toEqual({ '2': 'new' })
  })

  it('takes a file it could not read for neither an empty nor a damaged one', async () => {
    await save({ '1': 'old' })
    rmSync(join(folder(), 'secrets.enc.json'))
    mkdirSync(join(folder(), 'secrets.enc.json'))
    await expect(secretsAt()).rejects.toBeInstanceOf(TeamFileUnreadableError)
    expect(readdirSync(folder()).filter((name) => name.startsWith('secrets.enc'))).toEqual([
      'secrets.enc.json',
    ])
    const newer = JSON.stringify({ version: 2 })
    writeFileSync(join(folder(), 'state.json'), newer)
    await expect(readTeamState(tmpDir, storageKeyA, accountId, team1)).rejects.toBeInstanceOf(
      TeamFileUnreadableError,
    )
    expect(readFileSync(join(folder(), 'state.json'), 'utf8')).toBe(newer)
  })

  it('throws on unreadable repo bindings without touching the file, and quarantines damaged JSON', async () => {
    const bindings = {
      '55555555-5555-4555-8555-555555555555': {
        projectId: '55555555-5555-4555-8555-555555555555',
        repoId: '66666666-6666-4666-8666-666666666666',
        localPath: '/Users/dev/code/app',
        remoteName: 'origin',
        detectedRemoteUrl: 'https://git.shanque.example/mobile/app',
        detectedBranch: 'main',
        baselineCommit: null,
        status: 'bound' as const,
        checkedAt: 1000,
      },
    }
    await writeTeamRepoBindings(tmpDir, storageKeyA, accountId, team1, bindings)
    const file = join(folder(), 'repo-bindings.json')
    rmSync(file)
    mkdirSync(file)
    await expect(
      readTeamRepoBindings(tmpDir, storageKeyA, accountId, team1),
    ).rejects.toBeInstanceOf(TeamFileUnreadableError)
    expect(readdirSync(folder()).filter((name) => name.startsWith('repo-bindings'))).toEqual([
      'repo-bindings.json',
    ])

    rmSync(file, { recursive: true, force: true })
    writeFileSync(file, '{broken')
    expect(await readTeamRepoBindings(tmpDir, storageKeyA, accountId, team1)).toEqual({})
    expect(readdirSync(folder()).some((name) => name.startsWith('repo-bindings.corrupt-'))).toBe(
      true,
    )
  })

  it('keeps the safety code requirement for an older damaged state', async () => {
    await save({ '1': 'old' })
    const file = join(folder(), 'state.json')
    const lockState = { level: 'locked', reasonCode: 'state_damaged' }
    writeFileSync(file, JSON.stringify({ version: 1, lockState }))
    const state = await readTeamState(tmpDir, storageKeyA, accountId, team1)
    expect(state).toMatchObject({ lockState, safetyCodeOnly: true })
    expect(JSON.parse(readFileSync(file, 'utf8')).safetyCodeOnly).toBe(true)
    expect(contents()).toHaveLength(1)
  })

  it.each([true, 0, null, 'false'])(
    'finishes clearing keys with only the marker %j',
    async (clearingKeys) => {
      await save({ '1': 'old' })
      const file = join(folder(), 'state.json')
      writeFileSync(file, JSON.stringify({ version: 1, clearingKeys }))
      const state = await readTeamState(tmpDir, storageKeyA, accountId, team1)
      expect(contents()).toEqual([])
      expect(state.safetyCodeOnly).toBe(true)
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      expect(saved.safetyCodeOnly).toBe(true)
      expect(saved).not.toHaveProperty('clearingKeys')
    },
  )

  it('keeps the keys when the cleanup marker is explicitly false', async () => {
    await save({ '1': 'old' })
    const file = join(folder(), 'state.json')
    writeFileSync(file, JSON.stringify({ version: 1, clearingKeys: false }))
    const state = await readTeamState(tmpDir, storageKeyA, accountId, team1)
    expect(state.safetyCodeOnly).toBeFalsy()
    expect(contents()).toHaveLength(1)
  })

  it('retries clearing keys after a second interruption', async () => {
    await save({ '1': 'old' })
    const file = join(folder(), 'state.json')
    const blocked = join(folder(), 'secrets.enc.copy')
    mkdirSync(blocked)
    writeFileSync(file, JSON.stringify({ version: 1, clearingKeys: true, safetyCodeOnly: false }))
    const read = () => readTeamState(tmpDir, storageKeyA, accountId, team1)
    await expect(read()).rejects.toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8')).clearingKeys).toBe(true)
    rmSync(blocked, { recursive: true })
    writeFileSync(blocked, 'old')
    expect((await read()).safetyCodeOnly).toBe(true)
    expect(contents()).toEqual([])
    expect((await read()).safetyCodeOnly).toBe(true)
  })

  it('pauses a team whose record is damaged until it is read again', async () => {
    await save({ '1': 'key' })
    writeFileSync(join(folder(), 'state.json'), '{"version":1,"teamChain":[{')
    const paused = { level: 'locked', reasonCode: 'state_damaged' }
    for (let read = 0; read < 2; read++) {
      const state = await readTeamState(tmpDir, storageKeyA, accountId, team1)
      expect(state.lockState).toEqual(paused)
      expect(state.safetyCodeOnly).toBe(true)
    }
  })
})
