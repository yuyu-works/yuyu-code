import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { PLATFORM_LIMITS } from '@shared/plugin-platform'
import { PLUGIN_SECRET_BYTES } from '@shared/plugins'
import { profileTargets, type ProfileOwner, type ProfileRow } from '@shared/plugin-profiles'
import { readJsonFile, writeFileAtomic } from './json-file'
import type { IdentityCipher } from './remote-identity'
import { canProtectSecrets, openSecretJson } from './secret-storage'

export interface Endpoint extends Omit<ProfileRow, 'secretState'> {
  template: string
  address: string
  sealed: string
}

interface Data {
  scope: string
  version: string
  rows: Endpoint[]
  fields: { key: string; sealed: string }[]
}

export interface StorageOptions {
  dir: string
  host(): Promise<string>
  cipher: IdentityCipher
  sync: {
    values(id: string): Record<string, string>
    write(id: string, key: string, value: string): Promise<void>
  }
}

export function unavailable(): never {
  throw new Error('Profiles unavailable')
}
export function digest(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function validValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    Buffer.byteLength(value) <= PLUGIN_SECRET_BYTES &&
    !/[\r\n\0]/.test(value)
  )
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
    fields.every(
      (field) =>
        typeof field.sealed === 'string' &&
        !!field.sealed &&
        owner.settings.some((s) => s.access === 'read' && s.key === field.key),
    ) &&
    rows.every((row) => {
      const t = owner.templates.find((t) => t.id === row.template)
      return (
        t &&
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
        typeof row.sealed === 'string' &&
        !!row.sealed &&
        (!t.secretKey || rows.filter((r) => r.template === t.id).length === 1) &&
        !!profileTargets(t, row.address, row.model)
      )
    })
  )
}

// Only the encrypted index is opened for listing. Individual credentials are separate envelopes.
export class ProfileStorage {
  private constructor(
    private readonly options: StorageOptions,
    readonly owner: ProfileOwner,
    private readonly path: string,
    readonly data: Data,
    readonly active: () => boolean,
  ) {}

  static async load(options: StorageOptions, owner: ProfileOwner, active: () => boolean) {
    const host = await options.host()
    if (!host || !owner.epoch || !active() || !(await canProtectSecrets(options.cipher)))
      unavailable()
    const scope = digest(
      host,
      owner.pluginId,
      owner.source,
      owner.epoch,
      owner.templates,
      owner.settings,
    )
    const path = join(options.dir, scope + '.json')
    const read = await readJsonFile(path)
    let data: Data
    if (read.kind === 'missing')
      data = { scope, version: digest(scope, owner.revision), rows: [], fields: [] }
    else {
      if (read.kind !== 'ok') unavailable()
      const opened = await openSecretJson(options.cipher, read.value, 8 * 1024 * 1024)
      if (opened.kind !== 'ok' || !valid(opened.value, scope, owner)) unavailable()
      data = opened.value
    }
    if (!active()) unavailable()
    return new ProfileStorage(options, owner, path, data, active)
  }

  async commit() {
    this.data.version = randomUUID()
    if (!valid(this.data, this.data.scope, this.owner)) unavailable()
    const bytes = await this.options.cipher.encrypt(JSON.stringify(this.data))
    if (!this.active()) unavailable()
    await writeFileAtomic(this.path, JSON.stringify(bytes.toString('base64')), 0o600)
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
      template.id,
      row.id,
      template.secret?.key ?? template.secretKey,
      template.auth,
      profileTargets(template, row.address, row.model),
      row.model,
    )
  }

  // This prefix cannot be declared as a v1 setting. An encrypted local receipt gates
  // reads even when an older credential snapshot arrives after an update or reinstall.
  private synced(key: string) {
    const { pluginId, source } = this.owner
    const prefix = ':v2:' + digest(source, key) + ':'
    const values = this.options.sync.values(pluginId)
    const latest = Object.keys(values)
      .filter((name) => name.startsWith(prefix))
      .sort()
      .at(-1)
    const version = latest ? Number(latest.slice(prefix.length, prefix.length + 16)) : 0
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER)
      unavailable()
    return { prefix, version, latest, values }
  }

  async writeField(key: string, value: unknown, consent: boolean) {
    const field = this.owner.settings.find((s) => s.key === key && s.access === 'read')
    if (!field || !validValue(value)) unavailable()
    let sealed: string
    if (field.sync) {
      if (!consent) unavailable()
      const { prefix, version } = this.synced(key)
      const name =
        prefix + String(Math.max(Date.now(), version + 1)).padStart(16, '0') + '-' + randomUUID()
      sealed = await this.seal(key, name)
      if (!this.active()) unavailable()
      await this.options.sync.write(this.owner.pluginId, name, value)
    } else {
      sealed = await this.seal(key, value)
    }
    this.data.fields = this.data.fields.filter((f) => f.key !== key)
    this.data.fields.push({ key, sealed })
  }

  async readField(key: string): Promise<string | null> {
    const field = this.owner.settings.find((s) => s.key === key && s.access === 'read')
    if (!field) unavailable()
    const record = this.data.fields.find((f) => f.key === key)
    if (!record) return null
    const saved = await this.open(key, record.sealed)
    if (!field.sync) return saved
    const { latest, values, prefix } = this.synced(key)
    if (!latest || !saved.startsWith(prefix) || latest < saved) return null
    const value = values[latest]
    if (!validValue(value)) unavailable()
    if (latest !== saved) {
      record.sealed = await this.seal(key, latest)
      await this.commit()
    }
    return value
  }
}
