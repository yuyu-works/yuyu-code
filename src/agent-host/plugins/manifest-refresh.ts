// Re-parsing installed plugins' unpacked packages after a Kettu version change, plus the shared
// privilege-comparison and held-update helpers used by both remote updates and local refreshes.

import type { MarketServer, MarketSkill } from '@shared/marketplace'
import type { PluginContents, PluginHeldUpdate } from '@shared/plugins'
import type { ListEdit } from '@shared/settings'
import { HostError } from '../errors'
import { t } from '../i18n'
import { logText } from '../localized-error'
import type { LogFn } from '../storage'
import {
  addedAccess,
  computePackageAccessDigests,
  installedFiles,
  serverApproved,
  serverInputReview,
  ACCESS_DIGESTS_VERSION,
  upgradeLegacyAccessDigests,
  type AddedAccess,
} from './access'
import { addedAllowances } from './allowances'
import { recheckApproval } from './controls'
import { readPackage, readPackageFolder, type PluginPackage } from './package'
import type { PluginAppVersion } from './manifest'
import { readPublishedPackage } from './published-package'
import { fingerprintOf } from './recall-hold'
import type { KeptProgram, PluginAccessDigests, PluginRecord } from './store'
import { updateSendsOf } from './update-channels'

export function manifestVersion(version: PluginAppVersion): string {
  return typeof version === 'string'
    ? version
    : [version.app, version.kettu, version.profiles === true].join(':')
}

interface ManifestChecks {
  appVersion: PluginAppVersion
  validate: (record: PluginRecord, pkg: PluginPackage) => void
  digest: (
    record: PluginRecord,
    pkg: PluginPackage,
    revision: string,
    access: AddedAccess,
  ) => string
}

/** Whether a diff introduces or alters any privileged plugin capability. */
export function hasAddedAccess(added: AddedAccess): boolean {
  return (
    added.script ||
    added.permissions.length > 0 ||
    added.servers.length > 0 ||
    added.native ||
    added.allows !== undefined
  )
}

/** Whether `added` includes any capability not already shown and approved in `shown`. */
export function isUnapprovedAccess(added: AddedAccess, shown: PluginHeldUpdate | null): boolean {
  const nativeApproved =
    !added.native ||
    (shown?.native === true &&
      shown.nativeDigest !== undefined &&
      shown.nativeDigest === added.nativeDigest)
  return (
    shown === null ||
    (added.script && !shown.script) ||
    added.permissions.some((item) => !shown.permissions.includes(item)) ||
    added.servers.some((srv) => !serverApproved(srv, shown.servers)) ||
    !nativeApproved ||
    addedAllowances(shown.allows ?? [], added.allows ?? []).length > 0
  )
}

function localHold(
  evaluation: LocalManifestEvaluation,
  shown: PluginHeldUpdate | null,
  now: number,
): PluginHeldUpdate {
  const { pkg, revision, added, updateToken } = evaluation
  const { contents } = pkg
  return {
    version: contents.version,
    revision,
    local: true,
    updateToken,
    contents,
    script: added.script,
    permissions: added.permissions,
    declared: [...contents.permissions],
    ...(added.servers.length > 0 ? { servers: added.servers } : {}),
    ...(added.native ? { native: true } : {}),
    ...(added.native && added.nativeDigest ? { nativeDigest: added.nativeDigest } : {}),
    ...(added.allows ? { allows: added.allows } : {}),
    ...updateSendsOf(contents),
    foundAt: shown?.updateToken === updateToken ? shown.foundAt : now,
  }
}

interface LocalManifestEvaluation {
  pkg: PluginPackage
  afterDigests: PluginAccessDigests
  added: AddedAccess
  revision: string
  updateToken: string
}

