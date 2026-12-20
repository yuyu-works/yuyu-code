// Kettu native 3x3 dot-matrix activity indicator (TurnDots), ported 1:1 from iOS DotMatrix.swift.
// All eight semantic phases mirror desktop & iOS:
// chase (commands), think (twinkle), read (scan rows), search (sweep),
// edit (checkerboard swap), fetch (spread outward), compact (draw inward), write (reading fill).
// Used everywhere in place of generic circular spinners.

import type { ToolKind } from '@yuyu/kit';

export type DotMatrixPhase = 'chase' | 'think' | 'read' | 'search' | 'edit' | 'fetch' | 'compact' | 'write';

type DotKeyKind = 'trail' | 'twinkle' | 'swap' | 'edge' | 'mid' | 'fill';

interface DotKeyFrame {
  pos: number;
  alpha: number;
}

interface DotPhaseSpec {
  period: number;
  eased: boolean;
  keys: DotKeyKind;
  start: number;
}

const DOT_RING: number[] = [0, 1, 2, 7, -1, 3, 6, 5, 4];
const DOT_TWINKLE: number[] = [0, 0.53, 0.21, 0.78, 0.37, 0.91, 0.12, 0.66, 0.45];

const TRAIL_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 1 },
  { pos: 0.4, alpha: 0.22 },
  { pos: 1, alpha: 0.22 },
];
const TWINKLE_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 0.22 },
  { pos: 0.15, alpha: 1 },
  { pos: 0.3, alpha: 0.22 },
  { pos: 1, alpha: 0.22 },
];
const SWAP_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 0.22 },
  { pos: 0.5, alpha: 1 },
  { pos: 1, alpha: 0.22 },
];
const EDGE_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 1 },
  { pos: 0.125, alpha: 0.74 },
  { pos: 0.25, alpha: 0.22 },
  { pos: 0.75, alpha: 0.22 },
  { pos: 0.875, alpha: 0.74 },
  { pos: 1, alpha: 1 },
];
const MID_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 0.22 },
  { pos: 0.125, alpha: 0.36 },
  { pos: 0.25, alpha: 1 },
  { pos: 0.375, alpha: 0.36 },
  { pos: 0.5, alpha: 0.22 },
  { pos: 0.625, alpha: 0.36 },
  { pos: 0.75, alpha: 1 },
  { pos: 0.875, alpha: 0.36 },
  { pos: 1, alpha: 0.22 },
];
const FILL_FRAMES: DotKeyFrame[] = [
  { pos: 0, alpha: 1 },
  { pos: 0.55, alpha: 1 },
  { pos: 0.62, alpha: 0.22 },
  { pos: 1, alpha: 0.22 },
];

function framesFor(keys: DotKeyKind): DotKeyFrame[] {
  switch (keys) {
    case 'trail': return TRAIL_FRAMES;
    case 'twinkle': return TWINKLE_FRAMES;
    case 'swap': return SWAP_FRAMES;
    case 'edge': return EDGE_FRAMES;
    case 'mid': return MID_FRAMES;
    case 'fill': return FILL_FRAMES;
  }
}

function interpolateFrames(keys: DotKeyKind, p: number, eased: boolean): number {
  const frames = framesFor(keys);
  for (let index = 1; index < frames.length; index++) {
    const b = frames[index];
    if (p <= b.pos) {
      const a = frames[index - 1];
      let f = b.pos > a.pos ? (p - a.pos) / (b.pos - a.pos) : 1;
      if (eased) {
        f = f * f * (3 - 2 * f);
      }
      return a.alpha + (b.alpha - a.alpha) * f;
    }
  }
  return frames.length > 0 ? frames[frames.length - 1].alpha : 0.22;
}

