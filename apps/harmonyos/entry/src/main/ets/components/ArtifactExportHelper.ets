// Shared helpers for Artifacts export (DocumentViewPicker + cache fallback),
// accurate published-link resolution, Open in browser, and pasteboard copy.

import { common } from '@kit.AbilityKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { filePreview } from '@kit.PreviewKit';
import { systemShare } from '@kit.ShareKit';
import { isHostOfflineErrorCode, otherSourceHostId, shouldUseArtifactExportRpcForPdf } from '@yuyu/kit';
import type {
  ArtifactExportFile,
  ArtifactExportFormat,
  ArtifactExportResult,
  ArtifactSummary,
  BotDeliverableFile,
  PublishedArtifact,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { loadDeliverableFileBytes } from '../state/DeliverableFileLoader';
import type { RawFileChunkReadResult } from '../state/DeliverableFileLoader';
import { HostCallError } from '../state/HostSessions';
import type { PublishedArtifactMark } from '../state/LiveSessions';
import type { MediaReadResult } from '../state/MediaProtocol';
import { linkIconCacheRoot } from '../state/DeviceCacheStore';
import { decodeFlexibleBase64 } from '../state/MediaProtocol';
import type { AppLanguage } from '../theme/Strings';
import { artifactCopy } from '../theme/ArtifactStrings';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { askLinkConfirmation } from './LinkConfirmationSheet';

export function copyArtifactText(text: string): boolean {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
    return true;
  } catch {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
      return true;
    } catch {
      return false;
    }
  }
}

export function cachedPublishedArtifact(store: AppStore, hostId: string, artifactId: string): PublishedArtifact | undefined {
  const status = store.hostSharingByHost[hostId];
  if (status === undefined) return undefined;
  return status.published.find((p: PublishedArtifact): boolean => p.id === artifactId);
}

export function isArtifactPublished(store: AppStore, art: ArtifactSummary): boolean {
  if (!store.isHostCloudEnabled(art.hostId)) return false;
  if (cachedPublishedArtifact(store, art.hostId, art.id) !== undefined) return true;
  const marks = store.publishedArtifacts.get(art.hostId);
  return marks !== undefined && marks.some((m: PublishedArtifactMark): boolean => m.id === art.id);
}

export async function resolvePublishedArtifact(
  store: AppStore,
  hostId: string,
  artifactId: string,
): Promise<PublishedArtifact | undefined> {
  const cached = cachedPublishedArtifact(store, hostId, artifactId);
  if (cached !== undefined && cached.url.length > 0) return cached;
  try {
    const status = await store.fetchSharingStatus(hostId);
    return status?.published.find((p: PublishedArtifact): boolean => p.id === artifactId);
  } catch {
    return cached;
  }
}

export async function openPublishedArtifactInBrowser(
  store: AppStore,
  art: ArtifactSummary,
  published?: PublishedArtifact,
): Promise<void> {
  try {
    const oneTimeUrl = await store.openHostSharedLink(art.hostId, art.id);
    if (oneTimeUrl.length > 0) {
      askLinkConfirmation(oneTimeUrl);
      return;
    }
  } catch {
    // Fall back to direct published URL when one-time link RPC is unavailable.
  }
  const resolved = published ?? (await resolvePublishedArtifact(store, art.hostId, art.id));
  if (resolved !== undefined && resolved.url.length > 0) {
    askLinkConfirmation(resolved.url);
  }
}

export async function copyPublishedArtifactLink(
  store: AppStore,
  art: ArtifactSummary,
  language: AppLanguage,
  published?: PublishedArtifact,
): Promise<void> {
  const resolved = published ?? (await resolvePublishedArtifact(store, art.hostId, art.id));
  if (resolved !== undefined && resolved.url.length > 0) {
    copyArtifactText(resolved.url);
    store.showToast(artifactCopy(language).copiedLink);
  }
}

function sanitizeExportTitle(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|]/g, '-').trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : 'artifact';
}

async function fetchArtifactExportBytes(
  store: AppStore,
  art: ArtifactSummary,
  version: number,
  format: ArtifactExportFormat | 'pdf',
  language: AppLanguage,
): Promise<Uint8Array> {
  const copy = artifactCopy(language);
  const paCopy = personalAgentCopy(language);
  const useExportRpc = format !== 'pdf' ||
    (store.hostSupportsPersonalAgent(art.hostId) && shouldUseArtifactExportRpcForPdf(art.kind));
  if (useExportRpc) {
    let exported: ArtifactExportResult | null = null;
    try {
      exported = await store.exportArtifact(
        art.hostId,
        art.id,
        version,
        format,
        store.proxyScopeForArtifact(art),
      );
    } catch (err) {
      if (err instanceof HostCallError && isHostOfflineErrorCode(err.code)) {
        throw new Error(paCopy.artifactOfflineBody);
      }
      throw err instanceof Error ? err : new Error(copy.exportFailed);
    }
    if (exported === null || exported.files.length === 0) throw new Error(copy.exportFailed);
    const picked = exported.files.find((f: ArtifactExportFile): boolean => f.path.endsWith('.' + format)) ?? exported.files[0];
    const decoded = decodeFlexibleBase64(picked.bytesBase64);
    if (decoded === null || decoded.byteLength === 0) throw new Error(copy.exportFailed);
    return decoded;
  }

  if (otherSourceHostId(art.deliverableSourceHostId, art.hostId) !== null) {
    throw new Error(paCopy.artifactPdfRemoteUnsupported);
  }
  try {
    const b64 = await store.printArtifactPdf(art.hostId, art.id, version);
    if (b64 === null) throw new Error(copy.exportFailed);
    const decoded = decodeFlexibleBase64(b64);
    if (decoded === null || decoded.byteLength === 0) throw new Error(copy.exportFailed);
    return decoded;
  } catch (err) {
    if (err instanceof HostCallError && isHostOfflineErrorCode(err.code)) {
      throw new Error(paCopy.artifactOfflineBody);
    }
    throw err instanceof Error ? err : new Error(copy.exportFailed);
  }
}

