// What a package may do beyond being read: its MCP servers and native code, by the digest of each,
// and what a newer version asks for that the installed one does not.

import { createHash } from 'node:crypto'
import path from 'node:path'
import type { PluginAllowance } from '@shared/plugin-allowances'
import type { MarketListing } from '@shared/market-publish'
import { PLATFORM_PERMISSION_RISK } from '@shared/plugin-platform'
import {
  permissionRisk,
  type PluginContents,
  type PluginHeldServer,
  type PluginServer,
  type PluginSource,
} from '@shared/plugins'
import type { ReviewedRelease } from './market-review'
import { SKILL_IGNORED_FILES } from '../marketplace/ignored-entries'
import { addedAllowances, upgradedAllowances } from './allowances'
import { packagePath, type PluginAppVersion } from './manifest'
import type { PortableServer } from './mcp'
import { readPackage, readPackageFolder, type PluginPackage } from './package'
import { fingerprintOf } from './recall-hold'
import type { PluginAccessDigests, PluginRecord } from './store'

/**
 * Only an update or a sync export needs the old package. Never use an unverified legacy
 * allowance as consent, but keep it on disk so a later read can recover the approval.
 */
export async function installedAccess(
  record: PluginRecord,
  root: string,
  appVersion: PluginAppVersion,
  needDigests = true,
) {
  const { contents, fingerprint, accessDigests } = record
  const legacy =
    (contents.skills.length > 0 || contents.commands.length > 0) &&
    (!contents.allows || record.allowanceVersion !== 2)
  const digests = accessDigests ?? null
  if (!legacy && (!needDigests || digests)) return { contents, digests, changed: false }

  const unknown = {
    contents: legacy ? { ...contents, allows: [] } : contents,
    digests,
    changed: false,
  }
  // Sync and update checks cannot grant the baseline a local review is still asking for.
  if (!fingerprint || record.held?.local || record.skippedUpdate?.held?.local) return unknown
  try {
    const files = installedFiles(await readPackageFolder(root), fingerprint)
    if (!files || record.contents !== contents) return unknown
    const computed =
      needDigests && !digests ? computePackageAccessDigests(readPackage(files, appVersion)) : null
    if (legacy) {
      contents.allows = upgradedAllowances(contents, files)
      record.allowanceVersion = 2
    }
    if (computed) record.accessDigests = computed
    return { contents, digests: record.accessDigests ?? null, changed: true }
  } catch {
    return unknown
  }
}

/** Finder and Explorer can add metadata. Still require the exact original package fingerprint. */
export function installedFiles(
  files: PluginPackage['files'],
  fingerprint: string,
): PluginPackage['files'] | null {
  if (fingerprintOf(files) === fingerprint) return files
  const original = files.filter(
    (file) => !SKILL_IGNORED_FILES.has(path.posix.basename(file.path).toLowerCase()),
  )
  return original.length < files.length && fingerprintOf(original) === fingerprint ? original : null
}

/** The file extensions of native binaries, whose arrival holds an update for the user. */
const NATIVE_BINARY_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.wasm',
  '.node',
])

/** Whether a path inside the package names a native binary. */
export function isNativeBinaryPackagePath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  return dot >= 0 && NATIVE_BINARY_EXTENSIONS.has(lower.slice(dot))
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

/** A source's package as fetched: nothing of it is written or has run. */
export interface Fetched {
  release?: ReviewedRelease
  pkg: PluginPackage
  revision: string | null
  origin: string | null
  /** Where it came from, when that is not what was asked for: the archive a copy was made of. */
  source?: PluginSource
  /** Its programs as the listing gives them, with the build each came from. */
  listed?: MarketListing['native']
}

/** One approval covers a source, its revision and all files, including scripts and modes. */
export function packageDigest(source: PluginSource, fetched: Fetched): string {
  const files = fetched.pkg.files.map(
    ({ path, data, mode }) => [path, mode, sha256Hex(data)] as const,
  )
  files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return sha256Hex(stableJson([source, fetched.revision, fetched.origin, files]))
}

