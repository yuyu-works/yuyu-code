// An independent producer for the wire format, with an ephemeral key per test host.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import type { MarketListing } from '@shared/market-publish'
import type { DownloadedFile } from '../marketplace/community'
import { parseManifest } from './manifest'

function hash(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex')
}

function normalized(files: DownloadedFile[]) {
  try {
    const manifest = parseManifest(
      files.find((file) => file.path === 'plugin.json')!.data.toString('utf8'),
      '0.3.0',
      true,
    )
    const fields = { ...manifest, warnings: undefined }
    return hash(
      JSON.stringify(fields, (_name, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      }),
    )
  } catch {
    // A newer format may be unreadable on this host.
    return '0'.repeat(64)
  }
}

export function reviewFixture() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey,
    publish(
      listing: MarketListing,
      files: DownloadedFile[],
      overrides: {
        current?: string
        indexVersion?: number
        status?: string
        packageSha256?: string
        manifestSha256?: string
      } = {},
    ) {
      const inventory = files.map((file) => [file.path, file.data.length, hash(file.data)] as const)
      inventory.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      const review = {
        indexVersion: 1,
        current: listing.version,
        status: 'approved',
        packageSha256: hash(JSON.stringify(inventory)),
        manifestSha256: normalized(files),
        ...overrides,
      }
      const data = JSON.stringify([
        'yuyu.market.plugin.v1',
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
      return {
        listing,
        files,
        pluginReview: {
          ...review,
          signature: sign(null, Buffer.from(data), privateKey).toString('base64'),
        },
      }
    },
  }
}
