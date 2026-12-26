import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { decodeFlexibleBase64 } from '../state/MediaProtocol';

interface ScreenshotIO {
  previewPath: string;
  write: (path: string, bytes: ArrayBuffer, create: boolean) => Promise<void>;
  request: (path: string, title: string) => Promise<string[]>;
  remove: (path: string) => Promise<void>;
}

async function writePng(path: string, bytes: ArrayBuffer, create: boolean): Promise<void> {
  const mode = create ? fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY
    : fileIo.OpenMode.WRITE_ONLY;
  const file = await fileIo.open(path, mode);
  try {
    if (await fileIo.write(file.fd, bytes) !== bytes.byteLength) throw new Error('Incomplete PNG');
    if (!create) await fileIo.fsync(file.fd);
  } finally {
    await fileIo.close(file);
  }
}

export function screenshotIO(context: common.UIAbilityContext): ScreenshotIO {
  return {
    previewPath: context.tempDir + '/' + util.generateRandomUUID() + '.png',
    write: writePng,
    request: async (path: string, title: string): Promise<string[]> => {
      const config: photoAccessHelper.PhotoCreationConfig = {
        title, fileNameExtension: 'png', photoType: photoAccessHelper.PhotoType.IMAGE,
      };
      const helper = photoAccessHelper.getPhotoAccessHelper(context);
      try {
        return await helper.showAssetsCreationDialog([fileUri.getUriFromPath(path)], [config]);
      } finally {
        await helper.release().catch((): void => {});
      }
    },
    remove: (path: string): Promise<void> => fileIo.unlink(path),
  };
}

type ScreenshotResult = 'saved' | 'declined' | 'failed';

export async function saveDeviceScreenshot(png: string, deviceName: string, io: ScreenshotIO): Promise<ScreenshotResult> {
  const bytes = decodeFlexibleBase64(png);
  const signature: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes === null || bytes.length < 24) return 'failed';
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return 'failed';
  }
  const name = deviceName.trim().replace(/[\\/:*?"'`<>|{}\[\]\x00-\x1f]/g, '_').slice(0, 64);
  const title = `${name || 'Device'}-${Date.now()}`;
  try {
    // The dialog needs a real source URI even before it grants an album URI.
    await io.write(io.previewPath, bytes.buffer as ArrayBuffer, true);
    const destinations = await io.request(io.previewPath, title);
    if (destinations.length === 0) return 'declined';
    // Batch creation can return an error code instead of a URI.
    if (!destinations[0].startsWith('file://')) return 'failed';
    await io.write(destinations[0], bytes.buffer as ArrayBuffer, false);
    return 'saved';
  } catch {
    return 'failed';
  } finally {
    await io.remove(io.previewPath).catch((): void => {});
  }
}
