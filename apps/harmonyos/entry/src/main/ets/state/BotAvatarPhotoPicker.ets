import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import {
  BOT_AVATAR_MAX_SOURCE_BYTES,
  BOT_AVATAR_TARGET_PX,
  BotAvatarEncodeSurface,
  BotAvatarEncodedCandidate,
  BotAvatarPhotoErrorKind,
  BotAvatarUploadMime,
  EncodedBotAvatar,
  computeAvatarDecodePlan,
  computeCenterSquareCrop,
  encodeSquareBotAvatar,
  parseExifOrientation,
} from '../components/BotAvatarPhoto';

export class BotAvatarPhotoError extends Error {
  readonly kind: BotAvatarPhotoErrorKind;

  constructor(kind: BotAvatarPhotoErrorKind) {
    super(kind === 'too_large'
      ? 'This picture is too large to send, even scaled down.'
      : "This picture can't be read.");
    this.kind = kind;
  }
}

async function readExifOrientation(source: image.ImageSource, mimeType: string): Promise<number> {
  if (!['image/jpeg', 'image/png', 'image/heif', 'image/heic', 'image/webp', 'image/x-adobe-dng'].includes(mimeType)) {
    return 1;
  }
  try {
    const raw = await source.getImageProperty(image.PropertyKey.ORIENTATION);
    return parseExifOrientation(raw);
  } catch {
    return 1;
  }
}

async function createSquarePixelMap(
  source: image.ImageSource,
  srcSize: image.Size,
  orientation: number,
  targetPx: number,
): Promise<image.PixelMap> {
  const plan = computeAvatarDecodePlan(srcSize.width, srcSize.height, orientation, targetPx);
  const pixels = await source.createPixelMap({
    desiredSize: { width: plan.decodeWidth, height: plan.decodeHeight },
    desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
    desiredDynamicRange: image.DecodingDynamicRange.SDR,
    editable: true,
  });
  try {
    if (orientation === 2 || orientation === 5 || orientation === 7) {
      await pixels.flip(true, false);
    } else if (orientation === 4) {
      await pixels.flip(false, true);
    }
    if (orientation === 3) {
      await pixels.rotate(180);
    } else if (orientation === 6 || orientation === 7) {
      await pixels.rotate(90);
    } else if (orientation === 5 || orientation === 8) {
      await pixels.rotate(270);
    }
    const orientedInfo = await pixels.getImageInfo();
    const crop = computeCenterSquareCrop(orientedInfo.size.width, orientedInfo.size.height);
    if (crop.side !== orientedInfo.size.width || crop.side !== orientedInfo.size.height) {
      await pixels.crop({
        x: crop.x,
        y: crop.y,
        size: { width: crop.side, height: crop.side },
      });
    }
    if (crop.side !== targetPx) {
      const factor = targetPx / crop.side;
      await pixels.scale(factor, factor);
    }
    return pixels;
  } catch (error) {
    await pixels.release();
    throw error as Error;
  }
}

async function pixelMapHasTransparency(pixels: image.PixelMap): Promise<boolean> {
  const info = await pixels.getImageInfo();
  if (info.alphaType === image.AlphaType.OPAQUE) {
    return false;
  }
  const buffer = new ArrayBuffer(pixels.getPixelBytesNumber());
  await pixels.readPixelsToBuffer(buffer);
  const bytes = new Uint8Array(buffer);
  const stride = pixels.getBytesNumberPerRow();
  for (let row = 0; row < info.size.height; row++) {
    for (let col = 0; col < info.size.width; col++) {
      if (bytes[row * stride + col * 4 + 3] < 255) {
        return true;
      }
    }
  }
  return false;
}

class ImageSourceAvatarSurface implements BotAvatarEncodeSurface {
  private readonly source: image.ImageSource;
  private readonly srcSize: image.Size;
  private readonly orientation: number;
  private readonly cache: Map<number, image.PixelMap> = new Map<number, image.PixelMap>();
  private readonly base64Helper: util.Base64Helper = new util.Base64Helper();
  private transparent: boolean | null = null;

  constructor(source: image.ImageSource, srcSize: image.Size, orientation: number) {
    this.source = source;
    this.srcSize = srcSize;
    this.orientation = orientation;
  }

  private async square(size: number): Promise<image.PixelMap> {
    const cached = this.cache.get(size);
    if (cached !== undefined) return cached;
    const created = await createSquarePixelMap(this.source, this.srcSize, this.orientation, size);
    this.cache.set(size, created);
    return created;
  }

  async hasTransparency(): Promise<boolean> {
    if (this.transparent === null) {
      const primary = await this.square(BOT_AVATAR_TARGET_PX);
      this.transparent = await pixelMapHasTransparency(primary);
    }
    return this.transparent;
  }

  async encode(
    size: number,
    mimeType: BotAvatarUploadMime,
    quality?: number,
  ): Promise<BotAvatarEncodedCandidate | null> {
    const pixels = await this.square(size);
    const packer = image.createImagePacker();
    try {
      const packed = await packer.packToData(pixels, {
        format: mimeType,
        quality: quality ?? 100,
        needsPackProperties: false,
      });
      const bytes = new Uint8Array(packed);
      if (bytes.length === 0) return null;
      const base64 = this.base64Helper.encodeToStringSync(bytes);
      return { bytes, base64 };
    } catch {
      return null;
    } finally {
      await packer.release();
    }
  }

  async releaseAll(): Promise<void> {
    const maps: image.PixelMap[] = Array.from(this.cache.values());
    this.cache.clear();
    for (let i = 0; i < maps.length; i++) {
      try {
        await maps[i].release();
      } catch {
        // Ignore cleanup errors on already-released pixel maps.
      }
    }
  }
}

/** Reads a picked photo URI, rotates upright per EXIF, center-crops square at 160 px, and compresses <= 64 KiB. */
export async function prepareBotAvatarPhoto(uri: string): Promise<EncodedBotAvatar> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const fileSize = (await fileIo.stat(file.fd)).size;
    if (fileSize <= 0) {
      throw new BotAvatarPhotoError('unreadable');
    }
    if (fileSize > BOT_AVATAR_MAX_SOURCE_BYTES) {
      throw new BotAvatarPhotoError('too_large');
    }
    const source = image.createImageSource(file.fd);
    try {
      const info = await source.getImageInfo(0);
      if (info.size.width <= 0 || info.size.height <= 0) {
        throw new BotAvatarPhotoError('unreadable');
      }
      const orientation = await readExifOrientation(source, info.mimeType);
      const surface = new ImageSourceAvatarSurface(source, info.size, orientation);
      try {
        const encoded = await encodeSquareBotAvatar(surface);
        if (encoded === null) {
          throw new BotAvatarPhotoError('too_large');
        }
        return encoded;
      } finally {
        await surface.releaseAll();
      }
    } finally {
      await source.release();
    }
  } catch (error) {
    if (error instanceof BotAvatarPhotoError) {
      throw error;
    }
    throw new BotAvatarPhotoError('unreadable');
  } finally {
    await fileIo.close(file);
  }
}
