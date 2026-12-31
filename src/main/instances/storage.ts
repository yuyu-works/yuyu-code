// Per-instance isolated local storage for saved servers, certificate trust records,
// non-sensitive account metadata, instance-scoped caches, and managed device policy loading.

import { createHash } from 'node:crypto'
import { chmod, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isValidInstanceId,
  MAX_COMPANY_SERVERS,
  normalizeInstanceOrigin,
  OFFICIAL_INSTANCE_ID,
  parseClientVersion,
  parseCompanyRecoveryKey,
  parseInstanceEndpoints,
  parseInstanceIdentityProviders,
  parseManagedDevicePolicy,
  parsePolicyDocument,
  parseReceiptSigningKey,
  parseReceiptVerifyKeyList,
  withinServerLimit,
  type CertificateTrustRecord,
  type InstanceDiscoveryDocument,
  type ManagedDevicePolicy,
  type NormalizeOriginOptions,
  type SavedInstanceRecord,
} from '@shared/instances'
import { quarantineFile, readJsonFile, UnreadFileError, writeFileAtomic } from '../json-file'

const REGISTRY_VERSION = 1
const ACCOUNT_META_VERSION = 1
const FILE_MODE = 0o600
const DIR_MODE = 0o700
export const MANAGED_POLICY_ENV = 'YUYU_MANAGED_POLICY_FILE'

async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  if (process.platform !== 'win32') {
    await chmod(dir, DIR_MODE).catch(() => undefined)
  }
}

export async function ensureInstanceDataDir(
  userDataPath: string,
  storageKey: string,
): Promise<void> {
  await ensurePrivateDir(instancesRootDir(userDataPath))
  await ensurePrivateDir(instanceDataDir(userDataPath, storageKey))
}

export interface InstanceRegistryFile {
  version: 1
  activeInstanceId: string
  instances: SavedInstanceRecord[]
  /** Directory keys removed from the list but not yet confirmed gone from disk. */
  pendingRemovals?: string[]
  /** Unlisted directory key to installation ID, including removals awaiting cleanup. */
  previousDirectories?: Record<string, string>
}

export interface StoredInstanceAccountMeta {
  version: 1
  instanceId: string
  origin: string
  accountId: string
  instanceAdmin: boolean
  name: string | null
  email: string | null
  signedInAt: number
}

/**
 * Deterministic, traversal-safe directory key uniquely partitioning storage by `(origin, instanceId)`.
 * Two instances sharing a name or switching databases never share a storage folder.
 */
export function instanceStorageKey(origin: string, instanceId: string): string {
  return createHash('sha256').update(`${origin}\0${instanceId}`, 'utf8').digest('hex').slice(0, 32)
}

export function instancesRootDir(userDataPath: string): string {
  return join(userDataPath, 'instances')
}

export function registryFilePath(userDataPath: string): string {
  return join(instancesRootDir(userDataPath), 'registry.json')
}

export function instanceDataDir(userDataPath: string, storageKey: string): string {
  if (!/^[0-9a-f]{32}$/.test(storageKey)) {
    throw new Error('Invalid instance storage key')
  }
  return join(instancesRootDir(userDataPath), storageKey)
}

export function instanceAccountFilePath(userDataPath: string, storageKey: string): string {
  return join(instanceDataDir(userDataPath, storageKey), 'account.json')
}

export function instanceSessionFilePath(userDataPath: string, storageKey: string): string {
  return join(instanceDataDir(userDataPath, storageKey), 'session.json')
}

