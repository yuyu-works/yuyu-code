import { REMOTE_DESKTOP_MODIFIERS } from './RemoteDesktopInput';
import type { RemoteDesktopModifier } from './RemoteDesktopInput';

export interface TrackpadPoint {
  x: number;
  y: number;
}

export interface TrackpadMoveResult {
  state: TrackpadViewport;
  remoteDx: number;
  remoteDy: number;
}

export interface TrackpadViewportOptions {
  cursorX?: number;
  cursorY?: number;
  zoom?: number;
  panX?: number;
  panY?: number;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function unit(value: number, fallback: number = 0.5): number {
  return clamp(finite(value, fallback), 0, 1);
}

// Cursor and viewport center are fractions of the full desktop, independent of zoom.
export class TrackpadViewport {
  readonly cursorX: number;
  readonly cursorY: number;
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;

  constructor(options: TrackpadViewportOptions = {}) {
    this.cursorX = unit(options.cursorX ?? 0.5);
    this.cursorY = unit(options.cursorY ?? 0.5);
    this.zoom = clamp(finite(options.zoom ?? 1, 1), 1, 4);
    const half = 0.5 / this.zoom;
    this.panX = clamp(finite(options.panX ?? 0.5, 0.5), half, 1 - half);
    this.panY = clamp(finite(options.panY ?? 0.5, 0.5), half, 1 - half);
  }

  static accelerateDelta(dx: number, dy: number, sensitivity: number = 1): TrackpadPoint {
    const magnitude = Math.hypot(dx, dy);
    if (!Number.isFinite(magnitude) || magnitude <= 1e-6) return { x: 0, y: 0 };
    const scale = Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 1;
    const gain = Math.min(2.85, 0.72 + 0.24 * Math.pow(magnitude, 0.55)) * scale;
    return { x: finite(dx * gain, 0), y: finite(dy * gain, 0) };
  }

  applyTrackpadDelta(
    rawDxPx: number, rawDyPx: number, surfaceWidthPx: number, surfaceHeightPx: number,
    desktopWidth: number, desktopHeight: number, sensitivity: number = 1,
  ): TrackpadMoveResult {
    const delta = TrackpadViewport.accelerateDelta(rawDxPx, rawDyPx, sensitivity);
    if (delta.x === 0 && delta.y === 0) return { state: this, remoteDx: 0, remoteDy: 0 };
    const width = Number.isFinite(surfaceWidthPx) && surfaceWidthPx > 1 ? surfaceWidthPx : 1080;
    const height = Number.isFinite(surfaceHeightPx) && surfaceHeightPx > 1 ? surfaceHeightPx : 1920;
    const dx = delta.x / width / this.zoom;
    const dy = delta.y / height / this.zoom;
    return {
      state: this.withRemoteCursor(this.cursorX + dx, this.cursorY + dy),
      remoteDx: finite(dx * Math.max(1, desktopWidth), 0),
      remoteDy: finite(dy * Math.max(1, desktopHeight), 0),
    };
  }

  withRemoteCursor(x: number, y: number, edgeFollow: boolean = true): TrackpadViewport {
    const updated = new TrackpadViewport({
      cursorX: unit(x, this.cursorX), cursorY: unit(y, this.cursorY),
      zoom: this.zoom, panX: this.panX, panY: this.panY,
    });
    return edgeFollow ? updated.withEdgeFollowPan() : updated;
  }

  withEdgeFollowPan(edgeMarginFraction: number = 0.14): TrackpadViewport {
    if (this.zoom <= 1.0001) return this;
    // Move the center only as far as needed to reveal the cursor inside the margin.
    const radius = (0.5 - clamp(finite(edgeMarginFraction, 0.14), 0, 0.45)) / this.zoom;
    const panX = clamp(this.panX, this.cursorX - radius, this.cursorX + radius);
    const panY = clamp(this.panY, this.cursorY - radius, this.cursorY + radius);
    if (panX === this.panX && panY === this.panY) return this;
    return new TrackpadViewport({ cursorX: this.cursorX, cursorY: this.cursorY, zoom: this.zoom, panX, panY });
  }