/** Reinterpret installed bytes only. A locally replaced package must go through installation. */
async function evaluateLocalManifest(
  record: PluginRecord,
  packageDir: string,
  checks: ManifestChecks,
): Promise<LocalManifestEvaluation> {
  const { source, fingerprint, contents } = record
  const unpacked = await readPackageFolder(packageDir)
  const files = fingerprint ? installedFiles(unpacked, fingerprint) : unpacked
  if (!files) throw new HostError('conflict', t('plugins.updateChanged'))
  const pkg =
    source.kind === 'local' && source.zip === undefined
      ? readPackage(files, checks.appVersion)
      : readPublishedPackage(files, checks.appVersion)
  checks.validate(record, pkg)
  const afterDigests = computePackageAccessDigests(pkg)
  // A digest computed now is never evidence of an earlier review.
  const beforeDigests =
    record.accessDigests && record.accessDigests.version !== ACCESS_DIGESTS_VERSION
      ? upgradeLegacyAccessDigests(record.accessDigests, pkg, afterDigests)
      : (record.accessDigests ?? null)
  const added = addedAccess(
    record.allowanceVersion === 2 ? contents : { ...contents, allows: [] },
    pkg.contents,
    { before: beforeDigests, after: afterDigests },
  )
  const { missing } = serverInputReview(pkg.contents, contents, added.servers)
  for (const row of missing) {
    added.servers.push({ ...row, digest: afterDigests.servers[row.name] })
  }
  const revision = 'local:' + record.dir + ':' + manifestVersion(checks.appVersion)
  const updateToken = checks.digest(record, pkg, revision, added)
  // Older installations have no fingerprint. Record the bytes we just checked.
  record.fingerprint ??= fingerprintOf(unpacked)
  return { pkg, afterDigests, added, revision, updateToken }
}

/**
 * Re-parses installed plugins' unpacked packages once after Kettu's version changes so fields
 * ignored by an older Kettu take effect. Any re-parse that adds or widens privileged access is
 * held through the normal update confirmation flow instead of taking effect silently.
 */
export async function refreshStaleManifests(
  records: readonly PluginRecord[],
  deps: ManifestChecks & {
    packageDir: (record: PluginRecord) => string
    now: () => number
    touch: (record: PluginRecord) => void
    log: LogFn
  },
): Promise<boolean> {
  let changed = false
  const version = manifestVersion(deps.appVersion)
  for (const record of records) {
    if (record.parsedAppVersion === version || (record.held && !record.held.local)) continue
    let evaluated: LocalManifestEvaluation
    try {
      evaluated = await evaluateLocalManifest(record, deps.packageDir(record), deps)
    } catch (error) {
      deps.log('warn', `Could not re-parse manifest for plugin ${record.id}: ${logText(error)}`)
      continue
    }
    const { pkg, afterDigests, added, revision } = evaluated
    if (hasAddedAccess(added)) {
      if (record.declined === revision) continue
      if (record.skippedUpdate?.revision !== revision) record.skippedUpdate = null
      record.held = localHold(evaluated, record.held, deps.now())
      record.parsedAppVersion = version
      record.availableUpdate = null
      changed = true
      continue
    }
    const oldPermissions = record.contents.permissions
    const contentsChanged = JSON.stringify(record.contents) !== JSON.stringify(pkg.contents)
    record.contents = pkg.contents
    record.accessDigests = afterDigests
    record.parsedAppVersion = version
    for (const channel of Object.keys(record.channelKinds)) {
      if (!(pkg.contents.channels ?? []).some((item) => item.id === channel)) {
        delete record.channelKinds[channel]
      }
    }
    record.skipped = record.skipped.filter((item) =>
      pkg.contents.skills.some((skill) => skill.name === item.name),
    )
    recheckApproval(record, oldPermissions)
    if (record.held?.local) record.held = null
    if (contentsChanged) deps.touch(record)
    changed = true
  }
  return changed
}

