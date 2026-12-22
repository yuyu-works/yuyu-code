// Shared helpers for Artifacts export (DocumentViewPicker + cache fallback),
// accurate published-link resolution, Open in browser, and pasteboard copy.

import { common } from '@kit.AbilityKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { systemShare } from '@kit.ShareKit';
import { isHostOfflineErrorCode, shouldUseArtifactExportRpcForPdf } from '@yuyu/kit';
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

function isRemoteProxiedArtifactSummary(art: ArtifactSummary): boolean {
  return art.deliverableSourceHostId !== undefined &&
    art.deliverableSourceHostId !== null &&
    art.deliverableSourceHostId.length > 0 &&
    art.deliverableSourceHostId !== art.hostId;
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
  const useExportRpc = format !== 'pdf' || shouldUseArtifactExportRpcForPdf(art.kind);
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

  if (isRemoteProxiedArtifactSummary(art)) {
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

function writeExportCacheFile(
  context: common.UIAbilityContext | undefined,
  fileName: string,
  bytes: Uint8Array,
): string {
  const root = context !== undefined ? context.cacheDir : linkIconCacheRoot().replace(/\/link-icons\/?$/, '');
  const exportDir = `${root}/exports`;
  try {
    if (!fileIo.accessSync(exportDir)) fileIo.mkdirSync(exportDir);
  } catch {
    try { fileIo.mkdirSync(exportDir); } catch { /* ignore */ }
  }
  const outPath = `${exportDir}/${fileName}`;
  const exactBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const f = fileIo.openSync(outPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
  try {
    fileIo.writeSync(f.fd, exactBuffer);
  } finally {
    fileIo.closeSync(f);
  }
  return outPath;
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

async function openSystemShareForLocalFile(
  context: common.UIAbilityContext | undefined,
  localPath: string,
  fileName: string,
): Promise<boolean> {
  if (context === undefined || !canIUse('SystemCapability.Collaboration.SystemShare')) {
    return false;
  }
  try {
    const uri = fileUri.getUriFromPath(localPath);
    const utd = resolveUtdForFileName(fileName);
    const sharedData = new systemShare.SharedData({
      utd,
      uri,
      title: fileName,
    });
    const controller = new systemShare.ShareController(sharedData);
    await controller.show(context, {
      previewMode: systemShare.SharePreviewMode.DEFAULT,
      selectionMode: systemShare.SelectionMode.SINGLE,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Exports an artifact in the requested format and invokes the HarmonyOS system share panel
 * so the user can send it straight back to WeChat, Feishu, or other apps.
 * Falls back to DocumentViewPicker save when ShareKit is unavailable.
 */
export async function shareArtifactViaSystemShare(
  store: AppStore,
  context: common.UIAbilityContext | undefined,
  art: ArtifactSummary,
  version: number,
  format: ArtifactExportFormat | 'pdf',
  language: AppLanguage,
): Promise<void> {
  const copy = artifactCopy(language);
  const paCopy = personalAgentCopy(language);
  const safeTitle = sanitizeExportTitle(art.title);
  const ext: string = format;
  const bytes: Uint8Array = await fetchArtifactExportBytes(store, art, version, format, language);

  if (bytes.byteLength === 0) {
    throw new Error(copy.exportFailed);
  }

  const fileName = `${safeTitle}.${ext}`;
  const outPath = writeExportCacheFile(context, `${safeTitle}-v${version}.${ext}`, bytes);
  const shared = await openSystemShareForLocalFile(context, outPath, fileName);
  if (!shared) {
    store.showToast(paCopy.sendBackShareUnavailable);
    await exportArtifactToDevice(store, context, art, version, format, language);
  }
}

/**
 * Reads a Bot workspace deliverable file on the Bot's Home Host (`hostId`, using `media.read`
 * for `mediaFile` descriptors and `file.read` for arbitrary binary/truncated files) and opens the
 * HarmonyOS system share panel (or saves via DocumentViewPicker when `saveOnly` is true or
 * ShareKit is unavailable).
 */
export async function exportOrShareDeliverableFile(
  store: AppStore,
  context: common.UIAbilityContext | undefined,
  hostId: string,
  botId: string,
  file: BotDeliverableFile,
  saveOnly: boolean,
  language: AppLanguage,
): Promise<void> {
  const copy = artifactCopy(language);
  const paCopy = personalAgentCopy(language);
  const rawBytes = await loadDeliverableFileBytes(hostId, botId, file, {
    readWorkspace: (hId: string, bId: string, relPath: string) =>
      store.botWorkspaceRead(hId, bId, relPath),
    readMedia: (hId: string, projectPath: string, path: string, offset?: number, length?: number): Promise<MediaReadResult> =>
      store.readMediaFile(hId, projectPath, path, undefined, offset, length),
    readRawFile: (hId: string, path: string, projectPath: string, offset?: number, length?: number): Promise<RawFileChunkReadResult> =>
      store.readHostRawFile(hId, path, projectPath, offset, length),
  });
  if (rawBytes === null || (rawBytes.byteLength === 0 && file.bytes > 0)) {
    throw new Error(paCopy.sendBackExportFailed);
  }
  const safeName = sanitizeExportTitle(file.name);
  const outPath = writeExportCacheFile(context, safeName, rawBytes);
  if (!saveOnly) {
    const shared = await openSystemShareForLocalFile(context, outPath, safeName);
    if (shared) return;
    store.showToast(paCopy.sendBackShareUnavailable);
  }
  const exactBuffer = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer;
  if (context !== undefined) {
    try {
      const saveOpts = new picker.DocumentSaveOptions();
      saveOpts.newFileNames = [safeName];
      const uris = await new picker.DocumentViewPicker(context).save(saveOpts);
      if (uris.length > 0) {
        const dest = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          await fileIo.write(dest.fd, exactBuffer);
        } finally {
          await fileIo.close(dest);
        }
        store.showToast(`${copy.exportSaved}: ${safeName}`);
        return;
      }
      return;
    } catch {
      // Cache file already written above.
    }
  }
  store.showToast(`${copy.exportSaved}: ${safeName}`);
}
