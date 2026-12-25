// Which waiting requests have their command in sight in the thread, so that the buttons at the bottom of
// the session need not open it first. A card that cannot tell, is folded, or is gone counts as out of sight.

import type { ThreadEntry } from './DomainModels';
import type { SettingsChangeItem } from './ThreadRequestModels';
import { entryCommandText, permissionOpenKey } from './PermissionTarget';

/** More than this part of the command (or viewport for tall cards) has to be on the screen. */
const MOST_OF_IT: number = 0.5;
/** Viewport floor (vp): blocks keyboard peeks while keeping split-screen and short threads approvable. */
export const SIGHT_MIN_VIEWPORT_HEIGHT: number = 160;
/**
 * The visible-area ratios at which a card reports, for `onVisibleAreaChange`.
 * Includes fine steps near 0 so tall cards (2x–25x viewport height) still cross a threshold when
 * filling more than half of the screen.
 */
export const SIGHT_STEPS: number[] = [
  0, 0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.55, 0.75, 1,
];

const reporting: Set<TargetSight> = new Set<TargetSight>();
const listeners: Set<() => void> = new Set<() => void>();
let currentViewportHeight: number = 0;
let currentViewportOwner: number | undefined = undefined;
let nextViewportOwnerId: number = 1;

/** Allocates a unique viewport owner id so an old page disappearing cannot zero a newer page's height. */
export function allocTargetSightViewportOwner(): number {
  return nextViewportOwnerId++;
}

/** Subscribes to visibility changes across cards reporting via `TargetSight`. */
export function onTargetSightChange(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => { listeners.delete(listener); };
}

function notifyTargetSight(): void {
  listeners.forEach((fn: () => void): void => { fn(); });
}

/**
 * Effective visible fraction of a card: visible height divided by the smaller of card height and
 * viewport height (clamped to [0, 1]). Short cards (<= viewport) behave identically to
 * visibleHeight / cardHeight; tall cards (> viewport) count as in sight once they cover more than
 * half of the visible screen height.
 */
export function sightVisiblePart(visibleHeight: number, cardHeight: number, viewportHeight: number): number {
  if (!Number.isFinite(visibleHeight) || visibleHeight <= 0 || !Number.isFinite(cardHeight) || cardHeight <= 0) {
    return 0;
  }
  const effectiveViewport = Number.isFinite(viewportHeight) && viewportHeight > 0
    ? Math.max(SIGHT_MIN_VIEWPORT_HEIGHT, viewportHeight)
    : cardHeight;
  const denom = Math.min(cardHeight, effectiveViewport);
  if (denom <= 0) return 0;
  return Math.min(1, visibleHeight / denom);
}

/**
 * Converts an ArkUI `onVisibleAreaChange` ratio (visible / card) into an effective sight part
 * using the card's laid-out height and the active thread viewport height.
 */
export function sightRatioToPart(ratio: number, cardHeight: number, viewportHeight: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  if (!Number.isFinite(cardHeight) || cardHeight <= 0 || !Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return Math.min(1, ratio);
  }
  return sightVisiblePart(ratio * cardHeight, cardHeight, viewportHeight);
}

/** Records the current thread viewport height (in vp) and re-evaluates all reporting cards. */
export function setTargetSightViewportHeight(height: number, owner?: number): void {
  const next = Number.isFinite(height) && height > 0 ? height : 0;
  if (next === 0) {
    if (owner !== undefined && currentViewportOwner !== owner) {
      return;
    }
    currentViewportOwner = undefined;
  } else {
    currentViewportOwner = owner;
  }
  if (next === currentViewportHeight) return;
  currentViewportHeight = next;
  let changed = false;
  reporting.forEach((sight: TargetSight): void => {
    if (sight.refreshViewport()) changed = true;
  });
  if (changed) notifyTargetSight();
}

export function targetSightViewportHeight(): number {
  return currentViewportHeight;
}

/** Held by one card, which reports how much of its command is on the screen and whether it is shown whole. */
export class TargetSight {
  key: string = '';
  rawRatio: number = 0;
  cardHeight: number = 0;
  part: number = 0;
  whole: boolean = false;

  private isSeen(): boolean {
    return this.key.length > 0 && this.whole && this.part > MOST_OF_IT;
  }

