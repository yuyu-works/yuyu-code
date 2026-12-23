import { createHmac, randomBytes } from 'node:crypto'
import { PluginCallError } from '@shared/plugin-host'
import { imageProblem } from '@shared/plugin-image-header'
import {
  MEDIA_LIMITS,
  processedImage,
  type MediaRef,
  type ProcessedImage,
} from '@shared/plugin-media'
import { checkSizes, readImage, selectedImages, type PullImageChunk } from './media-selection'

/** Supplied by the host's live page action, never read from plugin arguments. */
export interface MediaOrigin {
  pluginId: string
  portId: string
  instance: string
}

/** One page of a plugin, or, for a call its script makes outside a page's action, all it has open. */
export type MediaScope = MediaOrigin | { pluginId: string }

/** A chosen file is no still image of a type the picker was to offer. */
export class UnsupportedImage extends PluginCallError {
  constructor() {
    super('invalid_params', 'Not a still image of an accepted type')
  }
}

interface Owner extends MediaOrigin {
  device: string | null
  generation: number
}

interface Transfer {
  owner: Owner
  expiresAt: number
  sizes: readonly number[]
  cancel: AbortController
  timer: ReturnType<typeof setTimeout>
}

interface Held {
  owner: Owner
  image: ProcessedImage
  info: MediaRef
  timer: ReturnType<typeof setTimeout>
}

interface Options {
  now?: () => number
  /** A live desktop window is null, an absent or non-interactive port is undefined. */
  device(portId: string): string | null | undefined
  /** Only an active installation with the current file grant has a generation. */
  generation(pluginId: string): number | null
  parse(bytes: Uint8Array, signal: AbortSignal): Promise<ProcessedImage | null>
  /** The plugin kit's own names, so that a test can tell images apart. Else none can be guessed. */
  ref?(): string
}

function denied(): never {
  throw new PluginCallError('permission_denied', 'Image access is not authorized')
}

function sameOrigin(a: MediaOrigin, b: MediaOrigin): boolean {
  return a.pluginId === b.pluginId && a.portId === b.portId && a.instance === b.instance
}

export function covers(scope: MediaScope, owner: MediaOrigin): boolean {
  return 'instance' in scope ? sameOrigin(scope, owner) : scope.pluginId === owner.pluginId
}

/** Why the decoder gave nothing: it answers alike for a file it refuses and for its own failure. */
function undecoded(bytes: Uint8Array): PluginCallError {
  const problem = imageProblem(bytes)
  if (problem === 'unsupported_type') return new UnsupportedImage()
  return problem
    ? new PluginCallError(problem, 'Image exceeds the size limit')
    : new PluginCallError('unavailable', 'Image could not be processed')
}

function copyImage({ mime, width, height, data, thumbnail }: ProcessedImage): ProcessedImage {
  return { mime, width, height, data: new Uint8Array(data), thumbnail: new Uint8Array(thumbnail) }
}

/** Host-only. QuickJS sees only MediaRef values. Upload bodies never enter the JSON bridge. */
export class PluginMedia {
  private readonly now: () => number
  private readonly signingKey = randomBytes(32)
  private readonly imports = new Map<string, Map<string, number>>()
  private readonly pending = new Map<string, Transfer>()
  private readonly active = new Set<Transfer>()
  private readonly held = new Map<string, Held>()
  private readonly snapshots = new Map<
    string,
    {
      owner: Owner
      inputs: ProcessedImage[]
      expiresAt: number
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now
  }

  /** Called only by the trusted host device controls. Pairing never populates this table. */
  setImportGrant(pluginId: string, device: string, allow: boolean): void {
    const generation = this.options.generation(pluginId)
    if (allow && device && generation !== null) {
      const grants = this.imports.get(pluginId) ?? new Map<string, number>()
      grants.set(device, generation)
      this.imports.set(pluginId, grants)
    } else {
      this.imports.get(pluginId)?.delete(device)
      this.invalidate((owner) => owner.pluginId === pluginId && owner.device === device)
    }
  }

  private owner({ pluginId, portId, instance }: MediaOrigin): Owner {
    const generation = this.options.generation(pluginId)
    const device = this.options.device(portId)
    if (
      !instance ||
      !pluginId ||
      !portId ||
      generation === null ||
      device === undefined ||
      (device !== null && (!device || this.imports.get(pluginId)?.get(device) !== generation))
    )
      denied()
    return { pluginId, portId, instance, device, generation }
  }

  private verify(owner: Owner): void {
    const current = this.owner(owner)
    if (current.generation !== owner.generation || current.device !== owner.device) denied()
  }

  private stands(owner: Owner): boolean {
    try {
      this.verify(owner)
      return true
    } catch {
      return false
    }
  }