export async function exportArtifactToDevice(
  store: AppStore,
  context: common.UIAbilityContext | undefined,
  art: ArtifactSummary,
  version: number,
  format: ArtifactExportFormat | 'pdf',
  language: AppLanguage,
): Promise<void> {
  const copy = artifactCopy(language);
  const safeTitle = sanitizeExportTitle(art.title);
  const ext: string = format;
  const bytes: Uint8Array = await fetchArtifactExportBytes(store, art, version, format, language);

  if (bytes.byteLength === 0) {
    throw new Error(copy.exportFailed);
  }

  const fileName = `${safeTitle}.${ext}`;
  const exactBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  if (context !== undefined) {
    try {
      const saveOpts = new picker.DocumentSaveOptions();
      saveOpts.newFileNames = [fileName];
      saveOpts.fileSuffixChoices = [`.${ext}`];
      const uris = await new picker.DocumentViewPicker(context).save(saveOpts);
      if (uris.length > 0) {
        const file = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          await fileIo.write(file.fd, exactBuffer);
        } finally {
          await fileIo.close(file);
        }
        store.showToast(`${copy.exportSaved}: ${fileName}`);
        return;
      }
      // User dismissed the system save dialog without saving.
      return;
    } catch {
      // Fall back to app cache directory when system document picker is unavailable.
    }
  }

  const root = context !== undefined ? context.cacheDir : linkIconCacheRoot().replace(/\/link-icons\/?$/, '');
  const exportDir = `${root}/exports`;
  try {
    if (!fileIo.accessSync(exportDir)) fileIo.mkdirSync(exportDir);
  } catch {
    try { fileIo.mkdirSync(exportDir); } catch { /* ignore */ }
  }
  const outPath = `${exportDir}/${safeTitle}-v${version}.${ext}`;
  const f = fileIo.openSync(outPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
  try {
    fileIo.writeSync(f.fd, exactBuffer);
  } finally {
    fileIo.closeSync(f);
  }
  store.showToast(`${copy.exportSaved}: ${fileName}`);
}

// MARK: - What a Bot handed back, as files (#408)

/** Something to send on: an artifact in a format, or a file from a Bot's workspace. */
export interface DeliverableExport {
  artifact?: ArtifactSummary;
  format?: ArtifactExportFormat;
  file?: BotDeliverableFile;
}

/** A file in the app's cache, ready to look at or to send on. */
export interface LocalDeliverable {
  path: string;
  name: string;
}

/** Splits off the ending, which decides what other apps take the file for. */
function exportFileName(name: string, ending?: string): string {
  const dot = name.lastIndexOf('.');
  const own = ending === undefined && dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
  return sanitizeExportTitle(name.slice(0, name.length - own.length)) + (ending !== undefined ? `.${ending}` : own);
}

/** The first free name, so that two files with one name both arrive. */
function freeFileName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf('.');
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) {
    free = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
  }
  return free;
}

async function readDeliverableFile(
  store: AppStore,
  hostId: string,
  botId: string,
  file: BotDeliverableFile,
): Promise<Uint8Array | null> {
  return loadDeliverableFileBytes(hostId, botId, file, {
    readWorkspace: (hId: string, bId: string, relPath: string) =>
      store.botWorkspaceRead(hId, bId, relPath),
    readMedia: (hId: string, projectPath: string, path: string, offset?: number, length?: number): Promise<MediaReadResult> =>
      store.readMediaFile(hId, projectPath, path, undefined, offset, length),
    readRawFile: (hId: string, path: string, projectPath: string, offset?: number, length?: number): Promise<RawFileChunkReadResult> =>
      store.readHostRawFile(hId, path, projectPath, offset, length),
  });
}

