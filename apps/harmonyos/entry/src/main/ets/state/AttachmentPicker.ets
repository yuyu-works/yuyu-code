import { common } from '@kit.AbilityKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { camera, cameraPicker } from '@kit.CameraKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';

export type AttachmentSource = 'photos' | 'camera' | 'files';

export interface PreparedAttachment {
  bytes: Uint8Array;
  mimeType: string;
  thumb: string | null;
}

// Shared with YuyuKit's AttachmentLimits and ByteStreams.maxUpload.
const MAX_COUNT = 20;
const MAX_UPLOAD = 20 * 1024 * 1024;
const EMBED_BYTES = 256 * 1024;
const IMAGE_SIDE = 2000;
const IMAGE_BYTES = 3932160;
const THUMB_SIDE = 224;
const THUMB_CHARS = 256 * 1024;
const MODEL_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const TEXT_TYPES = ['application/json', 'application/xml', 'application/yaml', 'application/toml', 'application/sql'];
const cameraCaptures = new Map<string, string>();

/** The system grants access to the returned URIs. Prepare them while that grant is held. */
export async function pickAttachments(source: AttachmentSource, room: number,
  context: common.UIAbilityContext): Promise<string[]> {
  if (!Number.isFinite(room) || room < 1) {
    return [];
  }
  const count = Math.min(MAX_COUNT, Math.floor(room));
  if (source === 'photos') {
    const options = new photoAccessHelper.PhotoSelectOptions();
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
    options.maxSelectNumber = count;
    const result = await new photoAccessHelper.PhotoViewPicker().select(options);
    return result.photoUris.slice(0, count);
  }
  if (source === 'files') {
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = count;
    options.selectMode = picker.DocumentSelectMode.FILE;
    return (await new picker.DocumentViewPicker(context).select(options)).slice(0, count);
  }
  const path = context.tempDir + '/kettu-camera-' + util.generateRandomUUID() + '.jpg';
  const uri = fileUri.getUriFromPath(path);
  const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE);
  cameraCaptures.set(uri, path);
  let picked = false;
  try {
    await fileIo.close(file);
    const result = await cameraPicker.pick(context, [cameraPicker.PickerMediaType.PHOTO],
      { cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK, saveUri: uri });
    // Closing the camera returns -1, or 0 with no URI when the extension is destroyed.
    if (result.resultCode === -1 || (result.resultCode === 0 && !result.resultUri)) {
      return [];
    }
    if (result.resultCode !== 0) {
      throw new Error('Camera picker failed (' + result.resultCode + ').');
    }
    if (result.resultUri !== uri) {
      throw new Error('Camera picker returned an unexpected file.');
    }
    picked = true;
    return [uri];
  } finally {
    if (!picked) {
      await releaseCameraCapture(uri);
    }
  }
}

/** Releases a capture created here after its caller has consumed or dropped it. */
export async function releaseCameraCapture(uri: string): Promise<void> {
  const path = cameraCaptures.get(uri);
  if (path === undefined) {
    return;
  }
  try {
    await fileIo.unlink(path);
  } catch (error) {
    if ((error as BusinessError).code !== 13900002) {
      throw error as Error;
    }
  }
  cameraCaptures.delete(uri);
}

export function attachmentName(uri: string): string {
  return new fileUri.FileUri(uri).name;
}

export function isImageAttachment(uri: string, source: AttachmentSource): boolean {
  if (source !== 'files') return true;
  const name = attachmentName(uri);
  const dot = name.lastIndexOf('.');
  const typeId = dot >= 0 && dot < name.length - 1 ?
    uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(name.slice(dot).toLowerCase()) : '';
  const named = typeId ? uniformTypeDescriptor.getTypeDescriptor(typeId) : null;
  return named !== null && named.belongsTo(uniformTypeDescriptor.UniformDataType.IMAGE);
}

export async function prepareAttachment(uri: string, source: AttachmentSource): Promise<PreparedAttachment> {
  const name = attachmentName(uri);
  const dot = name.lastIndexOf('.');
  const typeId = dot >= 0 && dot < name.length - 1 ?
    uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(name.slice(dot).toLowerCase()) : '';
  const named = typeId ? uniformTypeDescriptor.getTypeDescriptor(typeId) : null;
  const isImage = isImageAttachment(uri, source);
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (isImage) {
      return await prepareImage(file.fd, size);
    }
    const bytes = await readBytes(file.fd, size, MAX_UPLOAD);
    const mimeType = fileMimeType(bytes, named?.mimeTypes[0] ?? 'application/octet-stream');
    return { bytes: bytes, mimeType: mimeType, thumb: null };
  } finally {
    await fileIo.close(file);
  }
}

/** The copy of a shared file on this device can no longer be read. */
export class SharedFileError extends Error {}

export async function prepareSharedFile(uri: string, source: AttachmentSource): Promise<PreparedAttachment> {
  try {
    return await prepareAttachment(uri, source);
  } catch (error) {
    throw new SharedFileError((error as Error).message);
  }
}

export async function readBytes(fd: number, size: number, limit: number): Promise<Uint8Array> {
  if (size > limit) {
    throw new Error('This file is too large to send.');
  }
  const bytes = new Uint8Array(size);
  const chunk = new ArrayBuffer(Math.min(size, 64 * 1024));
  let offset = 0;
  // Reads can be short, including when a picker URI is backed by a cloud provider.
  while (offset < size) {
    const length = await fileIo.read(fd, chunk, { length: Math.min(chunk.byteLength, size - offset) });
    if (length === 0) {
      throw new Error('The file changed while it was being read. Select it again.');
    }
    bytes.set(new Uint8Array(chunk, 0, length), offset);
    offset += length;
  }
  if (await fileIo.read(fd, new ArrayBuffer(1)) !== 0) {
    throw new Error('The file changed while it was being read. Select it again.');
  }
  return bytes;
}

