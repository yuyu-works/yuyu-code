// Desktop-aligned periscope queue stack geometry and snippet helpers,
// ported 1:1 from Kettu for iOS ComposerQueueState.swift.

import type { QueuedMessage } from './DomainModels';

export type QueuedSnippetKind = 'text' | 'comments' | 'attachments' | 'empty';

export interface QueuedPromptSnippet {
  kind: QueuedSnippetKind;
  text: string;
  count: number;
}

export function isQueuedMessageSendable(item: QueuedMessage): boolean {
  if (item.sendable === false) return false;
  if (item.fromEnded === true) return false;
  if (item.kettu === true || item.approval === true) return false;
  return item.text.trim().length > 0 || (item.attachments !== undefined && item.attachments.length > 0);
}

export function collapseSingleLine(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function queuedPromptSnippet(item: QueuedMessage): QueuedPromptSnippet {
  if (item.commentsText !== undefined) {
    const summary = collapseSingleLine(item.commentsText);
    if (summary.length > 0) return { kind: 'text', text: summary, count: item.commentsCount ?? 0 };
    if ((item.commentsCount ?? 0) > 0) return { kind: 'comments', text: '', count: item.commentsCount ?? 0 };
  }
  const collapsed = collapseSingleLine(item.text);
  if (collapsed.length > 0) return { kind: 'text', text: collapsed, count: 0 };
  const attCount = item.attachments?.length ?? 0;
  if (attCount > 0) return { kind: 'attachments', text: '', count: attCount };
  return { kind: 'empty', text: '', count: 0 };
}

export interface QueueCardPlacement {
  offsetY: number;
  depth: number;
  horizontalInset: number;
  height: number;
  topCornerRadius: number;
  bottomCornerRadius: number;
  contentOpacity: number;
  cardOpacity: number;
  zIndex: number;
  isInteractive: boolean;
  isVisible: boolean;
}

export const QUEUE_TAB_VISIBLE_HEIGHT: number = 42;
export const QUEUE_OPEN_ROW_HEIGHT: number = 44;
export const QUEUE_OPEN_STEP_HEIGHT: number = 46;
export const QUEUE_FOLDED_PEEK_STEP: number = 6;
export const QUEUE_MAX_FOLDED_PEEKS: number = 2;
export const QUEUE_MAX_OPEN_PEEKS: number = 3;
export const QUEUE_TOP_BAR_HEIGHT: number = 26;
export const QUEUE_TOP_BAR_SPACING: number = 6;
export const QUEUE_HORIZONTAL_MARGIN: number = 14;

export function queueVisibleCapacity(keyboardFocused: boolean): number {
  return keyboardFocused ? 3 : 4;
}

export function queueMaxOffset(count: number, capacity: number): number {
  return Math.max(0, count - Math.max(1, capacity));
}

export function queueShowsTopBar(count: number, open: boolean, paused: boolean): boolean {
  return paused || (open && count > 1);
}

export function queueDeckHeight(count: number, open: boolean, capacity: number): number {
  if (count <= 0) return 0;
  if (count === 1 || !open) {
    const peeks = Math.min(QUEUE_MAX_FOLDED_PEEKS, Math.max(0, count - 1));
    return QUEUE_TAB_VISIBLE_HEIGHT + peeks * QUEUE_FOLDED_PEEK_STEP;
  }
  const shown = Math.min(count, Math.max(1, capacity));
  const extraPeeks = Math.min(QUEUE_MAX_OPEN_PEEKS, Math.max(0, count - shown));
  return QUEUE_OPEN_ROW_HEIGHT + (shown - 1) * QUEUE_OPEN_STEP_HEIGHT + extraPeeks * QUEUE_FOLDED_PEEK_STEP;
}

/** Computes continuous periscope card placement for item `index` of `count` items. */
export function queueCardPlacement(
  index: number,
  count: number,
  open: boolean,
  offset: number,
  capacity: number,
): QueueCardPlacement {
  if (count <= 0) {
    return {
      offsetY: 0, depth: 0, horizontalInset: 0, height: QUEUE_TAB_VISIBLE_HEIGHT,
      topCornerRadius: 14, bottomCornerRadius: 0, contentOpacity: 0, cardOpacity: 0,
      zIndex: 0, isInteractive: false, isVisible: false,
    };
  }
  if (count === 1 || !open) {
    const depth = index;
    const maxVisible = QUEUE_MAX_FOLDED_PEEKS;
    if (depth > maxVisible) {
      return {
        offsetY: -maxVisible * QUEUE_FOLDED_PEEK_STEP, depth, horizontalInset: maxVisible * 7,
        height: QUEUE_TAB_VISIBLE_HEIGHT, topCornerRadius: 14, bottomCornerRadius: 0,
        contentOpacity: 0, cardOpacity: 0, zIndex: count - depth, isInteractive: false, isVisible: false,
      };
    }
    return {
      offsetY: -depth * QUEUE_FOLDED_PEEK_STEP,
      depth,
      horizontalInset: depth * 7,
      height: QUEUE_TAB_VISIBLE_HEIGHT,
      topCornerRadius: 14,
      bottomCornerRadius: 0,
      contentOpacity: depth === 0 ? 1 : 0,
      cardOpacity: depth === 0 ? 1 : Math.max(0.55, 1 - depth * 0.2),
      zIndex: count - depth,
      isInteractive: depth === 0,
      isVisible: true,
    };
  }

  const rel = index - offset;
  const shown = Math.min(count, Math.max(1, capacity));
  if (rel < -0.5) {
    return {
      offsetY: 0, depth: 0, horizontalInset: 0, height: QUEUE_OPEN_ROW_HEIGHT,
      topCornerRadius: 14, bottomCornerRadius: 14, contentOpacity: 0, cardOpacity: 0,
      zIndex: count + 1, isInteractive: false, isVisible: false,
    };
  }
  if (rel < shown) {
    return {
      offsetY: -rel * QUEUE_OPEN_STEP_HEIGHT,
      depth: Math.max(0, rel),
      horizontalInset: 0,
      height: QUEUE_OPEN_ROW_HEIGHT,
      topCornerRadius: 14,
      bottomCornerRadius: 14,
      contentOpacity: 1,
      cardOpacity: 1,
      zIndex: count - index,
      isInteractive: true,
      isVisible: true,
    };
  }
  const peekDepth = rel - (shown - 1);
  if (peekDepth <= QUEUE_MAX_OPEN_PEEKS) {
    const baseTop = -(shown - 1) * QUEUE_OPEN_STEP_HEIGHT;
    return {
      offsetY: baseTop - peekDepth * QUEUE_FOLDED_PEEK_STEP,
      depth: shown - 1 + peekDepth,
      horizontalInset: peekDepth * 6,
      height: QUEUE_OPEN_ROW_HEIGHT,
      topCornerRadius: 14,
      bottomCornerRadius: 14,
      contentOpacity: 0,
      cardOpacity: Math.max(0.45, 1 - peekDepth * 0.18),
      zIndex: count - index,
      isInteractive: false,
      isVisible: true,
    };
  }
  return {
    offsetY: 0, depth: rel, horizontalInset: QUEUE_MAX_OPEN_PEEKS * 6,
    height: QUEUE_OPEN_ROW_HEIGHT, topCornerRadius: 14, bottomCornerRadius: 14,
    contentOpacity: 0, cardOpacity: 0, zIndex: 0, isInteractive: false, isVisible: false,
  };
}
