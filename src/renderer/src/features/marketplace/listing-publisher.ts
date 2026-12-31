import { createContext } from 'react'
import type { MarketplaceTab } from '@renderer/stores/view'

/** Only a public listing, never a preview or a catalog card, offers this directory link. */
export const PublicListingPublisher = createContext<{ handle: string; tab: MarketplaceTab } | null>(
  null,
)
