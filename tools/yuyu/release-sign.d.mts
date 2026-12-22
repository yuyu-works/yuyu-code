import type { Source } from './release.mjs'

export interface Feed {
  version: string
  files: { url: string; sha512: string; size?: number; blockMapSize?: number }[]
  path: string
  sha512: string
  releaseDate: string
}
type FullFeed = Feed & { releaseNotes: string }

export const MAC_DAEMON: string
export function isMacBridge(name: string): boolean
export function checkKeys(pem: string, keys: Record<string, Record<string, string>>): string
export function checkBuild(build: string, record: unknown, source: Source): Promise<void>
export function appleFiles(version: string): Record<string, string[]>
export function appleRecord(apple: string, version: string): Promise<Record<string, string>>
export function checkApple(
  apple: string,
  record: Record<string, string>,
  version: string,
): Promise<void>
export function checkFeed(
  folder: string,
  name: string,
  version: string,
  info: unknown,
): Promise<void>
export function plainFeed(feed: FullFeed): string
export function gather(
  folder: string,
  from: {
    version: string
    build: string
    mac: Record<string, string>
    programs: string
    feeds: Record<string, Feed>
    notes: string
    pem: string
    feedText?: (feed: FullFeed) => string
  },
): Promise<void>
export function layOutSite(folder: string, version: string, nodePem?: string): Promise<string>
export function signRelease(
  folder: string,
  keys: { pem: string; nodePem: string; allowLegacyUnkeyedMarket?: boolean },
): Promise<void>
