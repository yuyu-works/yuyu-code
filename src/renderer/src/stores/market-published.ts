// Marketplace › Published of each host: whether the host's Kettu account shows the tab, and what
// it published, its drafts and where each came from, read again whenever the host says so.

import { useEffect } from 'react'
import { canPublish } from '@shared/yuyu/features'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { MarketAccount, MarketPublished } from '@shared/market-publish'
import { errorCode, errorMessage, type HostRequest } from '@renderer/lib/host'

export interface PublishedStore {
  /** The host's account while it is signed in with Kettu's services on; undefined until read. */
  account: MarketAccount | null | undefined
  /** What the host last answered; null until it has. */
  published: MarketPublished | null
  /** Why the host could not be asked. */
  error: string | null
  loading: boolean
  /** Asks whether the tab shows. */
  loadAccount(): Promise<void>
  /** Reads the account, its listings and the drafts. */
  load(): Promise<void>
}

export type PublishedStoreHook = UseBoundStore<StoreApi<PublishedStore>>

function createPublishedStore(request: HostRequest): PublishedStoreHook {
  // A changed account invalidates listings still on their way from the previous one.
  let read = 0
  return create<PublishedStore>()((set) => ({
    account: undefined,
    published: null,
    error: null,
    loading: false,
    async loadAccount() {
      const id = ++read
      set({ loading: true })
      try {
        const { account } = await request('market.account', undefined)
        if (id === read) set({ account, published: null, loading: false })
      } catch (error) {
        // A host from before Published, or one away, shows no tab.
        if (id !== read) return
        const unsupported = errorCode(error) === 'unknown_method'
        set({ account: unsupported ? null : undefined, published: null, loading: false })
        if (!unsupported)
          console.warn(`Could not read the Marketplace account: ${errorMessage(error)}`)
      }
    },
    async load() {
      const id = ++read
      set({ loading: true, error: null })
      try {
        const published = await request('market.published', undefined)
        if (id === read)
          set({
            published: canPublish(published.account) ? published : null,
            account: published.account,
            loading: false,
          })
      } catch (error) {
        if (id === read)
          set({ error: errorMessage(error), loading: false, account: undefined, published: null })
      }
    },
  }))
}

const stores = new Map<string | null, PublishedStoreHook>()

/** The Published store of a host, null being this computer, made on first use. */
export function publishedStore(hostId: string | null, request: HostRequest): PublishedStoreHook {
  let store = stores.get(hostId)
  if (!store) {
    store = createPublishedStore(request)
    stores.set(hostId, store)
  }
  return store
}

export function useMarketPublishing(store: PublishedStoreHook): boolean {
  const publishing = store((s) => canPublish(s.account))
  useEffect(() => {
    const state = store.getState()
    if (state.account === undefined && !state.loading) void state.loadAccount()
  }, [store])
  return publishing
}

/** Drop the old account immediately, before asking for its replacement. */
export function marketPublishedChanged(hostId: string | null, accountChanged = false): void {
  const store = stores.get(hostId)
  if (!store) return
  if (accountChanged) store.setState({ account: null, published: null, loading: false })
  const state = store.getState()
  if (state.published !== null || state.loading) void state.load()
  else void state.loadAccount()
}
