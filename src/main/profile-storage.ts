import { createHash, randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { PLATFORM_LIMITS } from '@shared/plugin-platform'
import { PLUGIN_SECRET_BYTES } from '@shared/plugins'
import { profileTargets, type ProfileOwner, type ProfileRow } from '@shared/plugin-profiles'
import { readJsonFile, writeFileAtomic } from './json-file'
import type { IdentityCipher } from './remote-identity'
import { canProtectSecrets, openSecretJson } from './secret-storage'

export interface Endpoint extends Omit<ProfileRow, 'secretState'> {
  policy: string
  template: string
  address: string
  sealed: string | null
}

type Field = { key: string; policy: string } & (
  { sealed: string } | { version: number; fingerprint: string }
)

interface Data {
  scope: string
  version: string
  rows: Endpoint[]
  fields: Field[]
}

export interface StorageOptions {
  dir: string
  host(): Promise<string>
  cipher: IdentityCipher
  sync: {
    values(id: string): Record<string, string>
    write(id: string, key: string, value: string, current: () => boolean): Promise<void>
  }
}

export function unavailable(): never {
  throw new Error('Profiles unavailable')
}
export function digest(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function sourceOf({ source }: ProfileOwner) {
  switch (source.kind) {
    case 'kettu':
      return { kind: source.kind, id: source.id }
    case 'github':
      return { kind: source.kind, url: source.url }
    case 'local':
      return { kind: source.kind, path: source.path }
  }
}

export function validValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    Buffer.byteLength(value) <= PLUGIN_SECRET_BYTES &&
    !/[\r\n\0]/.test(value)
  )
}

function activeBinding(value: unknown, expected: string | undefined) {
  if (typeof value !== 'string' || !value) unavailable()
  return value === expected
}

// Retire only records whose declaration changed. The installation owns one stable index.
function retainActive(data: unknown, owner: ProfileOwner) {
  if (!data || typeof data !== 'object') unavailable()
  const index = data as Data
  if (!Array.isArray(index.fields) || !Array.isArray(index.rows)) unavailable()
  index.fields = index.fields.filter((f) => activeBinding(f.policy, owner.bindings.settings[f.key]))
  // A template can outlive its credential policy. Keep the user's endpoint and
  // default selection, but never open or reuse an envelope from the old policy.
  index.rows = index.rows.filter((row) => {
    const policy = owner.bindings.templates[row.template]
    if (!policy || !owner.templates.some((t) => t.id === row.template)) return false
    if (!activeBinding(row.policy, policy)) {
      row.sealed = null
      row.policy = policy
      row.revision++
    }
    return true
  })
}

function valid(data: unknown, scope: string, owner: ProfileOwner): data is Data {
  if (!data || typeof data !== 'object') return false
  const { scope: stored, version, rows, fields } = data as Data
  if (
    stored !== scope ||
    typeof version !== 'string' ||
    !version ||
    !Array.isArray(rows) ||
    !Array.isArray(fields) ||
    rows.length > PLATFORM_LIMITS.profileInstances ||
    new Set(rows.map((row) => row.id)).size !== rows.length ||
    new Set(fields.map((field) => field.key)).size !== fields.length
  )
    return false
  return (
    fields.every((field) => {
      const declaration = owner.settings.find((s) => s.key === field.key && s.access === 'read')
      if (!declaration || !activeBinding(field.policy, owner.bindings.settings[field.key]))
        return false
      if ('sealed' in field)
        return !declaration.sync && typeof field.sealed === 'string' && !!field.sealed
      return (
        declaration.sync &&
        Number.isSafeInteger(field.version) &&
        field.version > 0 &&
        typeof field.fingerprint === 'string'
      )
    }) &&
    rows.every((row) => {
      const t = owner.templates.find((t) => t.id === row.template)
      return (
        t &&
        activeBinding(row.policy, owner.bindings.templates[t.id]) &&
        row.kind === 'endpoint' &&
        typeof row.id === 'string' &&
        !!row.id &&
        typeof row.label === 'string' &&
        !!row.label.trim() &&
        row.label.length <= 80 &&
        Number.isSafeInteger(row.revision) &&
        row.revision > 0 &&
        typeof row.enabled === 'boolean' &&
        typeof row.isDefault === 'boolean' &&
        (!row.isDefault || row.enabled) &&
        (row.sealed === null || (typeof row.sealed === 'string' && !!row.sealed)) &&
        (!t.secretKey ||
          rows.filter((r) => r.template === t.id && r.sealed !== null).length <= 1) &&
        !!profileTargets(t, row.address, row.model)
      )
    })
  )
}

// Only the encrypted index is opened for listing. Individual credentials are separate envelopes.
export class ProfileStorage {
  private publish?: () => Promise<void>
  private constructor(
    private readonly options: StorageOptions,
    readonly owner: ProfileOwner,
    private readonly path: string,
    readonly data: Data,
    readonly active: () => boolean,
    private readonly previous: string | null,
  ) {}

  static async load(options: StorageOptions, owner: ProfileOwner, active: () => boolean) {
    const host = await options.host()
    if (!host || !owner.epoch || !active() || !(await canProtectSecrets(options.cipher)))
      unavailable()
    const scope = digest(host, owner.pluginId, sourceOf(owner), owner.epoch)
    const path = join(options.dir, scope + '.json')
    const read = await readJsonFile(path)
    let data: Data
    if (read.kind === 'missing')
      data = { scope, version: digest(scope, owner.revision), rows: [], fields: [] }
    else {
      if (read.kind !== 'ok') unavailable()
      const opened = await openSecretJson(options.cipher, read.value, 8 * 1024 * 1024)
      if (opened.kind !== 'ok') unavailable()
      retainActive(opened.value, owner)
      if (!valid(opened.value, scope, owner)) unavailable()
      data = opened.value
    }
    if (!active()) unavailable()
    return new ProfileStorage(
      options,
      owner,
      path,
      data,
      active,
      read.kind === 'missing' ? null : JSON.stringify(read.value),
    )
  }

