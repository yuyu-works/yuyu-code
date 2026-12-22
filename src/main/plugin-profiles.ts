import { randomUUID } from 'node:crypto'
import { PLATFORM_LIMITS, type PlatformProfile } from '@shared/plugin-platform'
import {
  profileTargets,
  type ProfileChange,
  type ProfileOwner,
  type ProfilePrompt,
  type ProfileRequest,
  type ProfileRow,
  type ProfileView,
} from '@shared/plugin-profiles'
import {
  ProfileStorage,
  digest,
  unavailable,
  type Endpoint,
  type StorageOptions,
} from './profile-storage'
import type { SensitiveDumpGuard } from './sensitive-dumps'

type Send = (target: string, auth: PlatformProfile['auth'], value: string) => void | Promise<void>
type Active = () => boolean

function publicRow(row: Endpoint): ProfileRow {
  const { id, label, kind, model, enabled, isDefault, revision } = row
  return {
    id,
    label,
    kind,
    model,
    enabled,
    isDefault,
    revision,
    secretState: row.sealed ? 'set' : 'reenter',
  }
}

function view(owner: ProfileOwner, storage?: ProfileStorage): ProfileView {
  return {
    title: owner.title,
    source: owner.source,
    templates: owner.templates,
    version: storage?.formSnapshot().version ?? '',
    locked: !storage,
    rows:
      storage?.data.rows.map((row) => ({
        ...publicRow(row),
        address: row.address,
        template: row.template,
      })) ?? [],
    settings: owner.settings
      .filter((s) => s.access === 'read')
      .map((s) => ({
        ...s,
        secretState: !storage ? 'locked' : storage.hasField(s.key) ? 'set' : 'missing',
      })),
  }
}

function changeOf(raw: unknown): ProfileChange {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) unavailable()
  const c = raw as ProfileChange
  const only = (...keys: string[]) =>
    Object.keys(raw).every((k) => k === 'action' || keys.includes(k))
  switch (c.action) {
    case 'secret':
      if (typeof c.key === 'string' && only('key', 'value', 'consent')) return c
      break
    case 'setDefault':
    case 'delete':
    case 'disable':
      if (typeof c.id === 'string' && only('id')) return c
      break
    case 'add':
    case 'edit':
    case 'copy':
      if (
        (c.action === 'add' ? c.id === undefined : typeof c.id === 'string') &&
        typeof c.enabled === 'boolean' &&
        typeof c.label === 'string' &&
        c.label.trim() &&
        c.label.length <= 80 &&
        only('id', 'label', 'enabled', 'template', 'address', 'model', 'value')
      )
        return c
  }
  unavailable()
}

async function edit(storage: ProfileStorage, change: ProfileChange, current: () => boolean) {
  const {
    owner,
    data: { rows },
  } = storage
  if (change.action === 'secret')
    return storage.writeField(change.key, change.value, change.consent === true, current)
  const existing = rows.find((r) => r.id === change.id)
  if (change.action !== 'add' && !existing) unavailable()
  switch (change.action) {
    case 'delete':
      rows.splice(rows.indexOf(existing!), 1)
      return
    case 'disable':
      existing!.enabled = false
      existing!.isDefault = false
      existing!.revision++
      return
    case 'setDefault':
      if (!existing?.enabled) unavailable()
      for (const row of rows) {
        if (row.template === existing.template && row.isDefault !== (row === existing)) {
          row.isDefault = row === existing
          row.revision++
        }
      }
      return
    case 'add':
    case 'copy':
    case 'edit': {
      const t = owner.templates.find((item) => item.id === change.template)
      if (
        !t ||
        (existing && existing.template !== t.id) ||
        !profileTargets(t, change.address, change.model)
      )
        unavailable()
      const previous = change.action === 'edit' ? existing : undefined
      if (
        !previous &&
        (rows.length >= PLATFORM_LIMITS.profileInstances ||
          (t.secretKey && rows.some((r) => r.template === t.id)))
      )
        unavailable()
      const policy = owner.bindings.templates[t.id]
      if (!policy) unavailable()
      const row: Endpoint = {
        policy,
        id: previous?.id ?? randomUUID(),
        template: t.id,
        kind: t.kind,
        label: change.label.trim(),
        model: change.model,
        address: change.address,
        enabled: change.enabled,
        isDefault: change.enabled && !!previous?.isDefault,
        revision: (previous?.revision ?? 0) + 1,
        sealed: null,
      }
      if (
        previous?.sealed &&
        previous.address === row.address &&
        previous.model === row.model &&
        change.value === undefined
      ) {
        row.sealed = previous.sealed
      } else {
        row.sealed = await storage.seal(storage.binding(row), change.value)
      }
      if (previous) rows[rows.indexOf(previous)] = row
      else rows.push(row)
    }
  }
}

