import { REMOTE_DESKTOP_MODIFIERS } from './RemoteDesktopInput';
import type { RemoteDesktopInputEvent, RemoteDesktopModifier } from './RemoteDesktopInput';

export interface TrackpadPoint {
  x: number;
  y: number;
}

export interface TrackpadMoveResult {
  state: TrackpadViewport;
  remoteDx: number;
  remoteDy: number;
}

// The part of the screen that nothing covers, in units of the unzoomed picture from its top left corner.
export interface TrackpadFrame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TrackpadViewportOptions {
  cursorX?: number;
  cursorY?: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  frame?: TrackpadFrame;
}

const PICTURE_ITSELF: TrackpadFrame = { left: 0, top: 0, right: 1, bottom: 1 };
// How long a screen usually takes to tell of the next step of a finger.
const STEP_MS = 1000 / 60;
const MODIFIER_CODE = /^(Shift|Meta|Control|Alt)(Left|Right)$/;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function unit(value: number, fallback: number = 0.5): number {
  return clamp(finite(value, fallback), 0, 1);
}

// A zoomed picture can be moved until each of its edges is in the free part. One that fits in there
// rests as near its own place as it can.
function limit(pan: number, zoom: number, start: number, end: number): number {
  if (zoom <= 1.0001) return 0.5;
  const first = (0.5 - start) / zoom;
  const last = 1 - (end - 0.5) / zoom;
  return first <= last ? clamp(pan, first, last) : clamp(0.5, last, first);
}

// Moves only as far as needed to reveal the cursor inside the margin.
function follow(pan: number, cursor: number, zoom: number, margin: number, start: number, end: number): number {
  const room = (end - start) * margin;
  return clamp(pan, cursor - (end - room - 0.5) / zoom, cursor + (0.5 - start - room) / zoom);
}

// The cursor, and the pan as what is in the middle of the unzoomed picture's place, are fractions of
// the full desktop, independent of zoom.
export class TrackpadViewport {
  readonly cursorX: number;
  readonly cursorY: number;
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
  readonly frame: TrackpadFrame;

  constructor(options: TrackpadViewportOptions = {}) {
    this.cursorX = unit(options.cursorX ?? 0.5);
    this.cursorY = unit(options.cursorY ?? 0.5);
    this.zoom = clamp(finite(options.zoom ?? 1, 1), 1, 4);
    this.frame = options.frame ?? PICTURE_ITSELF;
    this.panX = limit(finite(options.panX ?? 0.5, 0.5), this.zoom, this.frame.left, this.frame.right);
    this.panY = limit(finite(options.panY ?? 0.5, 0.5), this.zoom, this.frame.top, this.frame.bottom);
  }

  // The faster the finger goes, the further it takes the cursor. `ms` is how long the step took.
  static accelerateDelta(dx: number, dy: number, sensitivity: number = 1, ms: number = STEP_MS): TrackpadPoint {
    const magnitude = Math.hypot(dx, dy);
    if (!Number.isFinite(magnitude) || magnitude <= 1e-6) return { x: 0, y: 0 };
    const scale = Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 1;
    const step = Number.isFinite(ms) && ms > 0 ? magnitude / ms * STEP_MS : magnitude;
    const gain = Math.min(2.85, 0.72 + 0.24 * Math.pow(step, 0.55)) * scale;
    return { x: finite(dx * gain, 0), y: finite(dy * gain, 0) };
  }

