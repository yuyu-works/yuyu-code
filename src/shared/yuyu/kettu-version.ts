// The Kettu release this app is built on. Kettu's harness manifest, plugins and native plugins
// name the Kettu versions they work with, and Yuyu Code numbers its own releases from 0.1.0, so
// those ranges are matched against this version and never against the app's own.
//
// tools/yuyu/sync-upstream.mjs writes both constants when it merges a release.

/** The release's version, without the `v` of its tag. */
export const KETTU_VERSION = '0.1.85'

/** The commit that release was built from: `main` in tools/yuyu/upstream-bases.json. */
export const KETTU_COMMIT = '32997332101e1011af3d438fdc4d0d36fbb6dc23'
