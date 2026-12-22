import { create } from 'zustand'

interface KeyringStore {
  /** Linux's keyring refused a secret in this run, as main reports it. */
  locked: boolean
  /** The notice was closed; the next start shows it again while the keyring still refuses. */
  dismissed: boolean
}

export const useKeyringStore = create<KeyringStore>()(() => ({ locked: false, dismissed: false }))

export const useKeyringNotice = (): boolean => useKeyringStore((s) => s.locked && !s.dismissed)

export function dismissKeyringNotice(): void {
  useKeyringStore.setState({ dismissed: true })
}

export async function initKeyring(): Promise<void> {
  const { keyring } = window.kettu
  if (!keyring) return
  keyring.onChanged((locked) => useKeyringStore.setState({ locked }))
  if (await keyring.locked()) useKeyringStore.setState({ locked: true })
}
