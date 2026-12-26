import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { MAX_UPLOAD_BYTES } from '@yuyu/kit';
import { attachmentName, pickAttachments, readBytes } from './AttachmentPicker';
import type { HostFileSink, HostUpload } from './HostFilesState';
import type { LocalDeliverable } from '../components/ArtifactExportHelper';

// Keep the original bytes even when the document picker returns a photo.
export async function pickHostUpload(context: common.UIAbilityContext): Promise<HostUpload | undefined> {
  const uris = await pickAttachments('files', 1, context);
  if (uris.length === 0) return undefined;
  const file = await fileIo.open(uris[0], fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (size > MAX_UPLOAD_BYTES) throw new Error('tooLarge');
    const bytes = await readBytes(file.fd, size, MAX_UPLOAD_BYTES);
    return { name: attachmentName(uris[0]), bytes };
  } finally {
    await fileIo.close(file);
  }
}

export class LocalHostDownload implements HostFileSink {
  readonly file: LocalDeliverable;
  private readonly folder: string;
  private readonly handle: fileIo.File;
  private closed: boolean = false;

  constructor(folder: string, handle: fileIo.File, file: LocalDeliverable) {
    this.folder = folder;
    this.handle = handle;
    this.file = file;
  }

  write(bytes: Uint8Array): Promise<number> {
    return fileIo.write(this.handle.fd, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }

  async finish(): Promise<number> {
    await fileIo.fsync(this.handle.fd);
    await fileIo.close(this.handle);
    this.closed = true;
    return (await fileIo.stat(this.file.path)).size;
  }

  async discard(): Promise<void> {
    if (!this.closed) await fileIo.close(this.handle).catch((): void => {});
    await fileIo.unlink(this.file.path).catch((): void => {});
    await fileIo.rmdir(this.folder);
  }
}

export async function openHostDownload(context: common.UIAbilityContext, name: string): Promise<LocalHostDownload> {
  if (!name || name === '.' || name === '..' || /[/\\\x00]/.test(name)) throw new Error('invalidName');
  const folder = context.tempDir + '/host-' + util.generateRandomUUID();
  const path = folder + '/' + name;
  await fileIo.mkdir(folder);
  try {
    const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
    return new LocalHostDownload(folder, file, { path, name });
  } catch (error) {
    await fileIo.rmdir(folder).catch((): void => {});
    throw error as Error;
  }
}