  /**
   * Records the visible fraction of `key`. When `whole` is false (folded/truncated), it counts
   * as not seen. When `cardHeight` (or prior `setCardHeight`) and a viewport height are known,
   * `ratio` is scaled by `cardHeight / min(cardHeight, viewportHeight)`.
   */
  report(
    key: string,
    ratio: number,
    whole: boolean,
    cardHeight?: number,
    viewportHeight?: number,
  ): void {
    const prevKey = this.key;
    const prevSeen = this.isSeen();
    if (cardHeight !== undefined) {
      this.cardHeight = Number.isFinite(cardHeight) && cardHeight > 0 ? cardHeight : 0;
    }
    const vh = viewportHeight !== undefined ? viewportHeight : currentViewportHeight;
    this.key = key;
    this.rawRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 0;
    this.part = sightRatioToPart(this.rawRatio, this.cardHeight, vh);
    this.whole = whole;
    reporting.add(this);
    const nextSeen = this.isSeen();
    if (prevSeen !== nextSeen || (nextSeen && prevKey !== key)) {
      notifyTargetSight();
    }
  }

  /** Updates the laid-out height of this card (from `onAreaChange`) and re-evaluates visibility. */
  setCardHeight(height: number): void {
    const nextHeight = Number.isFinite(height) && height > 0 ? height : 0;
    if (nextHeight === this.cardHeight) return;
    const prevSeen = this.isSeen();
    this.cardHeight = nextHeight;
    if (this.key.length > 0) {
      this.part = sightRatioToPart(this.rawRatio, this.cardHeight, currentViewportHeight);
      if (prevSeen !== this.isSeen()) {
        notifyTargetSight();
      }
    }
  }

  /** Re-evaluates visibility after the thread viewport height changes; returns true if seen state flipped. */
  refreshViewport(): boolean {
    const prevSeen = this.isSeen();
    this.part = sightRatioToPart(this.rawRatio, this.cardHeight, currentViewportHeight);
    return prevSeen !== this.isSeen();
  }

  /**
   * Re-reports immediately when expanded/collapsed or when the card's content changes,
   * without waiting for the next scroll. Changing `key` resets visibility until the new content is reported.
   */
  sync(key: string, whole: boolean): void {
    const prevSeen = this.isSeen();
    if (this.key !== key) {
      this.key = key;
      this.rawRatio = 0;
      this.part = 0;
      this.whole = false;
      if (prevSeen) notifyTargetSight();
      return;
    }
    this.whole = whole;
    reporting.add(this);
    if (prevSeen !== this.isSeen()) {
      notifyTargetSight();
    }
  }

  forget(): void {
    const prevSeen = this.isSeen();
    reporting.delete(this);
    this.rawRatio = 0;
    this.part = 0;
    this.whole = false;
    if (prevSeen) notifyTargetSight();
  }
}

/** Names the command of a request by its text as well, so that other content is not taken for seen. */
export function targetSightKey(entry: ThreadEntry | undefined): string {
  if (entry === undefined) return '';
  if (entry.permission !== undefined) return permissionOpenKey(entry.permission);
  const command = entryCommandText(entry);
  if (command.length > 0) {
    const id = entry.sshExec?.id ?? entry.projectHooks?.id ?? entry.mcpChange?.id ?? entry.projectMcp?.id ?? entry.id;
    return `${id}\n${command}`;
  }
  if (entry.settingsChange !== undefined) {
    const items = entry.settingsChange.items
      .map((it: SettingsChangeItem): string => `${it.id}:${it.to.text}`)
      .join('\n');
    return `settings:${entry.settingsChange.id}\n${items}`;
  }
  if (entry.botChange !== undefined) {
    const bc = entry.botChange;
    return `bot_change:${bc.id}\n${bc.action}\n${bc.bot.name}\n${bc.bot.description}`;
  }
  if (entry.memoryWrite !== undefined) {
    const mw = entry.memoryWrite;
    return `memory:${mw.id}\n${mw.action}\n${mw.draft?.title ?? mw.title}\n${mw.draft?.body ?? ''}`;
  }
  return '';
}

export function targetInSight(key: string): boolean {
  if (key.length === 0) return false;
  let seen = false;
  reporting.forEach((sight: TargetSight): void => {
    if (sight.key === key && sight.whole && sight.part > MOST_OF_IT) seen = true;
  });
  return seen;
}