// The desktop process owns the only storage and dispatch handles. Host control carries
// declarations, public rows and explicitly readable settings, never an endpoint credential.
export class PluginProfiles {
  private owners = new Map<string, ProfileOwner>()
  private readonly declarations = new WeakMap<ProfileOwner, string>()
  private tail = Promise.resolve()
  constructor(
    private readonly options: StorageOptions & {
      prompt(event: ProfilePrompt): boolean
      sensitiveDumps?: SensitiveDumpGuard
    },
  ) {}

  activate(owners: ProfileOwner[]) {
    const next = new Map<string, ProfileOwner>()
    for (const item of owners) {
      const held = this.owners.get(item.pluginId)
      const signature = digest(item)
      if (held && this.declarations.get(held) === signature) {
        next.set(item.pluginId, held)
      } else {
        // A stale editor cannot submit against a later activation of the same package.
        const current = { ...structuredClone(item), revision: randomUUID() }
        this.declarations.set(current, signature)
        next.set(item.pluginId, current)
      }
    }
    this.owners = next
  }

  private run<T>(
    id: string,
    task: (storage: ProfileStorage) => Promise<T>,
    guard: Active = () => true,
  ): Promise<T> {
    const owner = this.owners.get(id)
    const active = () => !!owner && this.owners.get(id) === owner && guard()
    const work = this.tail
      .then(async () => {
        if (!owner || !active()) unavailable()
        const storage = await ProfileStorage.load(this.options, owner, active)
        const result = await task(storage)
        if (!active()) unavailable()
        return result
      })
      .catch(unavailable)
    this.tail = work.then(
      () => {},
      () => {},
    )
    return work
  }

  async read(pluginId: string, guard?: Active): Promise<ProfileView> {
    const owner = this.owners.get(pluginId)
    if (!owner) unavailable()
    try {
      return await this.run(pluginId, async (s) => view(owner, s), guard)
    } catch {
      if (this.owners.get(pluginId) !== owner || (guard && !guard())) unavailable()
      return view(owner)
    }
  }

  save(pluginId: string, version: string, raw: unknown, guard?: Active) {
    return this.run(
      pluginId,
      async (s) => {
        const snapshot = s.formSnapshot()
        if (version !== snapshot.version) unavailable()
        await edit(s, changeOf(raw), snapshot.current)
        await s.commit()
        return view(s.owner, s)
      },
      guard,
    )
  }

  // Requests run in order. Do not report a pending editor until the focused
  // renderer has actually accepted the request.
  private waiting?: { id: string; finish(opened: boolean | undefined): void }

  acknowledge(id: string, opened: boolean) {
    if (this.waiting?.id === id) this.waiting.finish(opened)
  }

  private async openEditor(event: ProfilePrompt) {
    const { requestId: id } = event
    const opened = await new Promise<boolean | undefined>((resolve) => {
      const timer = setTimeout(() => finish(undefined), 3000)
      const finish = (result: boolean | undefined) => {
        clearTimeout(timer)
        this.waiting = undefined
        resolve(result)
      }
      this.waiting = { id, finish }
      try {
        if (!this.options.prompt(event)) finish(undefined)
      } catch {
        finish(undefined)
      }
    })
    if (opened === undefined) unavailable()
    return opened ? { pending: id } : { busy: true }
  }

  request(pluginId: string, q: ProfileRequest): Promise<unknown> {
    return this.run(pluginId, async (s) => {
      if (q.type === 'secret') return s.readField(q.key)
      const rows = s.data.rows.filter(
        (row) => q.template === undefined || row.template === q.template,
      )
      if (q.type === 'list') return rows.map(publicRow)
      if (
        q.type !== 'manage' ||
        !s.owner.templates.some((t) => t.id === q.template) ||
        (q.action === 'add' ? q.id !== undefined : !rows.some((r) => r.id === q.id))
      )
        unavailable()
      const { action, template, id } = q
      return this.openEditor({
        requestId: randomUUID(),
        pluginId,
        request: { type: 'manage', action, template, id },
      })
    })
  }