export function instanceCacheDirPath(userDataPath: string, storageKey: string): string {
  return join(instanceDataDir(userDataPath, storageKey), 'cache')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCertificateTrustRecord(raw: unknown): CertificateTrustRecord | null {
  if (!isRecord(raw)) return null
  if (
    typeof raw.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(raw.sha256) ||
    typeof raw.spkiSha256 !== 'string' ||
    typeof raw.subject !== 'string' ||
    typeof raw.issuer !== 'string' ||
    typeof raw.validFrom !== 'string' ||
    typeof raw.validTo !== 'string' ||
    typeof raw.trustedAt !== 'number' ||
    !Number.isFinite(raw.trustedAt) ||
    (raw.trustedBy !== 'system' &&
      raw.trustedBy !== 'user-pin' &&
      raw.trustedBy !== 'managed-policy')
  ) {
    return null
  }
  const previousSha256 =
    typeof raw.previousSha256 === 'string' && /^[0-9a-f]{64}$/i.test(raw.previousSha256)
      ? raw.previousSha256.toLowerCase()
      : undefined
  return {
    sha256: raw.sha256.toLowerCase(),
    spkiSha256: raw.spkiSha256,
    subject: raw.subject,
    issuer: raw.issuer,
    validFrom: raw.validFrom,
    validTo: raw.validTo,
    trustedAt: raw.trustedAt,
    trustedBy: raw.trustedBy,
    ...(previousSha256 ? { previousSha256 } : {}),
  }
}

export function savedServer(
  discovery: InstanceDiscoveryDocument,
  normalizedOrigin: string,
  certificate: CertificateTrustRecord | null,
  existing: SavedInstanceRecord | null,
  managedPolicy: ManagedDevicePolicy | null,
  now: number,
): SavedInstanceRecord {
  // Reconfirming trust may withdraw access but cannot restore it at the same revision.
  const previous =
    existing?.id === discovery.instanceId && existing.origin === normalizedOrigin
      ? existing.policy
      : null
  let policy = discovery.policy ?? null
  if (previous && !policy) {
    policy = { ...previous }
    delete policy.allowedRelayOrigins
  } else if (
    previous &&
    policy?.policyVersion === previous.policyVersion &&
    policy.allowedRelayOrigins?.length
  ) {
    policy = { ...policy, allowedRelayOrigins: previous.allowedRelayOrigins }
  }
  return {
    id: discovery.instanceId,
    storageKey: instanceStorageKey(normalizedOrigin, discovery.instanceId),
    origin: normalizedOrigin,
    name: discovery.name,
    mode: discovery.mode,
    egress: discovery.egress,
    recovery: discovery.recovery,
    minimumClientVersion: discovery.minimumClientVersion,
    identityProviders: discovery.identityProviders,
    endpoints: discovery.endpoints,
    modules: discovery.modules,
    ...(discovery.receiptPk ? { receiptPk: discovery.receiptPk } : {}),
    ...(discovery.receiptVerifyKeys ? { receiptVerifyKeys: discovery.receiptVerifyKeys } : {}),
    ...(discovery.companyRecoveryKey ? { companyRecoveryKey: discovery.companyRecoveryKey } : {}),
    certificate,
    policy,
    lastPolicyVersion: Math.max(
      existing?.lastPolicyVersion ?? 0,
      discovery.policy?.policyVersion ?? 0,
    ),
    managedLocked: Boolean(
      managedPolicy?.lockedInstanceOrigin === normalizedOrigin ||
      managedPolicy?.lockedInstanceId === discovery.instanceId,
    ),
    addedAt: existing?.addedAt ?? now,
    lastVerifiedAt: now,
  }
}

function parseSavedInstance(
  raw: unknown,
  originOptions?: NormalizeOriginOptions,
  warn: (msg: string) => void = () => {},
): SavedInstanceRecord | null {
  if (!isRecord(raw)) {
    warn('Dropped malformed saved instance entry in registry.json')
    return null
  }
  if (
    !isValidInstanceId(raw.id) ||
    typeof raw.storageKey !== 'string' ||
    !/^[0-9a-f]{32}$/.test(raw.storageKey) ||
    typeof raw.origin !== 'string' ||
    typeof raw.name !== 'string' ||
    raw.name.trim().length === 0 ||
    (raw.mode !== 'hosted' && raw.mode !== 'self-hosted') ||
    (raw.egress !== 'hosted' && raw.egress !== 'internal') ||
    (raw.recovery !== 'members-only' && raw.recovery !== 'company-optional') ||
    typeof raw.minimumClientVersion !== 'string' ||
    !parseClientVersion(raw.minimumClientVersion, true) ||
    !Array.isArray(raw.modules)
  ) {
    warn('Dropped saved instance with invalid metadata in registry.json')
    return null
  }
  // Re-validate canonical HTTPS origin, same-origin endpoints, and identity providers on load.
  const normalizedOrigin = normalizeInstanceOrigin(raw.origin, originOptions)
  if (!normalizedOrigin || normalizedOrigin !== raw.origin) {
    warn(`Dropped saved instance with invalid origin (${raw.origin}) in registry.json`)
    return null
  }
  // Verify storageKey still matches (origin, id) to reject tampered records.
  if (raw.storageKey !== instanceStorageKey(normalizedOrigin, raw.id)) {
    warn(`Dropped saved instance with mismatched storageKey (${raw.id}) in registry.json`)
    return null
  }
  const parsedEndpoints = parseInstanceEndpoints(raw.endpoints, normalizedOrigin, originOptions)
  if (!parsedEndpoints.ok) {
    warn(`Dropped saved instance (${raw.id}) with invalid endpoints: ${parsedEndpoints.reason}`)
    return null
  }
  const parsedProviders = parseInstanceIdentityProviders(
    raw.identityProviders,
    raw.mode,
    originOptions,
  )
  if (!parsedProviders.ok) {
    warn(
      `Dropped saved instance (${raw.id}) with invalid identityProviders: ${parsedProviders.reason}`,
    )
    return null
  }
  const certificate = raw.certificate == null ? null : parseCertificateTrustRecord(raw.certificate)
  if (raw.certificate != null && !certificate) {
    warn(`Dropped saved instance (${raw.id}) with invalid certificate trust record`)
    return null
  }
  const policy = raw.policy == null ? null : parsePolicyDocument(raw.policy)
  if (raw.policy != null && !policy) {
    warn(`Dropped saved instance (${raw.id}) with invalid policy document`)
    return null
  }
  const receiptPk = raw.receiptPk === undefined ? undefined : parseReceiptSigningKey(raw.receiptPk)
  if (raw.receiptPk !== undefined && !receiptPk) {
    warn(`Dropped saved instance (${raw.id}) with invalid receiptPk`)
    return null
  }
  const receiptVerifyKeys =
    raw.receiptVerifyKeys === undefined
      ? undefined
      : parseReceiptVerifyKeyList(raw.receiptVerifyKeys)
  if (raw.receiptVerifyKeys !== undefined && !receiptVerifyKeys) {
    warn(`Dropped saved instance (${raw.id}) with invalid receiptVerifyKeys`)
    return null
  }
  const companyRecoveryKey =
    raw.companyRecoveryKey === undefined
      ? undefined
      : parseCompanyRecoveryKey(raw.companyRecoveryKey)
  if (
    raw.companyRecoveryKey !== undefined &&
    (!companyRecoveryKey || raw.mode !== 'self-hosted' || raw.recovery !== 'company-optional')
  ) {
    warn(`Dropped saved instance (${raw.id}) with invalid companyRecoveryKey`)
    return null
  }
  return {
    id: raw.id,
    storageKey: raw.storageKey,
    origin: normalizedOrigin,
    name: raw.name,
    mode: raw.mode,
    egress: raw.egress,
    recovery: raw.recovery,
    minimumClientVersion: raw.minimumClientVersion,
    identityProviders: parsedProviders.providers,
    endpoints: parsedEndpoints.endpoints,
    modules: raw.modules.filter((m): m is string => typeof m === 'string'),
    ...(receiptPk ? { receiptPk } : {}),
    ...(receiptVerifyKeys ? { receiptVerifyKeys } : {}),
    ...(companyRecoveryKey ? { companyRecoveryKey } : {}),
    certificate,
    policy,
    lastPolicyVersion:
      typeof raw.lastPolicyVersion === 'number' && Number.isSafeInteger(raw.lastPolicyVersion)
        ? raw.lastPolicyVersion
        : 0,
    managedLocked: raw.managedLocked === true,
    addedAt: typeof raw.addedAt === 'number' ? raw.addedAt : 0,
    lastVerifiedAt: typeof raw.lastVerifiedAt === 'number' ? raw.lastVerifiedAt : 0,
  }
}

export async function readInstanceRegistry(
  userDataPath: string,
  warn: (msg: string) => void = () => {},
  originOptions?: NormalizeOriginOptions,
): Promise<InstanceRegistryFile> {
  const path = registryFilePath(userDataPath)
  const read = await readJsonFile(path)
  if (read.kind === 'missing') {
    return { version: REGISTRY_VERSION, activeInstanceId: OFFICIAL_INSTANCE_ID, instances: [] }
  }
  if (read.kind === 'failed') {
    throw new UnreadFileError(path, read.reason)
  }
  if (read.kind === 'ok' && isRecord(read.value) && read.value.version === REGISTRY_VERSION) {
    const rawInstances = Array.isArray(read.value.instances) ? read.value.instances : null
    const activeInstanceId =
      typeof read.value.activeInstanceId === 'string' && read.value.activeInstanceId.length > 0
        ? read.value.activeInstanceId
        : OFFICIAL_INSTANCE_ID
    if (rawInstances) {
      const saved = rawInstances
        .map((item) => parseSavedInstance(item, originOptions, warn))
        .filter((item): item is SavedInstanceRecord => item !== null)
      const instances = withinServerLimit(saved, activeInstanceId)
      if (instances.length < saved.length) {
        warn(`Dropped ${saved.length - instances.length} saved instances beyond the limit`)
      }
      // Never replay a cleanup against a listed server, even one this client cannot load.
      const listed = new Set(rawInstances.map((item) => (isRecord(item) ? item.storageKey : null)))
      const history = read.value.previousDirectories
      const previousDirectories: Record<string, string> = {}
      if (isRecord(history)) {
        for (const [key, id] of Object.entries(history)) {
          if (/^[0-9a-f]{32}$/.test(key) && !listed.has(key) && isValidInstanceId(id)) {
            previousDirectories[key] = id
          }
        }
      }
      const pending = read.value.pendingRemovals
      const pendingRemovals = Array.isArray(pending)
        ? pending.filter(
            (key): key is string =>
              typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) && !listed.has(key),
          )
        : []
      return {
        version: REGISTRY_VERSION,
        activeInstanceId,
        instances,
        ...(pendingRemovals.length && { pendingRemovals }),
        ...(Object.keys(previousDirectories).length && { previousDirectories }),
      }
    }
  }
  warn(`Invalid instance registry at ${path}; quarantining file`)
  await quarantineFile(path).catch(() => undefined)
  return { version: REGISTRY_VERSION, activeInstanceId: OFFICIAL_INSTANCE_ID, instances: [] }
}