  applyPinchZoom(
    factor: number, focusX: number = 0.5, focusY: number = 0.5,
    panDeltaX: number = 0, panDeltaY: number = 0,
  ): TrackpadViewport {
    if (!Number.isFinite(factor) || factor <= 0) return this;
    const zoom = clamp(this.zoom * factor, 1, 4);
    // Keep the desktop point beneath the fingers fixed, then apply their viewport drag.
    const spanChange = 1 / this.zoom - 1 / zoom;
    return new TrackpadViewport({
      cursorX: this.cursorX, cursorY: this.cursorY, zoom,
      panX: this.panX + (unit(focusX) - 0.5) * spanChange - finite(panDeltaX, 0) / zoom,
      panY: this.panY + (unit(focusY) - 0.5) * spanChange - finite(panDeltaY, 0) / zoom,
    });
  }

  applyDirectPan(dx: number, dy: number): TrackpadViewport {
    return this.zoom <= 1.0001 ? this : this.applyPinchZoom(1, 0.5, 0.5, dx, dy);
  }

  resetZoom(): TrackpadViewport {
    return new TrackpadViewport({ cursorX: this.cursorX, cursorY: this.cursorY });
  }

  screenToDesktopNormalized(
    x: number, y: number, videoLeft: number, videoTop: number, videoWidth: number, videoHeight: number,
  ): TrackpadPoint {
    if (!Number.isFinite(videoWidth) || !Number.isFinite(videoHeight) || videoWidth <= 0 || videoHeight <= 0 ||
      !Number.isFinite(x - videoLeft) || !Number.isFinite(y - videoTop)) {
      return { x: this.cursorX, y: this.cursorY };
    }
    return {
      x: unit(this.panX + (unit((x - videoLeft) / videoWidth) - 0.5) / this.zoom),
      y: unit(this.panY + (unit((y - videoTop) / videoHeight) - 0.5) / this.zoom),
    };
  }

  // Preserve offscreen coordinates so a hidden cursor is not painted on the nearest edge.
  desktopToViewportNormalized(x: number, y: number): TrackpadPoint {
    return {
      x: 0.5 + (finite(x, 0.5) - this.panX) * this.zoom,
      y: 0.5 + (finite(y, 0.5) - this.panY) * this.zoom,
    };
  }
}

export type StickyModifierMode = 'off' | 'one-shot' | 'locked';

export class RemoteDesktopStickyModifiers {
  private readonly taps = new Map<RemoteDesktopModifier, number | 'locked'>();

  modeOf(modifier: RemoteDesktopModifier): StickyModifierMode {
    const value = this.taps.get(modifier);
    if (value === undefined) return 'off';
    return value === 'locked' ? 'locked' : 'one-shot';
  }

  tap(modifier: RemoteDesktopModifier, nowMs: number, doubleTap: boolean = false): void {
    const previous = this.taps.get(modifier);
    const close = typeof previous === 'number' && nowMs >= previous && nowMs - previous <= 350;
    if (previous !== 'locked' && (doubleTap || close)) {
      this.taps.set(modifier, 'locked');
    } else if (previous === undefined) {
      this.taps.set(modifier, nowMs);
    } else {
      this.taps.delete(modifier);
    }
  }

  activeModifiers(): RemoteDesktopModifier[] {
    return REMOTE_DESKTOP_MODIFIERS.filter((modifier) => this.taps.has(modifier));
  }

  consumeOneShot(): void {
    for (const modifier of REMOTE_DESKTOP_MODIFIERS) {
      if (this.modeOf(modifier) === 'one-shot') this.taps.delete(modifier);
    }
  }

  clearAll(): void {
    this.taps.clear();
  }
}
