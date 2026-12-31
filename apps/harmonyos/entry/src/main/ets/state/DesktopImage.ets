import { bundleManager } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { imageInfo, isForeignShareUri, MAX_IMAGE_BYTES, MAX_PIXELS } from '@yuyu/kit';
import { parseExifOrientation } from '../components/BotAvatarPhoto';
import type { DesktopImageData } from './DesktopClipboardImage';

const PNG = 'image/png';
const JPEG = 'image/jpeg';
const IMAGE_TYPES: string[] = [PNG, JPEG, 'image/heif', 'image/heic', 'image/webp', 'image/gif',
  'image/bmp', 'image/x-adobe-dng', 'image/avif', 'image/tiff', 'image/heif-sequence', 'image/heic-sequence',
  'image/apng', 'image/vnd.wap.wbmp'];

type Active = () => boolean;
type ImageRead = DesktopImageData | 'large' | undefined;

function boundedSize(size: image.Size): image.Size {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width <= 0 || size.height <= 0) {
    throw new Error('Invalid clipboard image size');
  }
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (size.width * size.height)));
  const width = Math.max(1, Math.min(MAX_PIXELS, Math.floor(size.width * scale)));
  return { width, height: Math.max(1, Math.min(Math.floor(MAX_PIXELS / width), Math.floor(size.height * scale))) };
}

async function orientation(source: image.ImageSource): Promise<number> {
  try {
    return parseExifOrientation(await source.getImageProperty(image.PropertyKey.ORIENTATION));
  } catch {
    return 1;
  }
}

async function firstFrame(source: image.ImageSource, size: image.Size, direction: number,
  active: Active): Promise<image.PixelMap> {
  const pixels = await source.createPixelMap({
    index: 0, desiredSize: boundedSize(size), desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
    desiredDynamicRange: image.DecodingDynamicRange.SDR, editable: direction !== 1,
  });
  try {
    if (!active()) return pixels;
    if (direction === 2 || direction === 5 || direction === 7) await pixels.flip(true, false);
    if (direction === 4) await pixels.flip(false, true);
    if (direction === 3) await pixels.rotate(180);
    if (direction === 6 || direction === 7) await pixels.rotate(90);
    if (direction === 5 || direction === 8) await pixels.rotate(270);
    return pixels;
  } catch (error) {
    await pixels.release();
    throw error as Error;
  }
}

function checked(bytes: Uint8Array): ImageRead {
  const info = imageInfo(bytes);
  if (info === 'large') return 'large';
  if (!info) return undefined;
  return { mime: info.mime, width: info.width, height: info.height, bytes };
}

async function encode(pixels: image.PixelMap, mime: string, active: Active): Promise<ImageRead> {
  if (!active()) return undefined;
  const packer = image.createImagePacker();
  try {
    const buffer = await packer.packToData(pixels, {
      format: mime, quality: mime === PNG ? 100 : 90, needsPackProperties: false, bufferSize: MAX_IMAGE_BYTES + 1,
    });
    return active() ? checked(new Uint8Array(buffer)) : undefined;
  } catch (error) {
    const code = (error as BusinessError).code;
    if (code === 62980106 || code === 62980120) return 'large';
    throw error as Error;
  } finally {
    await packer.release();
  }
}

async function fromPixels(pixels: image.PixelMap, active: Active): Promise<ImageRead> {
  let originalOwned = true;
  try {
    if (!active()) return undefined;
    const info = await pixels.getImageInfo();
    if (!active()) return undefined;
    const size = boundedSize(info.size);
    if (size.width === info.size.width && size.height === info.size.height) {
      return await encode(pixels, info.mimeType === PNG ? PNG : JPEG, active);
    }
    // A PixelMap from the pasteboard may be read-only.
    const scaled = await pixels.createScaledPixelMap(size.width / info.size.width, size.height / info.size.height);
    try {
      originalOwned = false;
      await pixels.release();
      return await encode(scaled, JPEG, active);
    } finally {
      await scaled.release();
    }
  } finally {
    if (originalOwned) await pixels.release();
  }
}

async function original(fd: number, size: number, active: Active): Promise<Uint8Array | undefined> {
  // ImageSource can seek the descriptor while inspecting its metadata.
  fileIo.lseek(fd, 0, fileIo.WhenceType.SEEK_SET);
  const bytes = new Uint8Array(size);
  const chunk = new ArrayBuffer(Math.min(size, 64 * 1024));
  let offset = 0;
  while (offset < size && active()) {
    const n = await fileIo.read(fd, chunk, { length: Math.min(chunk.byteLength, size - offset) });
    if (!n) return undefined;
    bytes.set(new Uint8Array(chunk, 0, n), offset);
    offset += n;
  }
  if (!active() || await fileIo.read(fd, new ArrayBuffer(1)) !== 0) return undefined;
  return bytes;
}

// Some decoders only recognize the default PNG image, even in an animation.
function animatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = view.getUint32(at + 4);
    if (type === 0x6163544c) return true; // acTL
    if (type === 0x49444154) return false; // IDAT
  }
  return false;
}