export async function writeInstanceRegistry(
  userDataPath: string,
  registry: InstanceRegistryFile,
): Promise<void> {
  if (registry.instances.length > MAX_COMPANY_SERVERS) {
    throw new Error(`Refusing to store more than ${MAX_COMPANY_SERVERS} company servers`)
  }
  await ensurePrivateDir(instancesRootDir(userDataPath))
  const path = registryFilePath(userDataPath)
  await writeFileAtomic(path, `${JSON.stringify(registry, null, 2)}\n`, FILE_MODE)
}

/** Null means absent or for another server. Undefined means we could not verify the account. */
export async function readInstanceAccountMeta(
  userDataPath: string,
  instance: Pick<SavedInstanceRecord, 'id' | 'origin' | 'storageKey'>,
): Promise<StoredInstanceAccountMeta | null | undefined> {
  const path = instanceAccountFilePath(userDataPath, instance.storageKey)
  const read = await readJsonFile(path)
  if (read.kind === 'missing') return null
  if (read.kind !== 'ok' || !isRecord(read.value)) return undefined
  const v = read.value
  if (
    v.version !== ACCOUNT_META_VERSION ||
    typeof v.instanceId !== 'string' ||
    !v.instanceId ||
    typeof v.origin !== 'string' ||
    !v.origin ||
    typeof v.accountId !== 'string' ||
    v.accountId.length === 0 ||
    typeof v.instanceAdmin !== 'boolean'
  ) {
    return undefined
  }
  if (v.instanceId !== instance.id || v.origin !== instance.origin) return null
  return {
    version: ACCOUNT_META_VERSION,
    instanceId: v.instanceId,
    origin: v.origin,
    accountId: v.accountId,
    instanceAdmin: v.instanceAdmin,
    name: typeof v.name === 'string' ? v.name : null,
    email: typeof v.email === 'string' ? v.email : null,
    signedInAt: typeof v.signedInAt === 'number' ? v.signedInAt : 0,
  }
}