/** Snapshot of mutable record fields and settings items needed to roll back a failed local refresh. */
export interface LocalRefreshSnapshot {
  contents: PluginContents
  wasOn: string[]
  channelKinds: PluginRecord['channelKinds']
  added?: PluginRecord['added']
  skills: Map<string, MarketSkill>
  servers: Map<string, MarketServer>
}

/** Applies a locally re-parsed manifest once the user confirmed its added privileges. */
export async function applyLocalManifestRefresh(
  record: PluginRecord,
  deps: ManifestChecks & {
    packageDir: string
    touch: (record: PluginRecord) => void
    log: LogFn
    recalls: {
      refuse: (
        pkg: { source: PluginRecord['source']; revision: string | null; pkg: PluginPackage },
        accepted?: readonly string[],
      ) => Promise<void>
      settle: (record: PluginRecord) => Promise<unknown>
    }
    takeProgram: (contents: PluginContents) => Promise<KeptProgram | null>
    dropPrograms: (left: readonly (KeptProgram | null | undefined)[]) => Promise<void>
    snapshot: () => Promise<LocalRefreshSnapshot>
    apply: (pkg: PluginPackage) => Promise<void>
    editSettings: (edit: {
      skills?: ListEdit<MarketSkill>
      servers?: ListEdit<MarketServer>
    }) => Promise<void>
  },
): Promise<void> {
  const shown = record.held
  const confirmed = async (): Promise<PluginPackage> => {
    const { pkg, added, revision, updateToken } = await evaluateLocalManifest(
      record,
      deps.packageDir,
      deps,
    )
    if (
      !shown?.local ||
      !shown.contents ||
      shown.revision !== revision ||
      shown.version !== pkg.contents.version ||
      shown.updateToken !== updateToken ||
      isUnapprovedAccess(added, shown) ||
      serverInputReview(pkg.contents, shown.contents, shown.servers).missing.length > 0
    ) {
      throw new HostError('conflict', t('plugins.updateChanged'))
    }
    return pkg
  }
  const pkg = await confirmed()
  await deps.recalls.refuse(
    { source: record.source, revision: record.revision, pkg },
    record.recallsAccepted,
  )
  const had = [record.program, record.previous?.program]
  const was = await deps.snapshot()
  const program = await deps.takeProgram(pkg.contents)
  try {
    // A program may have been fetched after the first read.
    await confirmed()
  } catch (error) {
    await deps.dropPrograms([program])
    throw error
  }
  const before = {
    allowanceVersion: record.allowanceVersion,
    profileEpoch: record.profileEpoch,
    profileBindings: record.profileBindings,
    accessDigests: record.accessDigests,
    fingerprint: record.fingerprint,
    parsedAppVersion: record.parsedAppVersion,
    kept: {
      skills: [...record.kept.skills],
      servers: [...record.kept.servers],
      workflows: [...record.kept.workflows],
    },
    skipped: record.skipped.map((item) => ({ ...item })),
  }
  try {
    await deps.apply(pkg)
  } catch (error) {
    const extraSkills = record.kept.skills.filter((id) => !before.kept.skills.includes(id))
    const extraServers = record.kept.servers.filter((id) => !before.kept.servers.includes(id))
    Object.assign(record, before, {
      contents: was.contents,
      wasOn: was.wasOn,
      channelKinds: was.channelKinds,
      added: was.added,
    })
    try {
      await deps.editSettings({
        skills: { remove: extraSkills, put: [...was.skills.values()] },
        servers: { remove: extraServers, put: [...was.servers.values()] },
      })
    } catch (restoreError) {
      deps.log('warn', `Could not restore items of ${record.id}: ${logText(restoreError)}`)
    }
    await deps.dropPrograms([program])
    throw error
  }
  recheckApproval(record, was.contents.permissions)
  record.program = program ?? undefined
  record.held = null
  record.availableUpdate = null
  record.declined = null
  record.skippedUpdate = null
  deps.touch(record)
  await deps.recalls.settle(record)
  await deps.dropPrograms(had)
}
