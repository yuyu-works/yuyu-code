import type { KeyObject } from 'node:crypto'

// Pin the release key here when the signed index and per-version review ship together.
// Only a build without a key supports the legacy Marketplace.
export const MARKET_PUBLIC_KEY: KeyObject | undefined = undefined