  private reserve(owner: Owner, sizes: readonly number[]): Transfer {
    for (const transfer of this.pending.values()) {
      if (transfer.expiresAt <= this.now()) this.cancel(transfer)
    }
    if (this.pending.size + this.active.size >= MEDIA_LIMITS.transfers)
      throw new PluginCallError('busy', 'Image imports are busy')
    const expiresAt = this.now() + MEDIA_LIMITS.uploadMs
    const timer = setTimeout(() => this.cancel(transfer), MEDIA_LIMITS.uploadMs)
    timer.unref?.()
    const transfer = { owner, sizes, expiresAt, timer, cancel: new AbortController() }
    return transfer
  }

  issue(origin: MediaOrigin, sizes: readonly number[]) {
    const owner = this.owner(origin)
    if (owner.device === null) denied()
    checkSizes(sizes)
    const transfer = this.reserve(owner, [...sizes])
    // The signing key belongs to this host lifetime. Keep the signed claims server-side.
    const ticket = createHmac('sha256', this.signingKey)
      .update(randomBytes(32))
      .update(JSON.stringify([owner, transfer.sizes, transfer.expiresAt]))
      .digest('base64url')
    this.pending.set(ticket, transfer)
    return { ticket, expiresAt: transfer.expiresAt }
  }

  async receive(origin: MediaOrigin, ticket: string, pull: PullImageChunk): Promise<MediaRef[]> {
    const transfer = this.pending.get(ticket)
    if (!transfer || !sameOrigin(transfer.owner, origin)) denied()
    this.verify(transfer.owner)
    // Claim synchronously, before the first read, including for failed or cancelled imports.
    this.pending.delete(ticket)
    return this.process(transfer, async (check) =>
      transfer.sizes.map((size, index) => ({
        read: () => readImage(size, index, pull, check, transfer.cancel.signal),
      })),
    )
  }

  async pick(
    origin: MediaOrigin,
    selection: readonly (string | Uint8Array)[],
    accept?: readonly MediaRef['mime'][],
  ): Promise<MediaRef[]> {
    const owner = this.owner(origin)
    if (owner.device !== null) denied()
    const transfer = this.reserve(owner, [])
    return this.process(
      transfer,
      (check) => selectedImages(selection, check, transfer.cancel.signal),
      accept,
    )
  }

  private async process(
    transfer: Transfer,
    inputs: (check: () => void) => Promise<{ read(): Promise<Uint8Array> }[]>,
    accept?: readonly MediaRef['mime'][],
  ): Promise<MediaRef[]> {
    const {
      owner,
      cancel: { signal },
    } = transfer
    this.active.add(transfer)
    const check = () => {
      if (signal.aborted || transfer.expiresAt <= this.now()) denied()
      this.verify(owner)
    }
    try {
      check()
      const staged: ProcessedImage[] = []
      let total = 0
      for (const input of await inputs(check)) {
        check()
        const bytes = await input.read()
        check()
        const image = processedImage(await this.options.parse(bytes, signal))
        check()
        if (!image) throw undecoded(bytes)
        // The type the file has, whatever its name says.
        if (accept && !accept.includes(image.mime)) throw new UnsupportedImage()
        total += image.data.byteLength
        if (total > MEDIA_LIMITS.batchBytes)
          throw new PluginCallError('too_large', 'Images exceed the selection limit')
        staged.push(image)
      }
      // Publish the batch together. An interrupted import cannot replace an earlier selection.
      const now = this.now()
      let count = staged.length
      let hostBytes = total
      for (const [ref, item] of this.held) {
        if (item.info.expiresAt <= now) {
          this.drop(ref)
          continue
        }
        hostBytes += item.info.bytes
        if (item.owner.pluginId === owner.pluginId) {
          count++
          total += item.info.bytes
        }
      }
      if (
        count > MEDIA_LIMITS.items ||
        total > MEDIA_LIMITS.batchBytes ||
        hostBytes > MEDIA_LIMITS.batchBytes * MEDIA_LIMITS.transfers ||
        this.held.size + staged.length > MEDIA_LIMITS.items * MEDIA_LIMITS.transfers
      )
        throw new PluginCallError('busy', 'Release previous images first')
      return staged.map((image) => {
        const ref = this.options.ref?.() ?? 'pm_' + randomBytes(24).toString('base64url')
        const { width, height, mime } = image
        const info = {
          ref,
          width,
          height,
          mime,
          bytes: image.data.byteLength,
          expiresAt: now + MEDIA_LIMITS.referenceMs,
        }
        const timer = setTimeout(() => this.drop(ref), MEDIA_LIMITS.referenceMs)
        timer.unref?.()
        this.held.set(ref, { owner, image, info, timer })
        return { ...info }
      })
    } catch (error) {
      if (error instanceof PluginCallError) throw error
      throw new PluginCallError('failed', 'Could not import selected images')
    } finally {
      this.cancel(transfer)
    }
  }

