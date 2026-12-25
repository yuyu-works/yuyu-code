import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeTemporary } from '../atomic-write'
import { newSessionSeed } from './session-proof'
import { SessionStore, type StoredSession } from './session-store'
import { instanceSessionFilePath } from './storage'
import { fakeKeychain, FakeCompanyServer, quietLog } from './testing'

const { saved } = new FakeCompanyServer()

describe('SessionStore', () => {
  let userDataPath: string
  let keychain: ReturnType<typeof fakeKeychain>
  let store: SessionStore
  let session: StoredSession
  let file: string

  beforeEach(() => {
    userDataPath = mkdtempSync(path.join(tmpdir(), 'yuyu-session-store-'))
    keychain = fakeKeychain()
    store = new SessionStore({ userDataPath, cipher: keychain.cipher, log: quietLog })
    session = {
      accountId: 'account-1',
      seed: newSessionSeed(),
      refreshToken: 'ycr_first',
      endsAt: 1_900_000_000_000,
    }
    file = instanceSessionFilePath(userDataPath, saved.storageKey)
  })

  afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

  it('gives back what it saved, and writes none of it in the clear', async () => {
    expect(await store.save(saved, session)).toBe(true)
    expect(await store.read(saved)).toEqual({ ...session, seed: Buffer.from(session.seed) })

    const text = readFileSync(file, 'utf8')
    const key = Buffer.from(session.seed)
    for (const secret of ['ycr_first', key.toString('base64'), key.toString('hex')]) {
      expect(text).not.toContain(secret)
    }
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('keeps nothing where the system cannot encrypt', async () => {
    keychain.missing = true
    expect(await store.canSave()).toBe(false)
    expect(await store.save(saved, session)).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it.each([
    ['installation', { ...saved, id: '0190f3a4-5b6c-7d8e-9fa0-000000000000' }],
    ['address', { ...saved, origin: 'https://other.corp.example' }],
  ])('never gives a sign-in to another %s, and deletes it', async (_, other) => {
    await store.save(saved, session)
    expect(await store.read(other)).toBeNull()
    expect(existsSync(file)).toBe(false)
  })

  it('leaves a record it cannot open for the next start', async () => {
    await store.save(saved, session)
    keychain.locked = true
    expect(await store.read(saved)).toBeNull()
    keychain.locked = false
    expect(await store.read(saved)).toMatchObject({ refreshToken: 'ycr_first' })
  })

  it('drops the old record when the new one cannot be saved', async () => {
    await store.save(saved, session)
    keychain.missing = true
    expect(await store.save(saved, { ...session, refreshToken: 'ycr_second' })).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('leaves nothing behind when the user signs out during a save', async () => {
    const saving = store.save(saved, session)
    await store.remove(saved.storageKey)
    expect(await saving).toBe(true)
    expect(existsSync(file)).toBe(false)

    // A write the app was killed in leaves the same secrets in its temporary file.
    const left = [`${file}.tmp`, await writeTemporary(file, 'cut short')]
    writeFileSync(`${file}.tmp`, 'cut short')
    const other = await writeTemporary(`${file}.other`, 'not a sign-in')
    await store.remove(saved.storageKey)
    for (const each of left) expect(existsSync(each)).toBe(false)
    expect(existsSync(other)).toBe(true)
  })
})
