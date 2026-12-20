import type { IdentityCipher } from './remote-identity'

/** The daemon explicitly uses file permissions alone. The desktop must never fall back to that. */
export function desktopCipher(
  storage: Pick<
    Electron.SafeStorage,
    | 'isAsyncEncryptionAvailable'
    | 'getSelectedStorageBackend'
    | 'encryptStringAsync'
    | 'decryptStringAsync'
  >,
  platform = process.platform,
): IdentityCipher {
  const plainText = () =>
    platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text'
  const requireKeyring = async (): Promise<boolean> => {
    if (!(await storage.isAsyncEncryptionAvailable()) || plainText()) {
      throw new Error('System keyring unavailable')
    }
    return true
  }
  return {
    // Returning false here would opt file-backed consumers into the daemon's plaintext mode.
    available: requireKeyring,
    plainText,
    async encrypt(value) {
      await requireKeyring()
      const encrypted = await storage.encryptStringAsync(value)
      // Linux can return a readable v10 fallback even while reporting gnome_libsecret.
      // Reject new writes here so a refresh stops before it spends the saved token.
      if (plainText() || (platform === 'linux' && encrypted.toString('utf8', 0, 3) === 'v10')) {
        throw new Error('System keyring unavailable')
      }
      return encrypted
    },
    async decrypt(value) {
      await requireKeyring()
      const decrypted = await storage.decryptStringAsync(value)
      if (plainText()) throw new Error('System keyring unavailable')
      return decrypted
    },
  }
}

export async function canProtectSecrets(cipher: IdentityCipher): Promise<boolean> {
  try {
    return (await cipher.available()) && !cipher.plainText()
  } catch {
    return false
  }
}

// The keyring can report support and still refuse to open a particular item.
// Only the envelope and a successful decryption let us diagnose invalid content.
export async function openSecretJson(
  cipher: IdentityCipher | null,
  stored: unknown,
  maxChars: number,
): Promise<
  | { kind: 'unavailable' }
  | { kind: 'invalid' }
  | { kind: 'ok'; value: unknown; shouldReEncrypt: boolean }
> {
  if (typeof stored !== 'string' || !stored || stored.length > maxChars) return { kind: 'invalid' }
  const bytes = Buffer.from(stored, 'base64')
  if (bytes.toString('base64') !== stored) return { kind: 'invalid' }
  if (!cipher || !(await canProtectSecrets(cipher))) return { kind: 'unavailable' }
  let opened
  try {
    opened = await cipher.decrypt(bytes)
  } catch {
    return { kind: 'unavailable' }
  }
  try {
    return {
      kind: 'ok',
      value: JSON.parse(opened.result) as unknown,
      shouldReEncrypt: opened.shouldReEncrypt,
    }
  } catch {
    // Parser messages can quote the secrets.
    return { kind: 'invalid' }
  }
}
