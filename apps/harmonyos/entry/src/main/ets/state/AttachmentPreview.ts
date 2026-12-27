// Pure selection, image-source resolution, and swipe-step logic for full-screen preview of
// unsent composer image attachments in MediaViewerSheet.

import type { MediaItem } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DraftTile } from './AttachmentDraft';

export type DraftImageReader = (host: string, id: string, open: () => boolean) => Promise<string | undefined>;

export interface DraftImageViewerSelection {
  items: MediaItem[];
  startIndex: number;
  initialSourceKey: string;
}

export interface DraftImageViewerSyncResult {
  open: boolean;
  items: MediaItem[];
  activeSourceKey: string;
}

const SWIPE_STEP_THRESHOLD_VP: number = 48;

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves the image source for a composer draft tile in the full-screen viewer, or undefined when
 * the tile is not a previewable image (non-image files, pasted text, or failed uploads).
 * Prefers the picker's full-resolution `localUri` over the 224px `thumb` fallback.
 */
export function draftImagePreviewSource(tile: DraftTile): string | undefined {
  if (tile.error !== undefined || tile.pasted !== undefined) return undefined;
  return nonEmpty(tile.localUri) ?? nonEmpty(tile.thumb);
}

/** Whether tapping `tile` in the composer tray opens the full-screen image viewer. */
export function isPreviewableDraftImage(tile: DraftTile): boolean {
  return draftImagePreviewSource(tile) !== undefined || draftImageId(tile) !== undefined;
}

function draftImageId(tile: DraftTile): string | undefined {
  const record = tile.record;
  if (tile.error !== undefined || tile.pasted !== undefined || record?.type !== 'image' ||
    (record.mimeType && !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(record.mimeType)) ||
    (record.size != null && (record.size <= 0 || record.size > 20 * 1024 * 1024))) return undefined;
  return nonEmpty(record.id);
}

/** Converts a previewable composer draft tile into a MediaViewerSheet item. */
export function draftTileToMediaItem(tile: DraftTile): MediaItem | undefined {
  const src = draftImagePreviewSource(tile);
  const attachmentId = draftImageId(tile);
  if (src === undefined && attachmentId === undefined) return undefined;
  return {
    sourceKey: `draft:${tile.key}`,
    canonicalKey: `draft:${tile.key}`,
    sourceKind: 'carried',
    mediaKind: 'image',
    name: tile.name,
    mimeType: tile.record?.mimeType ?? undefined,
    dataUrl: src,
    thumb: nonEmpty(tile.thumb),
    attachmentId,
    size: tile.record?.size ?? undefined,
  };
}

/**
 * Filters composer draft tiles to previewable images in tray order and resolves the starting index
 * for `tappedKey`. Returns null when `tappedKey` is missing or not a previewable image.
 */
export function buildDraftImageViewerSelection(
  tiles: DraftTile[],
  tappedKey: string,
): DraftImageViewerSelection | null {
  const items: MediaItem[] = [];
  let startIndex = -1;
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const mediaItem = draftTileToMediaItem(tile);
    if (mediaItem === undefined) continue;
    if (tile.key === tappedKey) startIndex = items.length;
    items.push(mediaItem);
  }
  if (startIndex < 0 || items.length === 0) return null;
  return {
    items,
    startIndex,
    initialSourceKey: items[startIndex].sourceKey,
  };
}

/**
 * Reconciles an open composer image viewer against updated draft tiles.
 * Keeps the viewer open when the currently viewed image is still previewable (for example when
 * an uploading image finishes), pruning any removed or failed sibling tiles. Closes the viewer
 * if the active image was removed, failed, expired, or replaced, or if no previewable images remain.
 */
export function reconcileDraftImageViewer(
  tiles: DraftTile[],
  activeSourceKey: string,
): DraftImageViewerSyncResult {
  const items: MediaItem[] = [];
  let activeFound = false;
  for (let i = 0; i < tiles.length; i++) {
    const mediaItem = draftTileToMediaItem(tiles[i]);
    if (mediaItem === undefined) continue;
    if (mediaItem.sourceKey === activeSourceKey) activeFound = true;
    items.push(mediaItem);
  }
  if (!activeFound || items.length === 0) {
    return { open: false, items: [], activeSourceKey: '' };
  }
  return { open: true, items, activeSourceKey };
}

/**
 * Converts a completed unzoomed drag offset into a pager step: +1 for swiping left (next),
 * -1 for swiping right (previous), or 0 when the gesture is too short or predominantly vertical.
 */
export function resolveMediaSwipeDelta(offsetX: number, offsetY: number): number {
  const absX = Math.abs(offsetX);
  const absY = Math.abs(offsetY);
  if (absX < SWIPE_STEP_THRESHOLD_VP || absX <= absY) return 0;
  return offsetX < 0 ? 1 : -1;
}
