// What a paired device is told of an artifact whose type came after its app. Such an app would look
// up a viewer it has not and fail, so it is given a plain page, which opens the type's own viewer
// page from this host, and changes as plain files.

import type { ArtifactChanges } from '@shared/artifact-changes'
import {
  CONTENT_ENTRIES,
  type ArtifactTypeInfo,
  type ArtifactTypeName,
} from '@shared/artifact-types'
import { artifactFileType, DISK_FILE_BYTES } from '@shared/artifact-files'
import type { ArtifactContent } from '@shared/artifacts'
import type { PortDevice } from '@shared/remote/device'
import { toArrayBuffer } from '../attachments'
import type { BotManager } from '../bots/manager'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { ArtifactStore } from './store'
import { legacySheetText, needsLegacySheet } from './types/legacy-sheet'

/** The types every app that names none knows. */
const FIRST_TYPES: readonly string[] = ['document', 'slides', 'sheet']

/** Whether the caller has a viewer for `type`: a window of this same app, which is no device, has. */
function knows(device: unknown, known: readonly string[] | undefined, type: string): boolean {
  return !device || (known ?? FIRST_TYPES).includes(type)
}

/** What has a type as the caller is given it: with none when the caller has no viewer for it. */
export function forCaller<T extends { type?: ArtifactTypeName | ArtifactTypeInfo | null }>(
  typed: T,
  device: unknown,
  known: readonly string[] | undefined,
): T {
  const { type } = typed
  if (!type || knows(device, known, typeof type === 'string' ? type : type.name)) return typed
  return { ...typed, type: null }
}

/** The changes as the caller can count and walk them. */
export function changesFor(
  changes: ArtifactChanges | null,
  device: unknown,
  known: readonly string[] | undefined,
): ArtifactChanges | null {
  return changes?.kind === 'nodes' && !knows(device, known, 'diagram')
    ? { kind: 'files', paths: [CONTENT_ENTRIES.diagram] }
    : changes
}

/** The static viewer reads the same workbook as its content capability. */
export async function fileForCaller(
  store: ArtifactStore,
  id: string,
  version: number,
  path: string,
  device?: PortDevice | null,
): Promise<{ type: string; bytes: ArrayBuffer }> {
  const found = await store.read(id, { version })
  const file = found.files.find((f) => f.path === path)
  if (!file) throw new HostError('not_found', t('hostError.noArtifactFile', { path }))
  let bytes = await store.bytes(found, file)
  if (found.type?.name === 'sheet' && path === CONTENT_ENTRIES.sheet && needsLegacySheet(device)) {
    bytes = Buffer.from(legacySheetText(bytes.toString('utf8')))
  }
  return { type: artifactFileType(path), bytes: toArrayBuffer(bytes) }
}

/** A web viewer must not cache a compatibility copy under the stored file's hash. */
export function contentForCaller(
  read: ArtifactContent,
  device: PortDevice | null,
): ArtifactContent {
  if (read.type?.name !== 'sheet' || !needsLegacySheet(device)) return read
  return {
    ...read,
    files: read.files.map((file) => {
      const { path, type, size } = file
      return path === CONTENT_ENTRIES.sheet ? { path, type, size } : file
    }),
  }
}

/** A forwarding host negotiated its own viewer, so check the original caller here too. */
export async function proxyFileForCaller(
  bots: Pick<BotManager, 'proxyRemoteArtifact'>,
  source: { hostId: string; id: string; version: number; sessionId?: string },
  path: string,
  device: PortDevice | null,
): Promise<{ type: string; bytes: ArrayBuffer }> {
  const file = (await bots.proxyRemoteArtifact({ ...source, op: 'file', path })) as {
    type: string
    bytes: ArrayBuffer | Uint8Array
  }
  let bytes = file.bytes instanceof ArrayBuffer ? file.bytes : toArrayBuffer(file.bytes)
  if (bytes.byteLength > DISK_FILE_BYTES) {
    throw new HostError('unavailable', 'Remote artifact file exceeds maximum allowed size.')
  }
  if (path === CONTENT_ENTRIES.sheet && needsLegacySheet(device)) {
    const read = (await bots.proxyRemoteArtifact({ ...source, op: 'read' })) as ArtifactContent
    if (read.type?.name === 'sheet' && read.version === source.version) {
      const text = legacySheetText(Buffer.from(bytes).toString('utf8'))
      bytes = toArrayBuffer(Buffer.from(text))
    }
  }
  return { type: file.type, bytes }
}
