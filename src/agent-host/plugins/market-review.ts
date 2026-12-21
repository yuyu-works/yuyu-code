import { createHash, verify, type KeyObject } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import compare from 'semver/functions/compare'
import valid from 'semver/functions/valid'
import {
  HANDLE,
  VERSION,
  type MarketListing,
  type MarketPluginReview,
} from '@shared/market-publish'
import type { DownloadedFile } from '../marketplace/community'
import { writeFileAtomic } from '../storage'
import type { PluginManifest } from './manifest'
import { isRecord, refusal } from './platform-fields'
import type { PluginRecord } from './store'

export const REVIEW_DOMAIN = 'yuyu.market.plugin.v1'
// A release must pin the marketplace public key here before accepting downloads.
export const MARKET_PUBLIC_KEY: KeyObject | undefined = undefined

const SHA256 = /^[a-f0-9]{64}$/
const indexNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export const isRelease = (value: unknown): value is string =>
  typeof value === 'string' && VERSION.test(value) && valid(value) === value

function hash(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function packageSha256(files: readonly DownloadedFile[]): string {
  const rows = files.map(({ path, data }) => [path, data.length, hash(data)] as const)
  rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return hash(JSON.stringify(rows))
}

// Use code-unit order even for integer-like object keys. Never use a locale-dependent comparison.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (!isRecord(value)) return JSON.stringify(value)
  const fields = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
  return (
    '{' + fields.map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  )
}

export function manifestSha256(manifest: PluginManifest): string {
  return hash(canonical({ ...manifest, warnings: undefined }))
}

export interface MarketDownload {
  listing: MarketListing
  files: DownloadedFile[]
  pluginReview?: MarketPluginReview
}

export interface ReviewedRelease {
  listing: MarketListing
  review: MarketPluginReview
}

function invalid() {
  return refusal('Marketplace review or signature is missing or invalid.')
}

/** Authenticate the candidate set and the bytes before even considering a compatibility fallback. */
export function verifyDownload(
  key: KeyObject | undefined,
  id: string,
  { listing, files, pluginReview: review }: MarketDownload,
  latest?: ReviewedRelease,
): ReviewedRelease {
  if (
    !review ||
    !indexNumber(review.indexVersion) ||
    !SHA256.test(review.packageSha256) ||
    !SHA256.test(review.manifestSha256) ||
    typeof review.signature !== 'string' ||
    review.signature.length !== 88 ||
    listing.kind !== 'agent-plugin' ||
    listing.id !== id ||
    !HANDLE.test(id) ||
    !HANDLE.test(listing.handle) ||
    !HANDLE.test(listing.slug) ||
    !isRelease(listing.version) ||
    !listing.versions.every(isRelease) ||
    !listing.versions.includes(listing.version) ||
    !listing.versions.includes(review.current) ||
    review.current !== (latest?.listing.version ?? listing.version) ||
    (latest &&
      (latest.review.indexVersion !== review.indexVersion ||
        latest.listing.handle !== listing.handle ||
        latest.listing.slug !== listing.slug ||
        latest.listing.official !== listing.official ||
        !latest.listing.versions.includes(listing.version)))
  )
    throw invalid()
  const entry = structuredClone({ listing, review })
  verifyEvidence(key, entry, files)
  return entry
}

export function verifyEvidence(
  key: KeyObject | undefined,
  { listing, review }: ReviewedRelease,
  files: readonly DownloadedFile[],
) {
  if (!key || key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw invalid()

  const data = JSON.stringify([
    REVIEW_DOMAIN,
    review.indexVersion,
    listing.id,
    listing.handle,
    listing.slug,
    listing.official,
    review.current,
    [...listing.versions].sort(),
    listing.version,
    review.packageSha256,
    review.manifestSha256,
    review.status,
  ])
  const signature = Buffer.from(review.signature, 'base64')
  if (
    signature.length !== 64 ||
    signature.toString('base64') !== review.signature ||
    !verify(null, Buffer.from(data), key, signature) ||
    packageSha256(files) !== review.packageSha256
  )
    throw invalid()
}

export function verifyManifest({ listing, review }: ReviewedRelease, manifest: PluginManifest) {
  if (manifest.version !== listing.version || manifestSha256(manifest) !== review.manifestSha256)
    throw invalid()
}

interface Floor {
  indexVersion: number
  origin: string
  current: string
  installed?: { version: string; digest: string }
}

interface Index {
  indexVersion: number
  listings: Record<string, Floor>
}

function validFloor(value: unknown): value is Floor {
  if (
    !isRecord(value) ||
    !indexNumber(value.indexVersion) ||
    typeof value.origin !== 'string' ||
    !isRelease(value.current)
  )
    return false
  const pinned = value.installed
  return (
    pinned === undefined ||
    (isRecord(pinned) &&
      isRelease(pinned.version) &&
      typeof pinned.digest === 'string' &&
      SHA256.test(pinned.digest) &&
      compare(pinned.version, value.current) <= 0)
  )
}

async function loadIndex(file: string): Promise<Index> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (isRecord(value) && indexNumber(value.indexVersion) && isRecord(value.listings)) {
      const listings: Index['listings'] = {}
      for (const [id, floor] of Object.entries(value.listings)) {
        if (!HANDLE.test(id) || !validFloor(floor) || floor.indexVersion > value.indexVersion)
          throw invalid()
        listings[id] = floor
      }
      return { indexVersion: value.indexVersion, listings }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { indexVersion: 0, listings: {} }
  }
  throw refusal('Marketplace rollback history is unreadable.')
}

/** Serialized by the plugin service. Keep the floor outside plugin data so removal cannot reset it. */
export async function rememberRelease(
  root: string,
  { listing, review }: ReviewedRelease,
  before: PluginRecord | undefined,
  installing: boolean,
): Promise<void> {
  const file = path.join(root, 'state', 'plugin-index.json')
  const index = await loadIndex(file)
  const { id, version } = listing
  const origin = '@' + listing.handle + '/' + listing.slug
  const previous = Object.hasOwn(index.listings, id) ? index.listings[id] : undefined
  const pinned = previous?.installed
  if (
    review.indexVersion < index.indexVersion ||
    (before &&
      (before.origin !== origin ||
        !isRelease(before.revision) ||
        compare(version, before.revision) < 0)) ||
    (previous &&
      (previous.origin !== origin ||
        compare(review.current, previous.current) < 0 ||
        (review.indexVersion === previous.indexVersion && review.current !== previous.current))) ||
    (pinned &&
      (compare(version, pinned.version) < 0 ||
        (version === pinned.version && pinned.digest !== review.packageSha256)))
  ) {
    throw refusal('Marketplace rollback, replacement or source change refused.')
  }

  // Even a withdrawn or incompatible signed entry invalidates older previews.
  const approved = review.status === 'approved'
  const installed = installing && approved ? { version, digest: review.packageSha256 } : pinned
  if (previous?.indexVersion !== review.indexVersion || installed?.version !== pinned?.version) {
    index.indexVersion = review.indexVersion
    index.listings[id] = {
      indexVersion: review.indexVersion,
      origin,
      current: review.current,
      installed,
    }
    await writeFileAtomic(file, JSON.stringify(index))
  }
  if (!approved) throw invalid()
}
