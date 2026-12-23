// The pictures projects have for icons, read off the main thread from the small copies computers send.

import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { PROJECT_ICON_IMAGE_MAX_PX, parseProjectIconImage } from '@yuyu/kit';
import type { ProjectIconImageData } from '@yuyu/kit';

const MAX_PICTURES: number = 64;
/** An SVG has no pixels of its own, so it is drawn large enough for the biggest tile. */
const SVG_EDGE_PX: number = 128;

/** Each picture by its data URL, oldest first. One that cannot be read stays as undefined, so no list retries it. */
const pictures: Map<string, image.PixelMap | undefined> = new Map<string, image.PixelMap | undefined>();
const reading: Map<string, Promise<image.PixelMap | undefined>> = new Map<string, Promise<image.PixelMap | undefined>>();

async function read(data: ProjectIconImageData): Promise<image.PixelMap | undefined> {
  const bytes = await new util.Base64Helper().decode(data.base64);
  const source = image.createImageSource(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  try {
    const size = (await source.getImageInfo()).size;
    if (size.width < 1 || size.height < 1) return undefined;
    if (data.mimeType !== 'image/svg+xml') {
      if (size.width > PROJECT_ICON_IMAGE_MAX_PX || size.height > PROJECT_ICON_IMAGE_MAX_PX) return undefined;
      return await source.createPixelMap();
    }
    const scale = SVG_EDGE_PX / Math.max(size.width, size.height);
    return await source.createPixelMap({
      desiredSize: {
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
      },
    });
  } finally {
    await source.release();
  }
}

async function readAndKeep(dataUrl: string, data: ProjectIconImageData): Promise<image.PixelMap | undefined> {
  let picture: image.PixelMap | undefined = undefined;
  try {
    picture = await read(data);
  } catch {
    // A damaged picture shows the folder.
  }
  reading.delete(dataUrl);
  pictures.set(dataUrl, picture);
  // A dropped picture may still be on screen, so it is left to the garbage collector.
  if (pictures.size > MAX_PICTURES) pictures.delete(Array.from(pictures.keys())[0]);
  return picture;
}

/** The picture when it has been read already. */
export function projectPicture(dataUrl: string): image.PixelMap | undefined {
  return pictures.get(dataUrl);
}

/** Reads a picture once, however many rows ask for it; undefined when it cannot be shown. */
export function loadProjectPicture(dataUrl: string): Promise<image.PixelMap | undefined> {
  if (pictures.has(dataUrl)) return Promise.resolve(pictures.get(dataUrl));
  const current = reading.get(dataUrl);
  if (current !== undefined) return current;
  const data = parseProjectIconImage(dataUrl);
  if (data === undefined) return Promise.resolve(undefined);
  const next = readAndKeep(dataUrl, data);
  reading.set(dataUrl, next);
  return next;
}