  applyTrackpadDelta(
    rawDxPx: number, rawDyPx: number, surfaceWidthPx: number, surfaceHeightPx: number,
    desktopWidth: number, desktopHeight: number, sensitivity: number = 1, ms: number = STEP_MS,
  ): TrackpadMoveResult {
    const delta = TrackpadViewport.accelerateDelta(rawDxPx, rawDyPx, sensitivity, ms);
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

  withFrame(frame: TrackpadFrame): TrackpadViewport {
    return new TrackpadViewport({
      cursorX: this.cursorX, cursorY: this.cursorY, zoom: this.zoom, panX: this.panX, panY: this.panY, frame,
    });
  }

  withRemoteCursor(x: number, y: number, edgeFollow: boolean = true): TrackpadViewport {
    const updated = new TrackpadViewport({
      cursorX: unit(x, this.cursorX), cursorY: unit(y, this.cursorY),
      zoom: this.zoom, panX: this.panX, panY: this.panY, frame: this.frame,
    });
    return edgeFollow ? updated.withEdgeFollowPan() : updated;
  }

  withEdgeFollowPan(edgeMarginFraction: number = 0.14): TrackpadViewport {
    if (this.zoom <= 1.0001) return this;
    const margin = clamp(finite(edgeMarginFraction, 0.14), 0, 0.45);
    const panX = follow(this.panX, this.cursorX, this.zoom, margin, this.frame.left, this.frame.right);
    const panY = follow(this.panY, this.cursorY, this.zoom, margin, this.frame.top, this.frame.bottom);
    if (panX === this.panX && panY === this.panY) return this;
    return new TrackpadViewport({
      cursorX: this.cursorX, cursorY: this.cursorY, zoom: this.zoom, panX, panY, frame: this.frame,
    });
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
      panX: this.panX + (finite(focusX, 0.5) - 0.5) * spanChange - finite(panDeltaX, 0) / zoom,
      panY: this.panY + (finite(focusY, 0.5) - 0.5) * spanChange - finite(panDeltaY, 0) / zoom,
      frame: this.frame,
    });
  }

  applyDirectPan(dx: number, dy: number): TrackpadViewport {
    return this.zoom <= 1.0001 ? this : this.applyPinchZoom(1, 0.5, 0.5, dx, dy);
  }

  resetZoom(): TrackpadViewport {
    return new TrackpadViewport({ cursorX: this.cursorX, cursorY: this.cursorY, frame: this.frame });
  }

  // A zoomed picture goes on past its unzoomed place.
  screenToDesktopNormalized(
    x: number, y: number, videoLeft: number, videoTop: number, videoWidth: number, videoHeight: number,
  ): TrackpadPoint {
    if (!Number.isFinite(videoWidth) || !Number.isFinite(videoHeight) || videoWidth <= 0 || videoHeight <= 0 ||
      !Number.isFinite(x - videoLeft) || !Number.isFinite(y - videoTop)) {
      return { x: this.cursorX, y: this.cursorY };
    }
    return {
      x: unit(this.panX + ((x - videoLeft) / videoWidth - 0.5) / this.zoom),
      y: unit(this.panY + ((y - videoTop) / videoHeight - 0.5) / this.zoom),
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
  // What each key that is down went down with.
  private readonly held = new Map<string, RemoteDesktopModifier[]>();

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

  // Adds what is held to a press or a key. Returns whether that used up what was tapped once. A key that
  // repeats keeps what it went down with, and takes nothing tapped since.
  attach(event: RemoteDesktopInputEvent): boolean {
    if (event.kind !== 'mouseButton' && event.kind !== 'key') return false;
    if (event.action === 'up') {
      if (event.kind === 'key') this.held.delete(event.code);
      return false;
    }
    const before = event.kind === 'key' && event.action === 'down' ? this.held.get(event.code) : undefined;
    const modifiers = before ? before.slice() : this.activeModifiers();
    if (event.kind === 'key' && event.action === 'down' && !before) this.held.set(event.code, modifiers.slice());
    if (modifiers.length === 0) return false;
    for (const modifier of event.modifiers ?? []) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
    }
    event.modifiers = modifiers;
    if (before || (event.kind === 'key' && MODIFIER_CODE.test(event.code))) return false;
    this.consumeOneShot();
    return true;
  }

  clearAll(): void {
    this.taps.clear();
    this.held.clear();
  }
}
