// Pure sizing, EXIF orientation, format validation, and compression ladder for Bot photo avatars.
// Kept free of @kit.* imports so it runs both in Node unit tests and ArkTS.

export interface BotAvatarCropRef {
  x: number;
  y: number;
  scale: number;
}

export interface BotAvatarRef {
  kind: string;
  file?: string;
  crop?: BotAvatarCropRef;
}

export type BotAvatarUploadMime = 'image/webp' | 'image/png' | 'image/jpeg';

/** Target square edge length in pixels, matching desktop BOT_AVATAR_TARGET_PX. */
export const BOT_AVATAR_TARGET_PX = 160;
/** Maximum raw image bytes accepted by bots.uploadAvatar (BOT_AVATAR_MAX_BYTES). */
export const BOT_AVATAR_MAX_BYTES = 64 * 1024;
/** Maximum Base64 character count accepted by bots.uploadAvatar validator. */
export const BOT_AVATAR_MAX_BASE64_CHARS = 120_000;
/** Upper bound on raw source photo size before decoding. */
export const BOT_AVATAR_MAX_SOURCE_BYTES = 20 * 1024 * 1024;

export const BOT_AVATAR_PNG_SIZES: readonly number[] = [BOT_AVATAR_TARGET_PX, 128, 96, 64];
const BOT_AVATAR_WEBP_QUALITIES: readonly number[] = [85, 65];
const BOT_AVATAR_JPEG_QUALITIES: readonly number[] = [75, 50];
const BOT_AVATAR_JPEG_FALLBACK_SIZES: readonly number[] = [128, 96, 64];
const MAX_DECODE_SIDE_PX = 4096;

export interface AvatarDecodePlan {
  displayWidth: number;
  displayHeight: number;
  decodeWidth: number;
  decodeHeight: number;
}

export interface AvatarSquareCrop {
  x: number;
  y: number;
  side: number;
}

export interface BotAvatarEncodedCandidate {
  bytes: Uint8Array;
  base64: string;
}

export interface EncodedBotAvatar {
  mimeType: BotAvatarUploadMime;
  bytes: Uint8Array;
  dataBase64: string;
}

export interface BotAvatarEncodeSurface {
  hasTransparency(): Promise<boolean>;
  encode(size: number, mimeType: BotAvatarUploadMime, quality?: number): Promise<BotAvatarEncodedCandidate | null>;
}

/** Parses HarmonyOS EXIF orientation property strings or numeric values (1..8). */
export function parseExifOrientation(raw: string): number {
  const names: string[] = [
    'Top-left',
    'Top-right',
    'Bottom-right',
    'Bottom-left',
    'Left-top',
    'Right-top',
    'Right-bottom',
    'Left-bottom',
  ];
  const named = names.indexOf(raw);
  if (named >= 0) return named + 1;
  const numeric = Number(raw);
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 8 ? numeric : 1;
}

/**
 * Computes upright display dimensions and bounded decode dimensions so the shorter side stays at
 * least `targetPx` before center-square cropping, even for 4000x3000 portrait EXIF photos.
 */
export function computeAvatarDecodePlan(
  width: number,
  height: number,
  orientation: number,
  targetPx: number = BOT_AVATAR_TARGET_PX,
): AvatarDecodePlan {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const rotated = orientation >= 5 && orientation <= 8;
  const displayWidth = rotated ? safeH : safeW;
  const displayHeight = rotated ? safeW : safeH;
  const longest = Math.max(safeW, safeH);
  const shortest = Math.max(1, Math.min(safeW, safeH));
  const wantedLongest = Math.ceil((targetPx * longest) / shortest);
  const cappedLongest = Math.min(longest, Math.max(targetPx, Math.min(wantedLongest, MAX_DECODE_SIDE_PX)));
  const scale = Math.min(1, cappedLongest / longest);
  return {
    displayWidth,
    displayHeight,
    decodeWidth: Math.max(1, Math.round(safeW * scale)),
    decodeHeight: Math.max(1, Math.round(safeH * scale)),
  };
}

/** Computes the centered square crop region inside an oriented image. */
export function computeCenterSquareCrop(width: number, height: number): AvatarSquareCrop {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const side = Math.min(safeW, safeH);
  return {
    x: Math.floor((safeW - side) / 2),
    y: Math.floor((safeH - side) / 2),
    side,
  };
}

/** Sniffs real Bot avatar MIME type from leading magic bytes. */
export function sniffBotAvatarMime(bytes: Uint8Array): BotAvatarUploadMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

