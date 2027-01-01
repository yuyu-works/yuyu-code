import { image } from '@kit.ImageKit';
import { RemoteDesktopCursorCache } from '@yuyu/kit';
import type { DecodedCursorPicture, RemoteDesktopCursorCacheOptions, RemoteDesktopCursorImage } from '@yuyu/kit';

export type DesktopCursorPicture = DecodedCursorPicture<image.PixelMap>;

async function decodeCursorPixelMap(picture: RemoteDesktopCursorImage): Promise<image.PixelMap | undefined> {
  const bytes = picture.bytes;
  const data = bytes.byteOffset === 0 && bytes.length === bytes.buffer.byteLength
    ? bytes.buffer as ArrayBuffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let source: image.ImageSource | undefined = undefined;
  try {
    source = image.createImageSource(data);
    const info = await source.getImageInfo(0);
    const expectedWidth = picture.width * picture.scale;
    const expectedHeight = picture.height * picture.scale;
    if (info.mimeType !== 'image/png' ||
      info.size.width !== expectedWidth ||
      info.size.height !== expectedHeight) {
      return undefined;
    }
    const pixels = await source.createPixelMap({
      index: 0,
      desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
      desiredDynamicRange: image.DecodingDynamicRange.SDR,
    });
    const pixelInfo = await pixels.getImageInfo();
    if (pixelInfo.size.width !== expectedWidth || pixelInfo.size.height !== expectedHeight) {
      void pixels.release().catch((): void => {});
      return undefined;
    }
    return pixels;
  } catch {
    return undefined;
  } finally {
    if (source !== undefined) void source.release().catch((): void => {});
  }
}

function releaseCursorPixelMap(pixels: image.PixelMap, published: boolean): void {
  if (!published) {
    try { void pixels.release().catch((): void => {}); } catch { /* ignore already-disposed PixelMap */ }
    return;
  }
  // Defer release so ArkUI drops its native reference on the next render pass.
  setTimeout((): void => {
    try { void pixels.release().catch((): void => {}); } catch { /* ignore already-disposed PixelMap */ }
  }, 200);
}

export class DesktopCursorPictures {
  private readonly cache: RemoteDesktopCursorCache<image.PixelMap>;

  constructor(onChange?: () => void) {
    const options: RemoteDesktopCursorCacheOptions<image.PixelMap> = {
      decode: (picture: RemoteDesktopCursorImage): Promise<image.PixelMap | undefined> =>
        decodeCursorPixelMap(picture),
      release: (pixels: image.PixelMap, published: boolean): void =>
        releaseCursorPixelMap(pixels, published),
      onChange,
    };
    this.cache = new RemoteDesktopCursorCache<image.PixelMap>(options);
  }

  get enabled(): boolean {
    return this.cache.enabled;
  }

  ready(viewerId: string, supported: boolean): void {
    this.cache.ready(viewerId, supported);
  }

  add(picture: RemoteDesktopCursorImage): Promise<void> | undefined {
    return this.cache.add(picture);
  }

  select(visible: boolean, imageId?: string): DesktopCursorPicture | undefined {
    return this.cache.select(visible, imageId);
  }

  clearSelection(): void {
    this.cache.clearSelection();
  }

  current(): DesktopCursorPicture | undefined {
    return this.cache.current();
  }

  reset(): void {
    this.cache.reset();
  }
}