  /**
   * Main-process only: inspects an enabled profile for a job submission and returns the resolved
   * endpoint target and binding digest without decrypting any credential.
   */
  async inspectForJob(
    pluginId: string,
    id: string,
    revision: number,
    operation: string,
  ): Promise<
    | {
        ok: true
        profileLabel: string
        model: string
        target: string
        auth: PlatformProfile['auth']
        templateId: string
        downloadDomains: string[]
        bindingDigest: string
      }
    | { ok: false; code: 'address_restricted' | 'unavailable' }
  > {
    try {
      return await this.run(pluginId, async (s) => {
        const row = s.data.rows.find((r) => r.id === id)
        const t = s.owner.templates.find((item) => item.id === row?.template)
        if (!row?.enabled || !row.sealed || row.revision !== revision || !t) {
          return { ok: false as const, code: 'unavailable' as const }
        }
        const index = t.operations.findIndex((op) => op.id === operation)
        if (index < 0) return { ok: false as const, code: 'unavailable' as const }
        const targets = profileTargets(t, row.address, row.model)
        const target = targets?.[index]
        if (!target) return { ok: false as const, code: 'address_restricted' as const }
        return {
          ok: true as const,
          profileLabel: row.label,
          model: row.model,
          target,
          auth: t.auth,
          templateId: t.id,
          downloadDomains: [...t.downloadDomains],
          bindingDigest: s.binding(row),
        }
      })
    } catch {
      return { ok: false, code: 'unavailable' }
    }
  }

  // Only trusted main-process code can turn a confirmed job into a one-shot sender.
  // There is deliberately no IPC method for creating or redeeming this closure.
  approve(pluginId: string, id: string, revision: number, operation: string, target: string) {
    const check = (s: ProfileStorage) => {
      const row = s.data.rows.find((r) => r.id === id)
      const t = s.owner.templates.find((t) => t.id === row?.template)
      if (!row?.enabled || !row.sealed || row.revision !== revision || !t) unavailable()
      const index = t.operations.findIndex((op) => op.id === operation)
      if (index < 0 || profileTargets(t, row.address, row.model)?.[index] !== target) unavailable()
      return { row, sealed: row.sealed, auth: t.auth }
    }
    return this.run(pluginId, async (snapshot) => {
      check(snapshot)
      let used = false
      return async (send: Send): Promise<void> => {
        if (used) unavailable()
        used = true
        const openAndSend = async () => {
          const opened = await this.run(
            pluginId,
            async (s) => {
              const { row, auth, sealed } = check(s)
              const value = await s.open(s.binding(row), sealed)
              if (!s.active()) unavailable()
              return { auth, value }
            },
            snapshot.active,
          )
          try {
            await send(target, opened.auth, opened.value)
          } catch {
            unavailable()
          }
        }
        if (this.options.sensitiveDumps) {
          await this.options.sensitiveDumps.withWindow(openAndSend)
        } else {
          await openAndSend()
        }
      }
    })
  }

  /**
   * Main-process only: authorizes a read-only GET poll on an operation's declared poll path with
   * a validated single-segment `{jobId}` under the profile's approved root URL.
   */
  approvePoll(
    pluginId: string,
    id: string,
    revision: number,
    operation: string,
    serverJobId: string,
  ) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(serverJobId)) unavailable()
    const check = (s: ProfileStorage) => {
      const row = s.data.rows.find((r) => r.id === id)
      const t = s.owner.templates.find((item) => item.id === row?.template)
      if (!row?.enabled || !row.sealed || row.revision !== revision || !t) unavailable()
      const op = t.operations.find((item) => item.id === operation)
      if (!op?.poll || !profileTargets(t, row.address, row.model)) unavailable()
      const root = new URL(row.address.endsWith('/') ? row.address : row.address + '/')
      const pollUrl = new URL(op.poll.path.replaceAll('{jobId}', serverJobId), root)
      if (
        pollUrl.origin !== root.origin ||
        !pollUrl.pathname.startsWith(root.pathname) ||
        pollUrl.search ||
        pollUrl.hash
      ) {
        unavailable()
      }
      return { row, sealed: row.sealed, auth: t.auth, pollTarget: pollUrl.href }
    }
    return this.run(pluginId, async (snapshot) => {
      const first = check(snapshot)
      let used = false
      return async (send: Send): Promise<void> => {
        if (used) unavailable()
        used = true
        const openAndSend = async () => {
          const opened = await this.run(
            pluginId,
            async (s) => {
              const { row, auth, sealed, pollTarget } = check(s)
              if (pollTarget !== first.pollTarget) unavailable()
              const value = await s.open(s.binding(row), sealed)
              if (!s.active()) unavailable()
              return { auth, value, pollTarget }
            },
            snapshot.active,
          )
          try {
            await send(opened.pollTarget, opened.auth, opened.value)
          } catch {
            unavailable()
          }
        }
        if (this.options.sensitiveDumps) {
          await this.options.sensitiveDumps.withWindow(openAndSend)
        } else {
          await openAndSend()
        }
      }
    })
  }
}
