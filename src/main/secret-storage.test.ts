import { describe, expect, it, vi } from 'vitest'
import { prepareRotation, sealToken } from './account/store'
import { canProtectSecrets, desktopCipher, openSecretJson } from './secret-storage'

describe('desktop credential storage', () => {
  it('rejects new v10 writes only on Linux and still reads existing v10 data', async () => {
    const bytes = Buffer.from('v10-fixture')
    const storage = {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret' as const,
      encryptStringAsync: async () => bytes,
      decryptStringAsync: async () => ({ result: 'legacy', shouldReEncrypt: true }),
    }
    const linux = desktopCipher(storage, 'linux')
    await expect(linux.encrypt('new')).rejects.toThrow('keyring')
    await expect(linux.decrypt(bytes)).resolves.toMatchObject({ result: 'legacy' })
    for (const platform of ['darwin', 'win32'] as const) {
      await expect(desktopCipher(storage, platform).encrypt('new')).resolves.toEqual(bytes)
    }
  })

  it('keeps the file when the backend changes during a read', async () => {
    let downgraded = false
    const cipher = desktopCipher(
      {
        isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => (downgraded ? 'basic_text' : 'gnome_libsecret'),
        encryptStringAsync: async () => {
          throw new Error('unexpected write')
        },
        decryptStringAsync: async () => {
          downgraded = true
          return { result: 'unreadable', shouldReEncrypt: true }
        },
      },
      'linux',
    )
    const stored = Buffer.from('fake-envelope').toString('base64')
    expect(await openSecretJson(cipher, stored, 1024)).toEqual({ kind: 'unavailable' })
  })

  it.each(['unavailable', 'basic_text', 'downgrade'] as const)(
    'refuses to persist a new sign-in on %s',
    async (state) => {
      let encrypted = false
      const cipher = desktopCipher(
        {
          isAsyncEncryptionAvailable: async () => state !== 'unavailable',
          getSelectedStorageBackend: () =>
            state === 'basic_text' || (state === 'downgrade' && encrypted)
              ? 'basic_text'
              : 'gnome_libsecret',
          encryptStringAsync: async () => {
            encrypted = true
            return Buffer.from('fake-envelope')
          },
          decryptStringAsync: async () => {
            throw new Error('unexpected read')
          },
        },
        'linux',
      )
      await expect(sealToken('fake-token', cipher)).rejects.toThrow('keyring')
      expect(encrypted).toBe(state === 'downgrade')
    },
  )

  describe('saying that the keyring is locked (#321)', () => {
    // A locked keyring still reports its backend and that it can encrypt.
    const setup = (state: { reads: boolean; writes: 'v10' | 'v11'; backend?: 'basic_text' }) => ({
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => state.backend ?? ('gnome_libsecret' as const),
      encryptStringAsync: async () => Buffer.from(`${state.writes}-fixture`),
      decryptStringAsync: async () => {
        if (!state.reads) throw new Error('refused')
        return { result: '{}', shouldReEncrypt: false }
      },
    })
    const LOCKED = { reads: false, writes: 'v10' } as const
    const saved = Buffer.from('v11-fixture').toString('base64')

    it.each([
      ['is locked', LOCKED],
      ['is not in use', { ...LOCKED, backend: 'basic_text' }],
    ] as const)('says so when saved data stays shut as the keyring %s', async (_, state) => {
      const locked = vi.fn()
      const cipher = desktopCipher(setup(state), 'linux', locked)
      expect(await openSecretJson(cipher, saved, 1024)).toEqual({ kind: 'unavailable' })
      expect(locked).toHaveBeenCalled()
    })

    it('says so when a sign-in kept in plain text cannot be renewed', async () => {
      const locked = vi.fn()
      const cipher = desktopCipher(setup(LOCKED), 'linux', locked)
      await expect(prepareRotation(cipher, 'fake-account')).rejects.toThrow('keyring')
      expect(locked).toHaveBeenCalled()
    })

    it.each([
      ['the keyring works', 'linux', { reads: true, writes: 'v11' }],
      ['only the data is damaged', 'linux', { reads: false, writes: 'v11' }],
      ['the computer runs macOS', 'darwin', LOCKED],
      ['the computer runs Windows', 'win32', LOCKED],
    ] as const)('says nothing when %s', async (_, platform, state) => {
      const locked = vi.fn()
      await openSecretJson(desktopCipher(setup(state), platform, locked), saved, 1024)
      expect(locked).not.toHaveBeenCalled()
    })

    it('says nothing on a system without a keyring until something needs one', async () => {
      const locked = vi.fn()
      const cipher = desktopCipher(setup({ ...LOCKED, backend: 'basic_text' }), 'linux', locked)
      expect(await canProtectSecrets(cipher)).toBe(false)
      expect(locked).not.toHaveBeenCalled()
      await expect(sealToken('fake-token', cipher)).rejects.toThrow('keyring')
      expect(locked).toHaveBeenCalled()
    })
  })
})
