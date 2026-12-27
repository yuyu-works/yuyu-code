import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { BusinessError, systemDateTime } from '@kit.BasicServicesKit';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import type { DeviceMovieIO } from '@yuyu/kit';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { securityLock } from '../state/SecurityLockStore';

function movieError(error: BusinessError): Error {
  if (error.code === 13900025) return new Error('disk');
  if (error.code === 201 || error.code === 13900012) return new Error('denied');
  return error;
}

// The page may already have gone away. Keep the closed file private until the app
// can present the system dialog again, including after unlocking.
async function waitForForeground(): Promise<void> {
  while (!AppStorage.get<boolean>(HOST_FOREGROUND_KEY) || AppStorage.get<boolean>(APP_INACTIVE_PRIVACY_KEY) ||
    securityLock.snapshot().locked) {
    await new Promise<void>((resolve): void => { setTimeout((): void => resolve(), 500); });
  }
}

async function publishVideo(path: string, uri: string): Promise<void> {
  const source = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(source.fd)).size;
    if (!size) throw new Error('short');
    const destination = await fileIo.open(uri, fileIo.OpenMode.WRITE_ONLY);
    try {
      const buffer = new ArrayBuffer(256 * 1024);
      let copied = 0;
      while (copied < size) {
        const n = await fileIo.read(source.fd, buffer);
        if (!n || await fileIo.write(destination.fd, buffer, { length: n }) !== n) throw new Error('short');
        copied += n;
      }
      await fileIo.fsync(destination.fd);
    } finally {
      await fileIo.close(destination);
    }
  } finally {
    await fileIo.close(source);
  }
}

export function deviceMovieIO(context: common.UIAbilityContext): DeviceMovieIO {
  const path = context.tempDir + '/' + util.generateRandomUUID() + '.mp4';
  let file: fileIo.File | undefined;
  return {
    now: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    write: async (chunk: Uint8Array): Promise<void> => {
      try {
        if (!file) file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
        if (await fileIo.write(file.fd, chunk.buffer as ArrayBuffer) !== chunk.length) throw new Error('short');
      } catch (err) {
        throw movieError(err as BusinessError);
      }
    },
    close: async (): Promise<void> => {
      if (!file) return;
      const opened = file;
      file = undefined;
      try { await fileIo.fsync(opened.fd); }
      catch (err) { throw movieError(err as BusinessError); }
      finally { await fileIo.close(opened); }
    },
    request: async (): Promise<string[]> => {
      await waitForForeground();
      const config: photoAccessHelper.PhotoCreationConfig = {
        title: 'Device-' + Date.now(), fileNameExtension: 'mp4', photoType: photoAccessHelper.PhotoType.VIDEO,
      };
      const helper = photoAccessHelper.getPhotoAccessHelper(context);
      try {
        return await helper.showAssetsCreationDialog([fileUri.getUriFromPath(path)], [config]);
      } catch (err) {
        throw movieError(err as BusinessError);
      } finally {
        await helper.release().catch((): void => {});
      }
    },
    copy: async (uri: string): Promise<void> => {
      try { await publishVideo(path, uri); }
      catch (err) { throw movieError(err as BusinessError); }
    },
    remove: (): Promise<void> => fileIo.unlink(path),
  };
}
