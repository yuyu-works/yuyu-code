import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { isValidProjectRelativePath, MAX_UPLOAD_BYTES } from '@yuyu/kit';
import { attachmentName, pickAttachments, readBytes } from './AttachmentPicker';
import { downloadFailure, HostFileDownload } from './HostFilesState';
import type { AppStore } from './AppStore';
import type { HostFileSink, HostUpload } from './HostFilesState';
import { openLocalDeliverable, saveLocalDeliverables, shareLocalDeliverables } from '../components/ArtifactExportHelper';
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
  private discarded: boolean = false;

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
    if (this.discarded) return;
    this.discarded = true;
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

export type HostFileAction = 'preview' | 'save' | 'share';

// System viewers can still be reading the URI after the panel opens. Keep it until the page goes.
export class HostFileExport {
  private active?: HostFileDownload;
  private files: Set<LocalHostDownload> = new Set();
  private closed: boolean = false;

  cancel(): void {
    this.active?.cancel();
  }

  close(): void {
    this.closed = true;
    this.cancel();
    this.files.forEach((file: LocalHostDownload): void => { void file.discard().catch((): void => {}); });
    this.files.clear();
  }

  async saveFolder(context: common.UIAbilityContext, store: AppStore, host: string, path: string,
    project: string | undefined, current: () => boolean, progress: (bytes: number) => void): Promise<string> {
    if (!path || (project !== undefined && (!project || !isValidProjectRelativePath(path) ||
      /^(?:[A-Za-z]:|~(?:[\\/]|$))/.test(path)))) return 'invalidName';
    const leaf = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
    const name = (!leaf || /^[A-Za-z]:$/.test(leaf) ? 'archive' : leaf) + '.zip';
    try {
      const guard = store.hostWriteGuard(host);
      return await this.run(context, name, 'save', (): boolean => current() && guard(), progress,
        async (task: HostFileDownload, sink: HostFileSink): Promise<boolean> => {
          await task.archive(store.requireHostClient(host), path, project, name, sink);
          return true;
        });
    } catch {
      return 'offline';
    }
  }

  async run(context: common.UIAbilityContext, name: string, action: HostFileAction,
    allowed: () => boolean, progress: (value: number) => void,
    receive: (task: HostFileDownload, sink: HostFileSink) => Promise<boolean>): Promise<string> {
    if (this.closed || this.active) return '';
    const task = new HostFileDownload(allowed, progress);
    const current = (): boolean => !this.closed && !task.cancelled && allowed();
    this.active = task;
    let sink: LocalHostDownload | undefined;
    let keep = false;
    try {
      if (!current()) return task.cancelled ? '' : 'hostChanged';
      progress(0);
      try {
        sink = await openHostDownload(context, name);
      } catch (error) {
        return (error as Error).message === 'invalidName' ? 'invalidName' : 'localWrite';
      }
      if (!current()) return task.cancelled ? '' : 'hostChanged';
      if (!await receive(task, sink)) return '';
      if (!current()) return task.cancelled ? '' : 'hostChanged';
      progress(-1);
      this.files.add(sink);
      try {
        if (action === 'save') {
          if (!await saveLocalDeliverables(context, [sink.file], current)) {
            return !this.closed && !task.cancelled && !allowed() ? 'hostChanged' : '';
          }
        } else {
          if (action === 'preview') await openLocalDeliverable(context, sink.file, current);
          else if (!await shareLocalDeliverables(context, [sink.file])) return 'shareFailed';
          keep = true;
        }
      } catch {
        return action === 'save' ? 'saveFailed' : 'shareFailed';
      }
      return '';
    } catch (error) {
      return task.cancelled ? '' : downloadFailure(error as Error);
    } finally {
      if (sink && !keep) {
        this.files.delete(sink);
        await sink.discard().catch((): void => {});
      }
      this.active = undefined;
    }
  }
}