export async function writeInstanceAccountMeta(
  userDataPath: string,
  storageKey: string,
  meta: StoredInstanceAccountMeta,
): Promise<void> {
  await ensureInstanceDataDir(userDataPath, storageKey)
  const path = instanceAccountFilePath(userDataPath, storageKey)
  await writeFileAtomic(path, `${JSON.stringify(meta, null, 2)}\n`, FILE_MODE)
}

export async function removeInstanceAccountMeta(
  userDataPath: string,
  storageKey: string,
): Promise<void> {
  await rm(instanceAccountFilePath(userDataPath, storageKey), { force: true })
}

/** Reads an arbitrary JSON cache file strictly scoped inside an instance's cache directory. */
export async function readInstanceCache<T>(
  userDataPath: string,
  storageKey: string,
  cacheName: string,
): Promise<T | null> {
  if (!/^[a-z0-9_-]{1,64}$/.test(cacheName)) throw new Error('Invalid cache name')
  const path = join(instanceCacheDirPath(userDataPath, storageKey), `${cacheName}.json`)
  const read = await readJsonFile(path)
  return read.kind === 'ok' ? (read.value as T) : null
}

/** Writes a JSON cache file strictly scoped inside an instance's cache directory. */
export async function writeInstanceCache(
  userDataPath: string,
  storageKey: string,
  cacheName: string,
  value: unknown,
): Promise<void> {
  if (!/^[a-z0-9_-]{1,64}$/.test(cacheName)) throw new Error('Invalid cache name')
  await ensureInstanceDataDir(userDataPath, storageKey)
  const dir = instanceCacheDirPath(userDataPath, storageKey)
  await ensurePrivateDir(dir)
  await writeFileAtomic(join(dir, `${cacheName}.json`), `${JSON.stringify(value)}\n`, FILE_MODE)
}