  async commit() {
    this.data.version = randomUUID()
    if (!valid(this.data, this.data.scope, this.owner)) unavailable()
    const bytes = await this.options.cipher.encrypt(JSON.stringify(this.data))
    if (!this.active()) unavailable()
    await writeFileAtomic(this.path, JSON.stringify(bytes.toString('base64')), 0o600)
    if (this.publish) {
      try {
        if (!this.active()) unavailable()
        await this.publish()
      } catch {
        // Writes are serialized. Restore only this operation's previous encrypted index.
        if (this.previous === null) await unlink(this.path)
        else await writeFileAtomic(this.path, this.previous, 0o600)
        unavailable()
      } finally {
        this.publish = undefined
      }
    }
  }

  async seal(binding: string, value: unknown) {
    if (!validValue(value) || !this.active()) unavailable()
    return (
      await this.options.cipher.encrypt(JSON.stringify([this.data.scope, binding, value]))
    ).toString('base64')
  }

  async open(binding: string, sealed: string): Promise<string> {
    if (!this.active()) unavailable()
    const result = await openSecretJson(this.options.cipher, sealed, 128 * 1024)
    if (!this.active() || result.kind !== 'ok' || !Array.isArray(result.value)) unavailable()
    const [scope, target, value] = result.value as unknown[]
    if (scope !== this.data.scope || target !== binding || !validValue(value)) unavailable()
    return value
  }

  binding(row: Endpoint) {
    const template = this.owner.templates.find((t) => t.id === row.template)
    if (!template) unavailable()
    return digest(
      row.policy,
      template.id,
      row.id,
      template.secret?.key ?? template.secretKey,
      template.auth,
      profileTargets(template, row.address, row.model)?.sort(),
      row.model,
    )
  }

  // This prefix cannot be declared as a v1 setting. An encrypted local receipt gates
  // reads even when an older credential snapshot arrives after an update or reinstall.
  private synced(key: string) {
    const { pluginId } = this.owner
    const prefix = ':v2:' + digest(sourceOf(this.owner), key) + ':'
    const values = this.options.sync.values(pluginId)
    const latest = Object.keys(values)
      .filter((name) => name.startsWith(prefix))
      .sort()
      .at(-1)
    if (!latest) return { prefix, version: 0, value: null, fingerprint: null }
    const suffix = latest.slice(prefix.length)
    const version = Number(suffix.slice(0, 16))
    const value = values[latest]
    if (
      !/^[0-9]{16}-[0-9a-f-]{36}$/.test(suffix) ||
      !Number.isSafeInteger(version) ||
      version <= 0 ||
      version >= Number.MAX_SAFE_INTEGER ||
      !validValue(value)
    )
      unavailable()
    return { prefix, version, value, fingerprint: digest(latest, value) }
  }

  private accepted(record: Extract<Field, { version: number }>) {
    const incoming = this.synced(record.key)
    if (
      !incoming.fingerprint ||
      incoming.version < record.version ||
      (incoming.version === record.version && incoming.fingerprint !== record.fingerprint)
    )
      return null
    return incoming
  }

  hasField(key: string) {
    const field = this.data.fields.find((f) => f.key === key)
    return !!field && ('sealed' in field || this.accepted(field) !== null)
  }

  // Capture the consented field list before editing the index. The vault may change
  // independently while the encrypted index is being written.
  formSnapshot() {
    const keys = this.data.fields.filter((f) => 'version' in f).map((f) => f.key)
    const revision = this.data.version
    const latest = () =>
      digest(
        this.owner.revision,
        revision,
        keys.map((key) => {
          const { version, fingerprint } = this.synced(key)
          return [key, version, fingerprint]
        }),
      )
    const version = latest()
    return { version, current: () => version === latest() }
  }

  async writeField(key: string, value: unknown, consent: boolean, current: () => boolean) {
    const field = this.owner.settings.find((s) => s.key === key && s.access === 'read')
    const policy = this.owner.bindings.settings[key]
    if (!policy || !field || !validValue(value)) unavailable()
    const previous = this.data.fields.find((f) => f.key === key)
    this.data.fields = this.data.fields.filter((f) => f.key !== key)
    if (!field.sync) {
      this.data.fields.push({ key, policy, sealed: await this.seal(digest(key, policy), value) })
      return
    }
    if (!consent) unavailable()
    const synced = this.synced(key)
    const floor = previous && 'version' in previous ? previous.version : 0
    const version = Math.max(Date.now(), floor + 1, synced.version + 1)
    const name = synced.prefix + String(version).padStart(16, '0') + '-' + randomUUID()
    this.data.fields.push({ key, policy, version, fingerprint: digest(name, value) })
    // Never publish before the local consent and anti-replay record is durable.
    this.publish = () =>
      this.options.sync.write(this.owner.pluginId, name, value, () => this.active() && current())
  }

  async readField(key: string): Promise<string | null> {
    if (!this.owner.settings.some((s) => s.key === key && s.access === 'read')) unavailable()
    const record = this.data.fields.find((f) => f.key === key)
    if (!record) return null
    if ('sealed' in record) return this.open(digest(key, record.policy), record.sealed)
    const incoming = this.accepted(record)
    if (!incoming?.fingerprint) return null
    if (incoming.version > record.version) {
      record.version = incoming.version
      record.fingerprint = incoming.fingerprint
      await this.commit()
    }
    return incoming.value
  }
}