/** Fetches everything into one folder of the cache. Rejects when a single item cannot be had. */
export async function prepareDeliverables(
  store: AppStore,
  context: common.UIAbilityContext | undefined,
  hostId: string,
  botId: string,
  items: ReadonlyArray<DeliverableExport>,
  language: AppLanguage,
): Promise<LocalDeliverable[]> {
  const root = context !== undefined ? context.cacheDir : linkIconCacheRoot().replace(/\/link-icons\/?$/, '');
  const folder = `${root}/exports/${Date.now()}`;
  const taken = new Set<string>();
  const ready: LocalDeliverable[] = [];
  for (let i = 0; i < items.length; i++) {
    const artifact = items[i].artifact;
    const file = items[i].file;
    let name = '';
    let bytes: Uint8Array | null = null;
    if (artifact !== undefined) {
      const format: ArtifactExportFormat = items[i].format ?? 'pdf';
      name = exportFileName(artifact.title, format);
      bytes = await fetchArtifactExportBytes(store, artifact, artifact.version, format, language);
    } else if (file !== undefined) {
      name = exportFileName(file.name);
      bytes = await readDeliverableFile(store, hostId, botId, file);
    }
    if (bytes === null || (bytes.byteLength === 0 && (file === undefined || file.bytes > 0))) {
      throw new Error(personalAgentCopy(language).sendBackExportFailed);
    }
    if (i === 0) fileIo.mkdirSync(folder, true);
    name = freeFileName(name, taken);
    taken.add(name.toLowerCase());
    writeLocalFile(`${folder}/${name}`, bytes);
    ready.push({ path: `${folder}/${name}`, name });
  }
  return ready;
}

function writeLocalFile(path: string, bytes: Uint8Array): void {
  const target = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
  try {
    fileIo.writeSync(target.fd,
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  } finally {
    fileIo.closeSync(target);
  }
}

function resolveUtdForFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot >= 0 && dot < fileName.length - 1) {
    try {
      const utd = uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(fileName.slice(dot).toLowerCase());
      if (utd !== undefined && utd.length > 0) return utd;
    } catch {
      // Fall back to general file UTD.
    }
  }
  return uniformTypeDescriptor.UniformDataType.FILE;
}

function mimeTypeOf(fileName: string): string {
  try {
    return uniformTypeDescriptor.getTypeDescriptor(resolveUtdForFileName(fileName)).mimeTypes[0] ?? '';
  } catch {
    return '';
  }
}

/** Opens the system's share panel with all files; false when this device has none. */
export async function shareLocalDeliverables(
  context: common.UIAbilityContext | undefined,
  files: ReadonlyArray<LocalDeliverable>,
): Promise<boolean> {
  if (context === undefined || files.length === 0 || !canIUse('SystemCapability.Collaboration.SystemShare')) {
    return false;
  }
  try {
    const records: systemShare.SharedRecord[] = files.map((file: LocalDeliverable): systemShare.SharedRecord => {
      const record: systemShare.SharedRecord = {
        utd: resolveUtdForFileName(file.name),
        uri: fileUri.getUriFromPath(file.path),
        title: file.name,
      };
      return record;
    });
    const data = new systemShare.SharedData(records[0]);
    for (let i = 1; i < records.length; i++) data.addRecord(records[i]);
    await new systemShare.ShareController(data).show(context, {
      previewMode: systemShare.SharePreviewMode.DEFAULT,
      selectionMode: records.length > 1 ? systemShare.SelectionMode.BATCH : systemShare.SelectionMode.SINGLE,
    });
    return true;
  } catch {
    return false;
  }
}

/** Asks where to put the files; false when the user dismissed the dialog. */
export async function saveLocalDeliverables(
  context: common.UIAbilityContext | undefined,
  files: ReadonlyArray<LocalDeliverable>,
  current?: () => boolean,
): Promise<boolean> {
  let left: LocalDeliverable[] = files.slice();
  while (left.length > 0) {
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = left.map((file: LocalDeliverable): string => file.name);
    const view = context !== undefined ? new picker.DocumentViewPicker(context) : new picker.DocumentViewPicker();
    // A system that takes only the first name is asked again for the rest.
    const uris = await view.save(options);
    if (uris.length === 0 || (current && !current())) return false;
    for (let i = 0; i < Math.min(uris.length, left.length); i++) {
      const source = await fileIo.open(left[i].path, fileIo.OpenMode.READ_ONLY);
      try {
        if (current && !current()) return false;
        const target = await fileIo.open(uris[i], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          await fileIo.copyFile(source.fd, target.fd);
        } finally {
          await fileIo.close(target);
        }
      } finally {
        await fileIo.close(source);
      }
    }
    left = left.slice(uris.length);
  }
  return true;
}

/** Shows a file with the system's viewer, or offers it to other apps where that cannot. */
export async function openLocalDeliverable(
  context: common.UIAbilityContext | undefined,
  file: LocalDeliverable,
  current?: () => boolean,
): Promise<void> {
  if (context !== undefined && canIUse('SystemCapability.FileManagement.FilePreview.Core')) {
    try {
      const uri = fileUri.getUriFromPath(file.path);
      if (await filePreview.canPreview(context, uri)) {
        if (current && !current()) return;
        await filePreview.openPreview(context, { title: file.name, uri, mimeType: mimeTypeOf(file.name) });
        return;
      }
    } catch {
      // The share panel still opens it in another app.
    }
  }
  if (current && !current()) return;
  if (!await shareLocalDeliverables(context, [file]) && (!current || current())) {
    await saveLocalDeliverables(context, [file], current);
  }
}