export async function clearInstanceCache(userDataPath: string, storageKey: string): Promise<void> {
  await rm(instanceCacheDirPath(userDataPath, storageKey), { recursive: true, force: true })
}

/** Completely wipes an instance's isolated account metadata and cache directory. */
export async function removeInstanceStorage(
  userDataPath: string,
  storageKey: string,
): Promise<void> {
  await rm(instanceDataDir(userDataPath, storageKey), { recursive: true, force: true })
}

export type ManagedPolicyLoadResult =
  | { kind: 'none' }
  | { kind: 'ok'; policy: ManagedDevicePolicy; path: string }
  | { kind: 'invalid'; path: string; reason: string }

export function defaultManagedPolicyPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  isPackaged = false,
): string {
  // Never allow local environment overrides to bypass OS-protected managed policies in packaged builds.
  if (!isPackaged) {
    const override = env[MANAGED_POLICY_ENV]?.trim()
    if (override) return override
  }
  if (platform === 'darwin') {
    return '/Library/Application Support/Yuyu Code/managed-policy.json'
  }
  if (platform === 'win32') {
    return join(env['ProgramData'] || 'C:\\ProgramData', 'Yuyu Code', 'managed-policy.json')
  }
  return '/etc/yuyu-code/managed-policy.json'
}

/**
 * Reads and validates the device's local managed policy if present.
 * Missing file means unmanaged device; unreadable or malformed file returns `invalid` so policy
 * evaluation fails closed instead of silently unlocking personal space.
 */
export async function loadManagedPolicy(options?: {
  policyPath?: string
  originOptions?: NormalizeOriginOptions
  isPackaged?: boolean
}): Promise<ManagedPolicyLoadResult> {
  const path =
    options?.policyPath ??
    defaultManagedPolicyPath(process.platform, process.env, options?.isPackaged === true)
  const read = await readJsonFile(path)
  if (read.kind === 'missing') return { kind: 'none' }
  if (read.kind !== 'ok') {
    return {
      kind: 'invalid',
      path,
      reason: read.reason,
    }
  }
  const parsed = parseManagedDevicePolicy(read.value, options?.originOptions)
  if (!parsed) {
    return { kind: 'invalid', path, reason: 'Managed policy failed schema validation' }
  }
  return { kind: 'ok', policy: parsed, path }
}
