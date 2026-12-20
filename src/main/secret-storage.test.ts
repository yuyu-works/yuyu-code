import { describe, expect, it } from 'vitest'
import { sealToken } from './account/store'
import { desktopCipher, openSecretJson } from './secret-storage'

describe('desktop credential storage', () => {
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
})