function fileMimeType(bytes: Uint8Array, named: string): string {
  if (bytes.length > EMBED_BYTES) {
    return named || 'application/octet-stream';
  }
  const namedText = named.startsWith('text/') || TEXT_TYPES.includes(named);
  if (!bytes.includes(0)) {
    try {
      util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
      return namedText ? named : 'text/plain';
    } catch (_) {
      // A name claiming text must never make the host decode binary bytes as text.
    }
  }
  return namedText ? 'application/octet-stream' : named;
}

async function prepareImage(fd: number, size: number): Promise<PreparedAttachment> {
  const source = image.createImageSource(fd);
  try {
    const info = await source.getImageInfo(0);
    const longest = Math.max(info.size.width, info.size.height);
    if (info.size.width <= 0 || info.size.height <= 0) {
      throw new Error("This picture can't be read.");
    }
    const orientation = await imageOrientation(source, info.mimeType);
    const thumb = await thumbnail(source, info.size, orientation);
    if (longest <= IMAGE_SIDE && size <= IMAGE_BYTES && MODEL_IMAGE_TYPES.includes(info.mimeType)) {
      // ImageSource can seek its descriptor while decoding.
      fileIo.lseek(fd, 0, fileIo.WhenceType.SEEK_SET);
      return { bytes: await readBytes(fd, size, IMAGE_BYTES), mimeType: info.mimeType, thumb: thumb };
    }
    let side = Math.min(longest, IMAGE_SIDE);
    let mimeType = '';
    while (true) {
      const pixels = await orientedImage(source, info.size, side, orientation);
      try {
        if (!mimeType) {
          mimeType = await hasTransparency(pixels) ? 'image/png' : 'image/jpeg';
        }
        const bytes = await encodeImage(pixels, mimeType, 90);
        if (bytes.length <= IMAGE_BYTES) {
          return { bytes: bytes, mimeType: mimeType, thumb: thumb };
        }
        const drawn = await pixels.getImageInfo();
        side = Math.floor(Math.max(drawn.size.width, drawn.size.height) * 0.8);
        if (side < THUMB_SIDE) {
          throw new Error('This picture is too large to send, even scaled down.');
        }
      } finally {
        await pixels.release();
      }
    }
  } finally {
    await source.release();
  }
}

async function imageOrientation(source: image.ImageSource, mimeType: string): Promise<number> {
  if (!['image/jpeg', 'image/png', 'image/heif', 'image/heic', 'image/webp', 'image/x-adobe-dng'].includes(mimeType)) {
    return 1;
  }
  let value: string;
  try {
    value = await source.getImageProperty(image.PropertyKey.ORIENTATION);
  } catch {
    // Images without readable EXIF orientation are displayed in their encoded orientation.
    return 1;
  }
  const names = ['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left',
    'Left-top', 'Right-top', 'Right-bottom', 'Left-bottom'];
  const named = names.indexOf(value);
  if (named >= 0) {
    return named + 1;
  }
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 8 ? numeric : 1;
}

async function orientedImage(source: image.ImageSource, size: image.Size, side: number,
  orientation: number): Promise<image.PixelMap> {
  const scale = Math.min(1, side / Math.max(size.width, size.height));
  const pixels = await source.createPixelMap({
    desiredSize: { width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)) },
    desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
    desiredDynamicRange: image.DecodingDynamicRange.SDR,
    editable: true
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
    return pixels;
  } catch (error) {
    await pixels.release();
    throw error as Error;
  }
}

async function hasTransparency(pixels: image.PixelMap): Promise<boolean> {
  const info = await pixels.getImageInfo();
  if (info.alphaType === image.AlphaType.OPAQUE) {
    return false;
  }
  const buffer = new ArrayBuffer(pixels.getPixelBytesNumber());
  await pixels.readPixelsToBuffer(buffer);
  const bytes = new Uint8Array(buffer);
  const stride = pixels.getBytesNumberPerRow();
  for (let row = 0; row < info.size.height; row++) {
    for (let column = 0; column < info.size.width; column++) {
      if (bytes[row * stride + column * 4 + 3] < 255) {
        return true;
      }
    }
  }
  return false;
}

async function encodeImage(pixels: image.PixelMap, mimeType: string, quality: number): Promise<Uint8Array> {
  const packer = image.createImagePacker();
  try {
    return new Uint8Array(await packer.packToData(pixels, { format: mimeType, quality: quality }));
  } finally {
    await packer.release();
  }
}

async function thumbnail(source: image.ImageSource, size: image.Size, orientation: number): Promise<string> {
  const pixels = await orientedImage(source, size, THUMB_SIDE, orientation);
  try {
    const base64 = new util.Base64Helper();
    if (await hasTransparency(pixels)) {
      const png = 'data:image/png;base64,' + base64.encodeToStringSync(await encodeImage(pixels, 'image/png', 100));
      if (png.length <= THUMB_CHARS) {
        return png;
      }
    }
    const jpeg = 'data:image/jpeg;base64,' + base64.encodeToStringSync(await encodeImage(pixels, 'image/jpeg', 82));
    if (jpeg.length > THUMB_CHARS) {
      throw new Error('This picture thumbnail is too large to send.');
    }
    return jpeg;
  } finally {
    await pixels.release();
  }
}