export function localReviewDigest(
  record: PluginRecord,
  pkg: PluginPackage,
  revision: string,
  access: AddedAccess,
): string {
  return sha256Hex(
    stableJson([
      record.id,
      revision,
      packageDigest(record.source, { pkg, revision: record.revision, origin: record.origin }),
      pkg.contents,
      access,
    ]),
  )
}

function highRisk(contents: PluginContents): boolean {
  const risks: Readonly<Record<string, string>> = PLATFORM_PERMISSION_RISK
  return [
    ...contents.permissions,
    ...(contents.platform?.permissions ?? []),
    ...(contents.platform?.optionalPermissions ?? []),
  ].some(
    (name) =>
      name === 'yuyu.agents.delegate' || permissionRisk(name) === 'high' || risks[name] === 'high',
  )
}

/** Check both sides: dropping a declaration or reverting to v1 needs consent too. */
export function reviewPackageChange(
  source: PluginSource,
  before: PluginContents,
  after: PluginContents,
): boolean {
  if (source.kind === 'github' || highRisk(before) || highRisk(after)) return true
  if (!before.platform && !after.platform) return false
  const declarations = ({ platform, permissions, tools, settings, script }: PluginContents) =>
    stableJson({ platform, permissions, tools, settings, script })
  return declarations(before) !== declarations(after)
}

/** Package-relative paths referenced by a stdio server's arguments (`./...` or `${PLUGIN_ROOT}/...`). */
function serverReferencedPaths(server: Extract<PortableServer, { type: 'stdio' }>): string[] {
  const paths = new Set<string>()
  const add = (candidate: string): void => {
    const resolved = packagePath(candidate)
    if (resolved !== null) paths.add(resolved)
  }
  for (const arg of server.args) {
    if (arg.startsWith('./')) {
      add(arg)
    } else if (arg.startsWith('${PLUGIN_ROOT}/')) {
      add(`./${arg.slice('${PLUGIN_ROOT}/'.length)}`)
    }
  }
  return [...paths].sort()
}

/**
 * Computes canonical SHA-256 digests of every MCP server definition (including `env`, `headers`,
 * `command`, `args`, `cwd`, `url`, and bundled executable/script file contents) and any Tier 3
 * `native` declaration or native binary files in the package.
 */