function base64DecodedLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : (base64.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** Hard gate before sending bots.uploadAvatar: checks MIME whitelist, raw byte limit, and Base64 length. */
export function isBotAvatarPayloadWithinLimits(
  mimeType: string,
  dataBase64: string,
  maxBytes: number = BOT_AVATAR_MAX_BYTES,
  maxBase64Chars: number = BOT_AVATAR_MAX_BASE64_CHARS,
): boolean {
  if (mimeType !== 'image/webp' && mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
    return false;
  }
  if (dataBase64.length === 0 || dataBase64.length > maxBase64Chars) {
    return false;
  }
  const byteLen = base64DecodedLength(dataBase64);
  return byteLen > 0 && byteLen <= maxBytes;
}

/**
 * Picks an encoded square Bot avatar within both limits, matching desktop `encodeSquareAvatar`.
 * Transparent images stay on alpha-capable formats (WebP or PNG) and never flatten to JPEG.
 */
export async function encodeSquareBotAvatar(
  surface: BotAvatarEncodeSurface,
  maxBytes: number = BOT_AVATAR_MAX_BYTES,
  maxBase64Chars: number = BOT_AVATAR_MAX_BASE64_CHARS,
): Promise<EncodedBotAvatar | null> {
  const tryEncode = async (
    size: number,
    mimeType: BotAvatarUploadMime,
    quality?: number,
  ): Promise<EncodedBotAvatar | null> => {
    let candidate: BotAvatarEncodedCandidate | null = null;
    try {
      candidate = await surface.encode(size, mimeType, quality);
    } catch {
      return null;
    }
    if (candidate === null) return null;
    if (candidate.bytes.length === 0 || candidate.bytes.length > maxBytes) return null;
    if (candidate.base64.length === 0 || candidate.base64.length > maxBase64Chars) return null;
    if (sniffBotAvatarMime(candidate.bytes) !== mimeType) return null;
    return { mimeType, bytes: candidate.bytes, dataBase64: candidate.base64 };
  };

  for (let i = 0; i < BOT_AVATAR_WEBP_QUALITIES.length; i++) {
    const encoded = await tryEncode(BOT_AVATAR_TARGET_PX, 'image/webp', BOT_AVATAR_WEBP_QUALITIES[i]);
    if (encoded !== null) return encoded;
  }

  if (await surface.hasTransparency()) {
    for (let i = 0; i < BOT_AVATAR_PNG_SIZES.length; i++) {
      const encoded = await tryEncode(BOT_AVATAR_PNG_SIZES[i], 'image/png', 100);
      if (encoded !== null) return encoded;
    }
    return null;
  }

  for (let i = 0; i < BOT_AVATAR_JPEG_QUALITIES.length; i++) {
    const encoded = await tryEncode(BOT_AVATAR_TARGET_PX, 'image/jpeg', BOT_AVATAR_JPEG_QUALITIES[i]);
    if (encoded !== null) return encoded;
  }
  for (let i = 0; i < BOT_AVATAR_JPEG_FALLBACK_SIZES.length; i++) {
    const encoded = await tryEncode(BOT_AVATAR_JPEG_FALLBACK_SIZES[i], 'image/jpeg', 50);
    if (encoded !== null) return encoded;
  }
  for (let i = 0; i < BOT_AVATAR_PNG_SIZES.length; i++) {
    const encoded = await tryEncode(BOT_AVATAR_PNG_SIZES[i], 'image/png', 100);
    if (encoded !== null) return encoded;
  }
  return null;
}

/** Whether tapping Done on an existing photo without re-picking should persist an updated crop. */
export function shouldSaveExistingPhotoCrop(
  initialAvatar: BotAvatarRef,
  keepsPack: boolean,
  cropX: number,
  cropY: number,
  cropScale: number,
): boolean {
  if (keepsPack || initialAvatar.kind !== 'image') return false;
  if ((initialAvatar.file ?? '').length === 0) return false;
  const origX = initialAvatar.crop?.x ?? 0;
  const origY = initialAvatar.crop?.y ?? 0;
  const origScale = initialAvatar.crop?.scale ?? 1;
  return Math.abs(cropX - origX) > 1e-4 ||
    Math.abs(cropY - origY) > 1e-4 ||
    Math.abs(cropScale - origScale) > 1e-4;
}

export type BotAvatarPhotoErrorKind = 'unreadable' | 'too_large';

export function botAvatarPhotoErrorText(kind: BotAvatarPhotoErrorKind, chinese: boolean): string {
  if (kind === 'too_large') {
    return chinese
      ? '这张图片太大，缩小后也发不了。'
      : 'This picture is too large to send, even scaled down.';
  }
  return chinese ? '读不了这张图片。' : "This picture can't be read.";
}

/** Coordinates generation-checked photo picks, single-flight upload, and unmount invalidation. */
export class BotAvatarPickerGuard {
  private seq: number = 0;
  picking: boolean = false;
  uploading: boolean = false;
  disposed: boolean = false;

  isBusy(): boolean {
    return this.picking || this.uploading;
  }

  beginPick(): number | null {
    if (this.uploading || this.disposed) return null;
    this.seq += 1;
    this.picking = true;
    return this.seq;
  }

  isPickCurrent(token: number): boolean {
    return !this.disposed && !this.uploading && token === this.seq;
  }

  acceptPick(token: number): boolean {
    if (token === this.seq) {
      this.picking = false;
    }
    return !this.disposed && !this.uploading && token === this.seq;
  }

  finishPick(token: number): void {
    if (token === this.seq) {
      this.picking = false;
    }
  }

  beginUpload(): number | null {
    if (this.uploading || this.picking || this.disposed) return null;
    this.seq += 1;
    this.uploading = true;
    return this.seq;
  }

  isUploadCurrent(token: number): boolean {
    return !this.disposed && this.uploading && token === this.seq;
  }

  finishUpload(token: number): void {
    if (token === this.seq) {
      this.uploading = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.seq += 1;
    this.picking = false;
    this.uploading = false;
  }
}