function specFor(phase: DotMatrixPhase, x: number, y: number): DotPhaseSpec {
  const index = y * 3 + x;
  const hyp = Math.hypot(x - 1, y - 1);
  switch (phase) {
    case 'chase':
      return { period: 0.96, eased: false, keys: 'trail', start: DOT_RING[index] / 8 };
    case 'think':
      return { period: 2.0, eased: true, keys: 'twinkle', start: (1 - DOT_TWINKLE[index]) % 1 };
    case 'read':
      return { period: 1.5, eased: false, keys: 'trail', start: (y * 1.2 + x * 0.3) / 3.6 };
    case 'search':
      return x === 1
        ? { period: 1.6, eased: false, keys: 'mid', start: 0 }
        : { period: 1.6, eased: false, keys: 'edge', start: x / 4 };
    case 'edit':
      return { period: 1.4, eased: true, keys: 'swap', start: (x + y) % 2 === 1 ? 0.5 : 0 };
    case 'fetch':
      return { period: 1.2, eased: false, keys: 'trail', start: hyp / 2.6 };
    case 'compact':
      return { period: 1.2, eased: false, keys: 'trail', start: (Math.SQRT2 - hyp) / 2.6 };
    case 'write':
      return { period: 1.8, eased: false, keys: 'fill', start: index * 0.05 };
  }
}

/** Computes exact DotMatrix opacity (0.22..1.0) for dot (x, y) at time t (seconds). */
export function dotMatrixOpacity(phase: DotMatrixPhase, x: number, y: number, t: number): number {
  const index = y * 3 + x;
  if (phase === 'chase' && DOT_RING[index] < 0) {
    return 0.22;
  }
  const spec = specFor(phase, x, y);
  let p = (t / spec.period + 1 - spec.start) % 1;
  if (p < 0) {
    p += 1;
  }
  return interpolateFrames(spec.keys, p, spec.eased);
}

/** Maps a tool/work kind to its semantic DotMatrix animation phase. */
export function dotMatrixPhaseForTool(kind: ToolKind): DotMatrixPhase {
  switch (kind) {
    case 'think': return 'think';
    case 'read': return 'read';
    case 'search': return 'search';
    case 'edit':
    case 'delete':
    case 'move': return 'edit';
    case 'fetch': return 'fetch';
    default: return 'chase';
  }
}

@Component
export struct TurnDots {
  @Prop @Watch('redraw') phase: DotMatrixPhase = 'chase';
  @Prop @Watch('redraw') color: string = '#F2581B';
  @Prop @Watch('redraw') dotGridSize: number = 16;
  @Prop @Watch('onMotionChanged') reduceMotion: boolean = false;
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private timer: number = -1;
  private ready: boolean = false;

  private draw(staticFrame: boolean): void {
    if (!this.ready) {
      return;
    }
    const size = Math.max(8, this.dotGridSize);
    const scale = size / 12;
    const radius = 1.4 * scale;
    const t = staticFrame ? 0 : Date.now() / 1000;
    this.context.clearRect(0, 0, size, size);
    this.context.fillStyle = this.color;
    for (let index = 0; index < 9; index++) {
      const x = index % 3;
      const y = Math.floor(index / 3);
      this.context.globalAlpha = dotMatrixOpacity(this.phase, x, y, t);
      this.context.beginPath();
      this.context.arc((2 + x * 4) * scale, (2 + y * 4) * scale, radius, 0, Math.PI * 2);
      this.context.fill();
    }
    this.context.globalAlpha = 1;
  }

  redraw(): void {
    this.draw(this.reduceMotion);
  }

  onMotionChanged(): void {
    clearInterval(this.timer);
    this.timer = -1;
    if (!this.ready) {
      return;
    }
    this.draw(this.reduceMotion);
    if (!this.reduceMotion) {
      // 20 fps matches iOS DotMatrix TimelineView(.periodic(by: 0.05)).
      this.timer = setInterval((): void => this.draw(false), 50);
    }
  }

  aboutToDisappear(): void {
    clearInterval(this.timer);
    this.timer = -1;
  }

  build() {
    Canvas(this.context)
      .width(this.dotGridSize)
      .height(this.dotGridSize)
      .onReady((): void => {
        this.ready = true;
        this.onMotionChanged();
      })
      .accessibilityLevel('no');
  }
}