export function computePackageAccessDigests(pkg: PluginPackage): PluginAccessDigests {
  const fileHashes = new Map<string, string>()
  const hashFile = (relPath: string): string | null => {
    const cached = fileHashes.get(relPath)
    if (cached !== undefined) return cached
    const file = pkg.files.find((entry) => entry.path === relPath)
    if (!file) return null
    const digest = sha256Hex(file.data)
    fileHashes.set(relPath, digest)
    return digest
  }

  const servers: Record<string, string> = {}
  for (const srv of pkg.servers) {
    const payload =
      srv.type === 'stdio'
        ? {
            type: srv.type,
            command: srv.command,
            bundled: srv.bundled,
            bundledHash: srv.bundled ? hashFile(srv.command) : null,
            args: srv.args,
            argFiles: serverReferencedPaths(srv)
              .map((relPath) => [relPath, hashFile(relPath)] as const)
              .filter(([, digest]) => digest !== null),
            env: [...srv.env].sort(([a], [b]) => a.localeCompare(b)),
            cwd: srv.cwd,
          }
        : {
            type: srv.type,
            url: srv.url,
            headers: [...srv.headers].sort(([a], [b]) =>
              a.toLowerCase().localeCompare(b.toLowerCase()),
            ),
          }
    servers[srv.name] = sha256Hex(stableJson(payload))
  }

  const nativeJsonFiles = ['native.json', 'sh.kettu/native.json']
    .map((relPath) => [relPath, hashFile(relPath)] as const)
    .filter(([, digest]) => digest !== null)
  const nativeBinaries = pkg.files
    .filter((entry) => isNativeBinaryPackagePath(entry.path))
    .map((entry) => [entry.path, hashFile(entry.path)] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  const manifestNative = pkg.manifest.kettu?.native ?? null
  const hasNative = pkg.contents.native === true || nativeBinaries.length > 0
  const native = hasNative
    ? sha256Hex(
        stableJson({
          manifestNative,
          nativeJsonFiles,
          nativeBinaries,
        }),
      )
    : null

  return { servers, native }
}

function sameServerReview(shown: PluginServer, server: PluginServer): boolean {
  return (
    shown.type === server.type &&
    shown.runs === server.runs &&
    !!shown.usesSecrets === !!server.usesSecrets &&
    JSON.stringify(shown.variables ?? []) === JSON.stringify(server.variables ?? [])
  )
}

export function serverApproved(server: PluginHeldServer, shown: PluginHeldServer[] = []): boolean {
  const row = shown.find((item) => item.name === server.name)
  return (
    row !== undefined &&
    sameServerReview(row, server) &&
    row.change === server.change &&
    row.digest !== undefined &&
    row.digest === server.digest
  )
}

/** Changed rows replace the preview or installed rows of the same name in the update dialog. */
export function serverInputReview(
  candidate: PluginContents,
  contents: PluginContents,
  changes: readonly PluginHeldServer[] = [],
) {
  const rows = new Map([...contents.servers, ...changes].map((row) => [row.name, row]))
  const reviewed = new Set<string>()
  const missing: PluginHeldServer[] = []
  for (const server of candidate.servers) {
    const row = rows.get(server.name)
    if (row && sameServerReview(row, server)) reviewed.add(server.name)
    else if (server.variables?.length || server.usesSecrets) {
      missing.push({ ...server, change: 'changed' })
    }
  }
  return { reviewed, missing }
}

export interface AddedAccess {
  script: boolean
  permissions: string[]
  servers: PluginHeldServer[]
  native: boolean
  nativeDigest?: string
  /** What an agent may newly do without asking; absent without any. */
  allows?: PluginAllowance[]
}

/** What a newer version asks for or changes in privileged capabilities compared to the installed one. */
export function addedAccess(
  before: Pick<PluginContents, 'script' | 'permissions'> &
    Partial<Pick<PluginContents, 'servers' | 'native' | 'allows'>>,
  after: Pick<PluginContents, 'script' | 'permissions'> &
    Partial<Pick<PluginContents, 'servers' | 'native' | 'allows'>>,
  digests?: {
    before?: PluginAccessDigests | null
    after?: PluginAccessDigests | null
  },
): AddedAccess {
  const beforeServers = new Map((before.servers ?? []).map((srv) => [srv.name, srv]))
  const beforeServerDigests = digests?.before?.servers
  const afterServerDigests = digests?.after?.servers
  const servers: PluginHeldServer[] = []
  for (const srv of after.servers ?? []) {
    const prev = beforeServers.get(srv.name)
    const afterDigest = afterServerDigests?.[srv.name]
    const beforeDigest = beforeServerDigests?.[srv.name]
    if (!prev) {
      servers.push({
        ...srv,
        change: 'added',
        ...(afterDigest ? { digest: afterDigest } : {}),
      })
      continue
    }
    const changed =
      prev.type !== srv.type ||
      prev.runs !== srv.runs ||
      (afterDigest !== undefined && beforeDigest !== afterDigest)
    if (changed) {
      servers.push({
        ...srv,
        change: 'changed',
        ...(prev.type !== 'stdio' && srv.type !== 'stdio' && prev.runs !== srv.runs
          ? { previousUrl: prev.runs }
          : {}),
        ...(afterDigest ? { digest: afterDigest } : {}),
      })
    }
  }

  const allows = addedAllowances(before.allows ?? [], after.allows ?? [])
  const afterNativeDigest = digests?.after?.native ?? undefined
  const beforeNativeDigest = digests?.before?.native ?? undefined
  const beforeHasNative = before.native === true || beforeNativeDigest !== undefined
  const afterHasNative = after.native === true || afterNativeDigest !== undefined
  const native =
    afterHasNative &&
    (!beforeHasNative ||
      (afterNativeDigest !== undefined && beforeNativeDigest !== afterNativeDigest))

  return {
    script: before.script === null && after.script !== null,
    permissions: after.permissions.filter((item) => !before.permissions.includes(item)),
    servers,
    native,
    ...(native && afterNativeDigest ? { nativeDigest: afterNativeDigest } : {}),
    ...(allows.length > 0 ? { allows } : {}),
  }
}
