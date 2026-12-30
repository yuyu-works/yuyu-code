import { compareVersions, VERSION } from '../market-publish'

// The Kettu release this app is built on. Kettu's harness manifest, plugins and native plugins
// name the Kettu versions they work with, and Yuyu Code numbers its own releases from 0.1.0, so
// those ranges are matched against this version and never against the app's own.
//
// tools/yuyu/sync-upstream.mjs writes both constants when it merges a release.

/** The release's version, without the `v` of its tag. */
export const KETTU_VERSION = '0.1.110'

/** The commit that release was built from: `main` in tools/yuyu/upstream-bases.json. */
export const KETTU_COMMIT = '99d56daa6ee4b95e3397f98008198e5e4474fcc2'

/**
 * The first Yuyu Code release with what came in after Kettu 0.1.96, up to 0.1.107. Kettu tells what
 * an older host can do by its own numbers, while hosts here report Yuyu Code's, so every check for
 * something of those versions goes by this one. Set it to the release that ships them.
 */
export const SINCE_KETTU_0_1_107 = '0.2.14'

/** The first Yuyu Code release with the host capabilities added in Kettu 0.1.109. */
export const SINCE_KETTU_0_1_109 = '0.2.18'

/** The first Yuyu Code release with host capabilities added in 0.2.19 (dismissing failed Bot handoffs). */
export const SINCE_YUYU_0_2_19 = '0.2.19'

/**
 * Whether a host reporting `version` is known to be at `since` or later. Missing versions,
 * dev/test `0.0.0` placeholders, and non-semver strings count as old (fail-closed), unlike
 * `hostIsSince`, which treats unknown versions as new for menu gating.
 */
export function hostKnownSince(version: string | null | undefined, since: string | null): boolean {
  if (since === null) return false
  if (typeof version !== 'string' || !VERSION.test(version)) return false
  if (version === '0.0.0' || version.startsWith('0.0.0-')) return false
  return compareVersions(version, since) >= 0
}
