// Per-instance isolated local storage for saved servers, certificate trust records,
// non-sensitive account metadata, instance-scoped caches, and managed device policy loading.

import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  OFFICIAL_INSTANCE_ID,
  parseManagedDevicePolicy,
  parsePolicyDocument,
  type CertificateTrustRecord,
  type ManagedDevicePolicy,
  type NormalizeOriginOptions,
  type SavedInstanceRecord,
} from '@shared/instances'
import { quarantineFile, readJsonFile, writeFileAtomic } from '../json-file'

const REGISTRY_VERSION = 1
const ACCOUNT_META_VERSION = 1
const FILE_MODE = 0o600
export const MANAGED_POLICY_ENV = 'YUYU_MANAGED_POLICY_FILE'

export interface InstanceRegistryFile {
  version: 1
  activeInstanceId: string
  instances: SavedInstanceRecord[]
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

function parseSavedInstance(raw: unknown): SavedInstanceRecord | null {
  if (!isRecord(raw)) return null
  if (
    typeof raw.id !== 'string' ||
    typeof raw.storageKey !== 'string' ||
    !/^[0-9a-f]{32}$/.test(raw.storageKey) ||
    typeof raw.origin !== 'string' ||
    typeof raw.name !== 'string' ||
    (raw.mode !== 'hosted' && raw.mode !== 'self-hosted') ||
    (raw.egress !== 'hosted' && raw.egress !== 'internal') ||
    (raw.recovery !== 'members-only' && raw.recovery !== 'company-optional') ||
    typeof raw.minimumClientVersion !== 'string' ||
    !Array.isArray(raw.identityProviders) ||
    !isRecord(raw.endpoints) ||
    !Array.isArray(raw.modules)
  ) {
    return null
  }
  // Verify storageKey still matches (origin, id) to reject tampered records.
  if (raw.storageKey !== instanceStorageKey(raw.origin, raw.id)) return null
  const certificate = raw.certificate == null ? null : parseCertificateTrustRecord(raw.certificate)
  if (raw.certificate != null && !certificate) return null
  const policy = raw.policy == null ? null : parsePolicyDocument(raw.policy)
  if (raw.policy != null && !policy) return null
  return {
    id: raw.id,
    storageKey: raw.storageKey,
    origin: raw.origin,
    name: raw.name,
    mode: raw.mode,
    egress: raw.egress,
    recovery: raw.recovery,
    minimumClientVersion: raw.minimumClientVersion,
    identityProviders: raw.identityProviders as SavedInstanceRecord['identityProviders'],
    endpoints: raw.endpoints as unknown as SavedInstanceRecord['endpoints'],
    modules: raw.modules.filter((m): m is string => typeof m === 'string'),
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
): Promise<InstanceRegistryFile> {
  const path = registryFilePath(userDataPath)
  const read = await readJsonFile(path)
  if (read.kind === 'missing') {
    return { version: REGISTRY_VERSION, activeInstanceId: OFFICIAL_INSTANCE_ID, instances: [] }
  }
  if (read.kind === 'ok' && isRecord(read.value) && read.value.version === REGISTRY_VERSION) {
    const rawInstances = Array.isArray(read.value.instances) ? read.value.instances : null
    const activeInstanceId =
      typeof read.value.activeInstanceId === 'string' && read.value.activeInstanceId.length > 0
        ? read.value.activeInstanceId
        : OFFICIAL_INSTANCE_ID
    if (rawInstances) {
      const instances = rawInstances
        .map(parseSavedInstance)
        .filter((item): item is SavedInstanceRecord => item !== null)
      return { version: REGISTRY_VERSION, activeInstanceId, instances }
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
  const path = registryFilePath(userDataPath)
  await writeFileAtomic(path, `${JSON.stringify(registry, null, 2)}\n`, FILE_MODE)
}

/** Reads an instance's isolated account metadata, verifying strict (origin, instanceId) match. */
export async function readInstanceAccountMeta(
  userDataPath: string,
  instance: Pick<SavedInstanceRecord, 'id' | 'origin' | 'storageKey'>,
): Promise<StoredInstanceAccountMeta | null> {
  const path = instanceAccountFilePath(userDataPath, instance.storageKey)
  const read = await readJsonFile(path)
  if (read.kind !== 'ok' || !isRecord(read.value)) return null
  const v = read.value
  if (
    v.version !== ACCOUNT_META_VERSION ||
    v.instanceId !== instance.id ||
    v.origin !== instance.origin ||
    typeof v.accountId !== 'string' ||
    v.accountId.length === 0 ||
    typeof v.instanceAdmin !== 'boolean'
  ) {
    return null
  }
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
  const dir = instanceCacheDirPath(userDataPath, storageKey)
  await mkdir(dir, { recursive: true, mode: 0o700 })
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
): string {
  const override = env[MANAGED_POLICY_ENV]?.trim()
  if (override) return override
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
}): Promise<ManagedPolicyLoadResult> {
  const path = options?.policyPath ?? defaultManagedPolicyPath()
  const read = await readJsonFile(path)
  if (read.kind === 'missing') return { kind: 'none' }
  if (read.kind !== 'ok') {
    return {
      kind: 'invalid',
      path,
      reason: read.kind === 'unreadable' ? read.reason : 'Malformed managed policy JSON',
    }
  }
  const parsed = parseManagedDevicePolicy(read.value, options?.originOptions)
  if (!parsed) {
    return { kind: 'invalid', path, reason: 'Managed policy failed schema validation' }
  }
  return { kind: 'ok', policy: parsed, path }
}