  /** Whether the plugin holds as many images as it may, so that choosing more would be for nothing. */
  full(pluginId: string): boolean {
    let count = 0
    for (const { owner, info } of this.held.values()) {
      if (owner.pluginId === pluginId && info.expiresAt > this.now()) count++
    }
    return count >= MEDIA_LIMITS.items
  }

  private find(scope: MediaScope, ref: string): Held | null {
    const item = this.held.get(ref)
    return item && covers(scope, item.owner) && item.info.expiresAt > this.now() ? item : null
  }

  private resolve(origin: MediaOrigin, refs: readonly string[]): Held[] {
    if (!Array.isArray(refs) || !refs.length || refs.length > MEDIA_LIMITS.items) denied()
    return refs.map((ref) => {
      const item = this.find(origin, ref)
      if (!item) denied()
      this.verify(item.owner)
      return item
    })
  }

  /**
   * What the images of `refs` are that the scope still holds, in that order. One that ended, was
   * released or is another's is left out alike, so a script can tell what is left after its user
   * took some away. Without the grant there is no answer, which is not the same as holding none.
   */
  describe(scope: MediaScope, refs: readonly string[]): MediaRef[] {
    if (this.options.generation(scope.pluginId) === null) denied()
    return refs.flatMap((ref) => {
      const item = this.find(scope, ref)
      return item && this.stands(item.owner) ? [{ ...item.info }] : []
    })
  }

  /**
   * Drops those of `refs` the scope still holds and gives how many. One that is gone already, or
   * another's, is passed over alike, so an expired image never keeps the others from going.
   */
  release(scope: MediaScope, refs: readonly string[]): number {
    let released = 0
    for (const ref of new Set(refs)) {
      const item = this.held.get(ref)
      if (!item || !covers(scope, item.owner)) continue
      this.drop(ref)
      released++
    }
    return released
  }

  /** Only a trusted preview consumes bytes. A script must never receive this return value. */
  open(origin: MediaOrigin, ref: string): ProcessedImage {
    return copyImage(this.resolve(origin, [ref])[0]!.image)
  }

  /** The WebP thumbnail of a held image, for the page that owns it to show. Never to a script. */
  thumbnail(origin: MediaOrigin, ref: string): Uint8Array {
    return new Uint8Array(this.resolve(origin, [ref])[0]!.image.thumbnail)
  }

  /** A host job can outlive its page. Only the job may consume the frozen order, once. */
  pin(origin: MediaOrigin, refs: readonly string[], job: string): void {
    const items = this.resolve(origin, refs)
    if (!job || this.snapshots.has(job) || this.snapshots.size >= MEDIA_LIMITS.transfers)
      throw new PluginCallError('busy', 'Image snapshot unavailable')
    checkSizes(items.map((item) => item.info.bytes))
    const timer = setTimeout(() => this.unpin(job), MEDIA_LIMITS.referenceMs)
    timer.unref?.()
    this.snapshots.set(job, {
      owner: items[0]!.owner,
      inputs: items.map((item) => item.image),
      expiresAt: this.now() + MEDIA_LIMITS.referenceMs,
      timer,
    })
  }

  take(origin: MediaOrigin, job: string): ProcessedImage[] {
    const snapshot = this.snapshots.get(job)
    if (!snapshot || !sameOrigin(snapshot.owner, origin) || snapshot.expiresAt <= this.now())
      denied()
    this.verify(snapshot.owner)
    this.unpin(job)
    return snapshot.inputs.map(copyImage)
  }

  unpin(job: string): void {
    const snapshot = this.snapshots.get(job)
    if (snapshot) clearTimeout(snapshot.timer)
    this.snapshots.delete(job)
  }

  private drop(ref: string): void {
    const held = this.held.get(ref)
    if (!held) return
    clearTimeout(held.timer)
    this.held.delete(ref)
  }

  private cancel(transfer: Transfer): void {
    clearTimeout(transfer.timer)
    for (const [ticket, pending] of this.pending) {
      if (transfer === pending) this.pending.delete(ticket)
    }
    this.active.delete(transfer)
    transfer.cancel.abort()
  }

  private invalidate(matches: (owner: Owner) => boolean, keepSnapshots = false): void {
    if (!keepSnapshots) {
      for (const [job, snapshot] of this.snapshots) {
        if (matches(snapshot.owner)) this.unpin(job)
      }
    }
    for (const transfer of [...this.pending.values(), ...this.active]) {
      if (matches(transfer.owner)) this.cancel(transfer)
    }
    for (const [ref, item] of this.held) {
      if (matches(item.owner)) this.drop(ref)
    }
  }

  close(origin: MediaOrigin): void {
    this.invalidate((owner) => sameOrigin(owner, origin), true)
  }

  portClosed(portId: string): void {
    this.invalidate((owner) => owner.portId === portId)
  }

  clear(pluginId?: string): void {
    this.invalidate((owner) => !pluginId || owner.pluginId === pluginId)
    if (pluginId) this.imports.delete(pluginId)
    else this.imports.clear()
  }
}