async function fromSource(source: image.ImageSource, input: number | ArrayBuffer, length: number,
  active: Active): Promise<ImageRead> {
  try {
    const info = await source.getImageInfo(0);
    if (!active() || !IMAGE_TYPES.includes(info.mimeType)) return undefined;
    const direction = await orientation(source);
    if (!active()) return undefined;
    if (direction === 1 && (info.mimeType === PNG || info.mimeType === JPEG) &&
        info.size.width * info.size.height <= MAX_PIXELS && await source.getFrameCount() === 1) {
      if (!active()) return undefined;
      if (length > MAX_IMAGE_BYTES) return 'large';
      const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : await original(input, length, active);
      if (!bytes || !active()) return undefined;
      const result = checked(bytes);
      if (!result || result === 'large') return result;
      if (result.mime !== info.mimeType || result.width !== info.size.width || result.height !== info.size.height) {
        return undefined;
      }
      if (result.mime !== PNG || !animatedPng(bytes)) return result;
    }
    if (!active()) return undefined;
    const pixels = await firstFrame(source, info.size, direction, active);
    try {
      return await encode(pixels, JPEG, active);
    } finally {
      await pixels.release();
    }
  } finally {
    await source.release();
  }
}

async function fromUri(uri: string, active: Active): Promise<ImageRead> {
  const self = await bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
  if (!active() || !self.name || !isForeignShareUri(uri, self.name)) return undefined;
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (!active() || !Number.isSafeInteger(size) || size <= 0) return undefined;
    return await fromSource(image.createImageSource(file.fd), file.fd, size, active);
  } finally {
    await fileIo.close(file);
  }
}

// The caller owns the temporary paste grant. Never read the pasteboard again here.
export async function readDesktopImage(data: pasteboard.PasteData, active: Active): Promise<ImageRead> {
  if (!active() || data.getProperty().shareOption !== pasteboard.ShareOption.CROSSDEVICE ||
      (data.hasType(pasteboard.MIMETYPE_TEXT_PLAIN) && data.getPrimaryText())) return undefined;
  // Alternate representations on the same record are only available through getData.
  let address: pasteboard.PasteDataRecord | undefined;
  let bitmap: pasteboard.PasteDataRecord | undefined;
  const count = data.getRecordCount();
  for (let i = 0; i < count && active(); i++) {
    const record = data.getRecord(i);
    if (!address && record.getValidTypes([pasteboard.MIMETYPE_TEXT_URI]).length) address = record;
    if (!bitmap && record.getValidTypes([pasteboard.MIMETYPE_PIXELMAP]).length) bitmap = record;
    const types = record.getValidTypes(IMAGE_TYPES);
    if (!types.length) continue;
    try {
      const value = await record.getData(types[0]);
      if (!active()) return undefined;
      if (value instanceof ArrayBuffer && value.byteLength > 0) {
        const picture = await fromSource(image.createImageSource(value), value, value.byteLength, active);
        if (picture) return picture;
      }
    } catch {
      // A missing delayed representation can still have a usable URI or PixelMap.
    }
  }
  if (!active()) return undefined;
  try {
    const uri = address ? await address.getData(pasteboard.MIMETYPE_TEXT_URI) :
      (data.hasType(pasteboard.MIMETYPE_TEXT_URI) ? data.getPrimaryUri() : '');
    if (typeof uri === 'string' && uri && active()) {
      const picture = await fromUri(uri, active);
      if (picture) return picture;
    }
  } catch {
    // An unavailable original URI can still have a pasteable PixelMap.
  }
  if (!active()) return undefined;
  if (bitmap) {
    const value = await bitmap.getData(pasteboard.MIMETYPE_PIXELMAP);
    return fromPixels(value as image.PixelMap, active);
  }
  return data.hasType(pasteboard.MIMETYPE_PIXELMAP) ? fromPixels(data.getPrimaryPixelMap(), active) : undefined;
}

export async function writeDesktopImage(bytes: Uint8Array, active: Active, written?: () => void): Promise<void> {
  if (!active()) return;
  const info = imageInfo(bytes);
  if (!info || info === 'large') throw new Error('Invalid clipboard image');
  const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer :
    bytes.slice().buffer;
  const source = image.createImageSource(buffer as ArrayBuffer);
  try {
    const decoded = await source.getImageInfo(0);
    if (!active()) return;
    if (decoded.mimeType !== info.mime || decoded.size.width !== info.width || decoded.size.height !== info.height) {
      throw new Error('Mismatched clipboard image');
    }
    const direction = await orientation(source);
    if (!active()) return;
    const pixels = await firstFrame(source, decoded.size, direction, active);
    try {
      if (!active()) return;
      const data = pasteboard.createData(pasteboard.MIMETYPE_PIXELMAP, pixels);
      const board = pasteboard.getSystemPasteboard();
      if (!active()) return;
      await board.setData(data);
      written?.();
    } finally {
      await pixels.release();
    }
  } finally {
    await source.release();
  }
}
