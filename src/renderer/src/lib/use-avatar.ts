import { useCallback, useSyncExternalStore } from 'react'
import type { AccountProfile } from '@shared/account'

// A source is not a picture yet. Only expose an image once the browser can paint it.
export type Picture = HTMLImageElement | null | undefined
type Load = () => Promise<string | null>
interface Entry {
  key: string
  load: Load
  version?: string
  listeners: Set<() => void>
  picture: Picture
  refreshAt: number
  busy: boolean
  retry?: number
}

const RETRY_MS = 30_000
const REFRESH_MS = 10 * 60_000
const TIMEOUT_MS = 15_000

async function readImage(load: Load): Promise<HTMLImageElement | null> {
  const image = new Image()
  let timer: number | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), TIMEOUT_MS)
  })
  try {
    const src = await Promise.race([load(), timeout])
    if (!src) return null
    image.src = src
    return await Promise.race([image.decode().then(() => image), timeout])
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
  }
}

export class AvatarCache {
  private readonly entries = new Map<string, Entry>()
  private readonly queue = new Set<Entry>()
  private active = 0

  constructor(private readonly limit: number) {}

  read(key: string): Picture {
    return this.entries.get(key)?.picture
  }

  subscribe(key: string, load: Load, listener: () => void, version?: string): () => void {
    const current = this.entries.get(key)
    let entry = current
    if (!entry || entry.version !== version) {
      // A desktop refresh can replace the bytes while their source stays the same.
      // Keep the displayed picture until its replacement has also decoded.
      if (current) this.remove(current)
      entry = {
        key,
        load,
        version,
        listeners: current?.listeners ?? new Set(),
        picture: current?.picture,
        refreshAt: 0,
        busy: false,
      }
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    entry.listeners.add(listener)
    this.trim()
    if (entry.refreshAt <= Date.now()) this.request(entry)
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size) return
      this.queue.delete(entry)
      this.trim()
    }
  }

  forget(prefix: string): void {
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix)) {
        this.remove(entry)
        for (const notify of entry.listeners) notify()
      }
    }
  }

  private remove(entry: Entry): void {
    this.entries.delete(entry.key)
    this.queue.delete(entry)
    window.clearTimeout(entry.retry)
  }

  private trim(): void {
    // Mounted rows own their snapshots. Evict only unused pictures and failure records.
    for (const entry of this.entries.values()) {
      if (this.entries.size <= this.limit) break
      if (!entry.listeners.size && !entry.busy) this.remove(entry)
    }
  }

  private request(entry: Entry): void {
    if (entry.busy || !entry.listeners.size) return
    this.queue.add(entry)
    this.pump()
  }

  private pump(): void {
    for (const entry of this.queue) {
      if (this.active >= 6) return
      this.queue.delete(entry)
      this.active++
      entry.busy = true
      const retrying = entry.retry !== undefined
      window.clearTimeout(entry.retry)
      void readImage(entry.load).then((image) => {
        this.active--
        entry.busy = false
        if (this.entries.get(entry.key) === entry) {
          entry.picture = image ?? entry.picture ?? null
          entry.refreshAt = Date.now() + (image ? REFRESH_MS : RETRY_MS)
          entry.retry = undefined
          if (!image && !retrying) {
            entry.retry = window.setTimeout(() => this.request(entry), RETRY_MS)
          }
          for (const notify of entry.listeners) notify()
          this.trim()
        }
        this.pump()
      })
    }
  }

  reconnect(): void {
    for (const entry of this.entries.values()) {
      if (entry.picture === null || entry.refreshAt <= Date.now()) this.request(entry)
    }
  }
}

const accounts = new AvatarCache(8)
export const authors = new AvatarCache(400)

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    accounts.reconnect()
    authors.reconnect()
  })
}

export function useAvatar(
  cache: AvatarCache,
  key: string | null,
  load: Load,
  version?: string,
): Picture {
  const subscribe = useCallback(
    (listener: () => void) => (key ? cache.subscribe(key, load, listener, version) : () => {}),
    [cache, key, load, version],
  )
  return useSyncExternalStore(
    subscribe,
    () => (key ? cache.read(key) : null),
    () => null,
  )
}

export function useAccountPicture(account: AccountProfile | null): Picture {
  const src = account?.avatar
  const load = useCallback(async () => src ?? null, [src])
  const key = account && src ? JSON.stringify([account.id, account.avatarSource ?? src]) : null
  const picture = useAvatar(accounts, key, load, src ?? undefined)
  return account?.avatarPending ? undefined : picture
}

/** Only the trusted bridge can supply a Git image. Never request a commit URL from the page. */
export async function loadAuthorImage(url: string): Promise<string | null> {
  const data = await window.kettu.avatars.load(url)
  return data?.startsWith('data:image/') ? data : null
}
