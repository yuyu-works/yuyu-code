import type { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { pickAttachments } from './AttachmentPicker';

export interface ReportShot {
  bytes: Uint8Array;
  preview: string;
  width: number;
  height: number;
}

// Always rebuild from pixels. A small JPEG returned by the ordinary attachment picker
// can still be the original photo, including location, thumbnails and EXIF fields.
async function renderShot(source: image.ImageSource, stripe: number): Promise<ReportShot> {
  try {
    const info = await source.getImageInfo(0);
    const width = info.size.width;
    const height = info.size.height;
    if (!['image/jpeg', 'image/png', 'image/heif', 'image/heic', 'image/webp'].includes(info.mimeType) ||
      width < 1 || height < 1) {
      throw new Error('invalid_image');
    }
    if (width * height > 32000000 || Math.max(width, height) > 16000) throw new Error('image_too_large');
    const scale = Math.min(1, 2400 / Math.max(width, height));
    const size: image.Size = {
      width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)),
    };
    const pixels = await source.createPixelMap({
      desiredSize: size, desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
      desiredDynamicRange: image.DecodingDynamicRange.SDR, editable: true,
    });
    try {
      const actual = await pixels.getImageInfo();
      const w = actual.size.width;
      const h = actual.size.height;
      if (w < 1 || h < 1) throw new Error('invalid_image');
      if (Math.max(w, h) > 2400) throw new Error('image_too_large');
      if (stripe >= 0) {
        const buffer = new ArrayBuffer(pixels.getPixelBytesNumber());
        await pixels.readPixelsToBuffer(buffer);
        const bytes = new Uint8Array(buffer);
        const start = Math.max(0, Math.floor(h * (stripe - 0.04)));
        const end = Math.min(h, Math.ceil(h * (stripe + 0.04)));
        bytes.fill(255, start * w * 4, end * w * 4);
        await pixels.writeBufferToPixels(buffer);
      }
      const packer = image.createImagePacker();
      try {
        const bytes = new Uint8Array(await packer.packToData(pixels, {
          format: 'image/jpeg', quality: 90, needsPackProperties: false,
        }));
        if (bytes.length < 5) throw new Error('invalid_image');
        if (bytes.length > 4 * 1024 * 1024) throw new Error('image_too_large');
        const preview = 'data:image/jpeg;base64,' + new util.Base64Helper().encodeToStringSync(bytes);
        return { bytes, preview, width: w, height: h };
      } finally {
        await packer.release();
      }
    } finally {
      await pixels.release();
    }
  } finally {
    await source.release();
  }
}

export async function maskReportShot(shot: ReportShot, stripe: number): Promise<ReportShot> {
  if (!Number.isFinite(stripe) || stripe < 0 || stripe > 1) throw new Error('invalid_image');
  return renderShot(image.createImageSource(shot.bytes.buffer), stripe);
}

export async function pickReportShots(context: common.UIAbilityContext, room: number,
  current: () => boolean): Promise<ReportShot[]> {
  const uris = await pickAttachments('photos', room, context);
  const result: ReportShot[] = [];
  for (const uri of uris.slice(0, room)) {
    if (!current()) return [];
    const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
    try {
      const size = (await fileIo.stat(file.fd)).size;
      if (size <= 0) throw new Error('invalid_image');
      if (size > 20 * 1024 * 1024) throw new Error('image_too_large');
      result.push(await renderShot(image.createImageSource(file.fd), -1));
    } finally {
      await fileIo.close(file);
    }
  }
  return result;
}

export async function savePhoneReport(context: common.UIAbilityContext, bytes: Uint8Array,
  current: () => boolean): Promise<boolean> {
  const options = new picker.DocumentSaveOptions();
  options.newFileNames = ['report.zip'];
  const uris = await new picker.DocumentViewPicker(context).save(options);
  if (uris.length === 0 || !current()) return false;
  const file = await fileIo.open(uris[0], fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    if (!current()) return false;
    if (await fileIo.write(file.fd, bytes.buffer) !== bytes.length) throw new Error('short_write');
    await fileIo.fsync(file.fd);
    if (current()) return true;
    await fileIo.truncate(file.fd, 0);
    return false;
  } catch {
    await fileIo.truncate(file.fd, 0);
    throw new Error('write_failed');
  } finally {
    await fileIo.close(file);
  }
}
