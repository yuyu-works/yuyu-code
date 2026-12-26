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

export interface LocalHostDownload extends HostFileSink {
  file: LocalDeliverable;
}

export async function openHostDownload(context: common.UIAbilityContext, name: string): Promise<LocalHostDownload> {
  if (!name || name === '.' || name === '..' || /[/\\\x00]/.test(name)) throw new Error('invalidName');
  const folder = context.tempDir + '/host-' + util.generateRandomUUID();
  const path = folder + '/' + name;
  await fileIo.mkdir(folder);
  try {
    const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
    let closed = false;
    const sink: LocalHostDownload = {
      file: { path, name },
      write: (bytes: Uint8Array): Promise<number> =>
        fileIo.write(file.fd, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
      finish: async (): Promise<number> => {
        await fileIo.fsync(file.fd);
        await fileIo.close(file);
        closed = true;
        return (await fileIo.stat(path)).size;
      },
      discard: async (): Promise<void> => {
        if (!closed) await fileIo.close(file).catch((): void => {});
        await fileIo.unlink(path).catch((): void => {});
        await fileIo.rmdir(folder);
      },
    };
    return sink;
  } catch (error) {
    await fileIo.rmdir(folder).catch((): void => {});
    throw error as Error;
  }
}
