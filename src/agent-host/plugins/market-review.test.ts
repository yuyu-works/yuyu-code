import { createHash, createPublicKey, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarketListing, MarketPluginReview } from '@shared/market-publish'
import type { DownloadedFile } from '../marketplace/community'
import { parseManifest } from './manifest'
import {
  manifestSha256,
  packageSha256,
  verifyDownload,
  verifyManifest,
  type ReviewedRelease,
} from './market-review'
import { reviewFixture } from './market-review-fixture'

const build = vi.hoisted(() => ({ MARKET_PUBLIC_KEY: undefined as KeyObject | undefined }))
vi.mock('./market-key', () => build)

interface VectorFile {
  path: string
  sha256: string
  size: number
  base64: string
}

interface ReviewVector {
  name: string
  listing: MarketListing
  manifest: string
  files: VectorFile[]
  normalizedManifest: Record<string, unknown>
  canonicalManifest: string
  inventory: string
  payload: string
  pluginReview: MarketPluginReview
}

interface VectorSuite {
  publicKey: string
  vectors: ReviewVector[]
}

const suite: VectorSuite = JSON.parse(
  readFileSync(new URL('./fixtures/plugin-review-v1.json', import.meta.url), 'utf8'),
)

const vectorPublicKey = createPublicKey({
  key: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: Buffer.from(suite.publicKey, 'base64').toString('base64url'),
  },
  format: 'jwk',
})

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function decodeFiles(vector: ReviewVector): DownloadedFile[] {
  return vector.files.map((file) => ({
    path: file.path,
    data: Buffer.from(file.base64, 'base64'),
  }))
}

afterEach(() => {
  build.MARKET_PUBLIC_KEY = undefined
})

describe('marketplace plugin review vectors', () => {
  it('matches normalized manifests, UTF-16 digests and signatures for all fixed vectors', () => {
    build.MARKET_PUBLIC_KEY = vectorPublicKey
    const releases = new Map<string, ReviewedRelease>()

    for (const vector of suite.vectors) {
      const files = decodeFiles(vector)
      for (const [index, entry] of vector.files.entries()) {
        const decoded = files[index]!
        expect(decoded.data.length, `${vector.name}:${entry.path} size`).toBe(entry.size)
        expect(sha256(decoded.data), `${vector.name}:${entry.path} sha256`).toBe(entry.sha256)
      }

      const manifest = parseManifest(vector.manifest, '0.3.0', true)
      const normalized = JSON.parse(JSON.stringify({ ...manifest, warnings: undefined }))
      expect(normalized, `${vector.name} normalizedManifest`).toEqual(vector.normalizedManifest)
      expect(manifestSha256(manifest), `${vector.name} manifestSha256`).toBe(
        vector.pluginReview.manifestSha256,
      )
      expect(sha256(vector.canonicalManifest), `${vector.name} canonicalManifest`).toBe(
        vector.pluginReview.manifestSha256,
      )
      expect(packageSha256(files), `${vector.name} packageSha256`).toBe(
        vector.pluginReview.packageSha256,
      )
      expect(sha256(vector.inventory), `${vector.name} inventory`).toBe(
        vector.pluginReview.packageSha256,
      )

      const latest =
        vector.listing.version === vector.pluginReview.current
          ? undefined
          : releases.get(vector.listing.id)
      if (vector.listing.version !== vector.pluginReview.current) {
        expect(() =>
          verifyDownload(vector.listing.id, {
            listing: vector.listing,
            files,
            pluginReview: vector.pluginReview,
          }),
        ).toThrow()
      }

      const release = verifyDownload(
        vector.listing.id,
        { listing: vector.listing, files, pluginReview: vector.pluginReview },
        latest,
      )
      verifyManifest(release, manifest)
      if (!latest) releases.set(vector.listing.id, release)
    }

    expect(suite.vectors.map((vector) => vector.name)).toEqual([
      'official',
      'utf16',
      'compatible',
      'platform-preview',
    ])
  })

  it('produces identical digests in reviewFixture including numeric and non-ASCII keys', () => {
    const signer = reviewFixture()
    build.MARKET_PUBLIC_KEY = signer.publicKey
    const releases = new Map<string, ReviewedRelease>()

    for (const vector of suite.vectors) {
      const files = decodeFiles(vector)
      const signed = signer.publish(vector.listing, files, {
        indexVersion: vector.pluginReview.indexVersion,
        current: vector.pluginReview.current,
      })
      expect(signed.pluginReview.manifestSha256, `${vector.name} fixture manifestSha256`).toBe(
        vector.pluginReview.manifestSha256,
      )
      expect(signed.pluginReview.packageSha256, `${vector.name} fixture packageSha256`).toBe(
        vector.pluginReview.packageSha256,
      )

      const latest =
        vector.listing.version === vector.pluginReview.current
          ? undefined
          : releases.get(vector.listing.id)
      const release = verifyDownload(vector.listing.id, signed, latest)
      verifyManifest(release, parseManifest(vector.manifest, '0.3.0', true))
      if (!latest) releases.set(vector.listing.id, release)
    }
  })
})
