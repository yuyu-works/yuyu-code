// Particle dust-dissolve physics and software rasterizer for row deletions,
// ported 1:1 from Kettu for iOS DustSimulation.swift (desktop `lib/dust.ts`).
// Uses SoA typed arrays and pure 32-bit deterministic PRNG for fast ArkTS & Node execution.

export interface DustRGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type DustPixelFormat = 'bgra' | 'rgba';

export interface DustPieceSource {
  originX: number;
  originY: number;
  widthPt: number;
  heightPt: number;
  pixelWidth: number;
  pixelHeight: number;
  bytesPerRow: number;
  /** Premultiplied 32-bit pixel bytes in either BGRA or RGBA order (default `'rgba'`). */
  bytes: Uint8Array;
  format?: DustPixelFormat;
  background: DustRGBA;
}

/** Deterministic fast PRNG (Mulberry32) for reproducible particle fields and tests. */
export class DustRNG {
  private state: number;

  constructor(seed: number) {
    const s = seed >>> 0;
    this.state = s === 0 ? 0x9E3779B9 : s;
  }

  nextUInt32(): number {
    this.state = (this.state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  /** Returns a uniform float in [0, 1). */
  nextUnit(): number {
    return this.nextUInt32() / 4294967296.0;
  }
}

interface DustSample {
  piece: number;
  fx: number;
  fy: number;
  x: number;
  y: number;
  color: DustRGBA;
}

export const DUST_STAGGER_MS: number = 40;
export const DUST_SWEEP_MS: number = 320;
export const DUST_JITTER_MS: number = 110;
export const DUST_LIFE_MS: number = 620;
export const DUST_ROOM_ABOVE: number = 64;
export const DUST_ROOM_BELOW: number = 14;
export const DUST_ROOM_LEFT: number = 4;
export const DUST_ROOM_RIGHT: number = 80;
export const DUST_MAX_PARTICLES: number = 24000;

function clampByte(unit: number): number {
  const clamped = unit < 0 ? 0 : unit > 1 ? 1 : unit;
  return Math.round(clamped * 255.0);
}

/**
 * Color-to-Alpha unblending matching desktop `dust.ts` and iOS `DustSimulation.unblendPremultipliedBGRA`.
 * Returns undefined when the pixel visually matches the reference background.
 */
export function unblendPremultipliedPixel(
  pr: number,
  pg: number,
  pb: number,
  pa: number,
  background: DustRGBA,
): DustRGBA | undefined {
  if (pa < 4) return undefined;

  const srcA = pa / 255.0;
  const ba = background.a / 255.0;
  const underR = (background.r / 255.0) * ba;
  const underG = (background.g / 255.0) * ba;
  const underB = (background.b / 255.0) * ba;

  const invSrcA = 1.0 - srcA;
  const outA = srcA + ba * invSrcA;
  const outR = pr / 255.0 + invSrcA * underR;
  const outG = pg / 255.0 + invSrcA * underG;
  const outB = pb / 255.0 + invSrcA * underB;

  let alpha = ba < 1.0 ? (outA - ba) / (1.0 - ba) : 0.0;
  if (underR > 0) alpha = Math.max(alpha, 1.0 - outR / underR);
  if (underR < 1) alpha = Math.max(alpha, (outR - underR) / (1.0 - underR));
  if (underG > 0) alpha = Math.max(alpha, 1.0 - outG / underG);
  if (underG < 1) alpha = Math.max(alpha, (outG - underG) / (1.0 - underG));
  if (underB > 0) alpha = Math.max(alpha, 1.0 - outB / underB);
  if (underB < 1) alpha = Math.max(alpha, (outB - underB) / (1.0 - underB));

  alpha = Math.min(1.0, alpha);
  if (alpha < 0.02) return undefined;

  const invAlpha = 1.0 - alpha;
  return {
    r: clampByte((outR - invAlpha * underR) / alpha),
    g: clampByte((outG - invAlpha * underG) / alpha),
    b: clampByte((outB - invAlpha * underB) / alpha),
    a: clampByte(alpha),
  };
}

/** Packs straight RGBA into premultiplied 32-bit RGBA (`0xAABBGGRR` little-endian memory order `[R, G, B, A]`). */
export function premultiplyRGBA(r: number, g: number, b: number, a: number): number {
  const alpha = a & 0xFF;
  const pr = Math.floor((r * alpha + 127) / 255);
  const pg = Math.floor((g * alpha + 127) / 255);
  const pb = Math.floor((b * alpha + 127) / 255);
  return ((alpha << 24) | (pb << 16) | (pg << 8) | pr) >>> 0;
}

/** Parses a hex color string (`#RRGGBB` or `#AARRGGBB`) into a DustRGBA struct. */
export function parseHexColorToRGBA(hex: string): DustRGBA {
  const clean = hex.startsWith('#') ? hex.substring(1) : hex;
  if (clean.length === 8) {
    return {
      a: parseInt(clean.substring(0, 2), 16) || 255,
      r: parseInt(clean.substring(2, 4), 16) || 0,
      g: parseInt(clean.substring(4, 6), 16) || 0,
      b: parseInt(clean.substring(6, 8), 16) || 0,
    };
  }
  if (clean.length === 6) {
    return {
      r: parseInt(clean.substring(0, 2), 16) || 0,
      g: parseInt(clean.substring(2, 4), 16) || 0,
      b: parseInt(clean.substring(4, 6), 16) || 0,
      a: 255,
    };
  }
  return { r: 255, g: 255, b: 255, a: 255 };
}

export interface DustParticleFramePoint {
  x: number;
  y: number;
  size: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

export class DustSimulation {
  readonly step: number;
  readonly renderScale: number;
  readonly pieceCount: number;
  readonly pieceSweepMs: number;
  readonly totalDurationMs: number;
  readonly count: number;
  readonly alive: boolean[];

  private readonly piece: Uint8Array;
  private readonly startX: Float32Array;
  private readonly startY: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly lift: Float32Array;
  private readonly phase: Float32Array;
  private readonly delay: Float32Array;
  private readonly life: Float32Array;
  private readonly red: Uint8Array;
  private readonly green: Uint8Array;
  private readonly blue: Uint8Array;
  private readonly baseAlpha: Uint8Array;
  private readonly big: Uint8Array;
  private readonly stillPixel: Uint32Array;

  private constructor(
    step: number,
    renderScale: number,
    pieceCount: number,
    pieceSweepMs: number,
    totalDurationMs: number,
    samples: DustSample[],
    rng: DustRNG,
  ) {
    const total = samples.length;
    this.step = step;
    this.renderScale = renderScale;
    this.pieceCount = pieceCount;
    this.pieceSweepMs = pieceSweepMs;
    this.totalDurationMs = totalDurationMs;
    this.count = total;
    this.alive = [];
    for (let i = 0; i < pieceCount; i++) this.alive.push(true);

    this.piece = new Uint8Array(total);
    this.startX = new Float32Array(total);
    this.startY = new Float32Array(total);
    this.vx = new Float32Array(total);
    this.vy = new Float32Array(total);
    this.lift = new Float32Array(total);
    this.phase = new Float32Array(total);
    this.delay = new Float32Array(total);
    this.life = new Float32Array(total);
    this.red = new Uint8Array(total);
    this.green = new Uint8Array(total);
    this.blue = new Uint8Array(total);
    this.baseAlpha = new Uint8Array(total);
    this.big = new Uint8Array(total);
    this.stillPixel = new Uint32Array(total);

    let maxPieceSweep = 0;
    for (let i = 0; i < total; i++) {
      const sample = samples[i];
      this.piece[i] = sample.piece;
      this.startX[i] = sample.x;
      this.startY[i] = sample.y;
      this.vx[i] = 22.0 + rng.nextUnit() * 78.0;
      this.vy[i] = -(8.0 + rng.nextUnit() * 40.0);
      this.lift[i] = -(20.0 + rng.nextUnit() * 70.0);
      this.phase[i] = rng.nextUnit() * Math.PI * 2.0;

      const pieceSweep = (sample.fx * 0.88 + (1.0 - sample.fy) * 0.12) * DUST_SWEEP_MS + rng.nextUnit() * DUST_JITTER_MS;
      if (pieceSweep > maxPieceSweep) maxPieceSweep = pieceSweep;
      this.delay[i] = sample.piece * DUST_STAGGER_MS + pieceSweep;
      this.life[i] = DUST_LIFE_MS * (0.7 + rng.nextUnit() * 0.5);

      this.red[i] = sample.color.r;
      this.green[i] = sample.color.g;
      this.blue[i] = sample.color.b;
      this.baseAlpha[i] = sample.color.a;
      this.big[i] = rng.nextUnit() < 0.35 ? 1 : 0;
      this.stillPixel[i] = premultiplyRGBA(sample.color.r, sample.color.g, sample.color.b, sample.color.a);
    }
    this.pieceSweepMs = maxPieceSweep;
    this.totalDurationMs = Math.max(0, pieceCount - 1) * DUST_STAGGER_MS + maxPieceSweep + DUST_LIFE_MS * 1.2;
  }

  /** Builds a particle field from captured row pixel pieces; returns null if all pixels match background. */
  static create(
    pieces: ReadonlyArray<DustPieceSource>,
    renderScale: number,
    baseStep: number = 1,
    seed: number = (Date.now() & 0xFFFFFFFF) >>> 0,
  ): DustSimulation | null {
    if (pieces.length === 0 || renderScale <= 0) return null;
    let totalPixels = 0;
    for (let i = 0; i < pieces.length; i++) {
      totalPixels += Math.max(0, pieces[i].pixelWidth) * Math.max(0, pieces[i].pixelHeight);
    }
    if (totalPixels <= 0) return null;

    let chosenStep = Math.max(1, Math.floor(baseStep));
    if (totalPixels > 280000 && chosenStep < 2) {
      chosenStep = 2;
    }

    let samples = DustSimulation.extractSamples(pieces, chosenStep);
    while (samples.length > DUST_MAX_PARTICLES && chosenStep < 4) {
      chosenStep += 1;
      samples = DustSimulation.extractSamples(pieces, chosenStep);
    }
    if (samples.length === 0) return null;

    const rng = new DustRNG(seed);
    return new DustSimulation(chosenStep, renderScale, pieces.length, 0, 0, samples, rng);
  }

  get isEmpty(): boolean {
    if (this.count === 0) return true;
    for (let i = 0; i < this.alive.length; i++) {
      if (this.alive[i]) return false;
    }
    return true;
  }

  /** Delay in ms before the sweep wave has passed `pieceIndex` and list row collapse can begin. */
  sweepPassedMs(pieceIndex: number): number {
    return Math.max(0, pieceIndex) * DUST_STAGGER_MS + this.pieceSweepMs;
  }

  stopPiece(index: number): void {
    if (index >= 0 && index < this.alive.length) {
      this.alive[index] = false;
    }
  }

  stopAll(): void {
    for (let i = 0; i < this.alive.length; i++) {
      this.alive[i] = false;
    }
  }

  /**
   * Renders particles at `elapsedMs` into a straight RGBA `Uint8ClampedArray` pixel buffer
   * (directly compatible with ArkUI Canvas `ImageData` and Node tests).
   * Returns true while any particle remains active.
   */
  renderRGBA(elapsedMs: number, outRgba: Uint8ClampedArray, width: number, height: number): boolean {
    if (width <= 0 || height <= 0) return false;
    outRgba.fill(0);
    if (this.isEmpty) return false;

    const scale = this.renderScale;
    const baseSize = this.step;
    const bigSize = this.renderScale >= 2.0 ? this.step + 1 : this.step;
    const mid = baseSize >> 1;
    let anyActive = false;

    for (let i = 0; i < this.count; i++) {
      if (!this.alive[this.piece[i]]) continue;
      const lived = elapsedMs - this.delay[i];
      if (lived <= 0) {
        anyActive = true;
        const px = Math.round(this.startX[i] * scale);
        const py = Math.round(this.startY[i] * scale);
        DustSimulation.putStraightRGBA(
          px, py, baseSize, mid,
          this.red[i], this.green[i], this.blue[i], this.baseAlpha[i],
          outRgba, width, height,
        );
        continue;
      }

      const k = lived / this.life[i];
      if (k >= 1.0) continue;

      anyActive = true;
      const s = lived * 0.001;
      const driftX = this.startX[i] + this.vx[i] * s + Math.sin(this.phase[i] + s * 9.0) * 3.0 * k;
      const driftY = this.startY[i] + this.vy[i] * s + this.lift[i] * s * s;
      const px = Math.round(driftX * scale);
      const py = Math.round(driftY * scale);

      const fade = Math.pow(1.0 - k, 1.8);
      const alpha = Math.round(this.baseAlpha[i] * fade);
      if (alpha <= 0) continue;

      const size = this.big[i] !== 0 ? bigSize : baseSize;
      DustSimulation.putStraightRGBA(
        px, py, size, mid,
        this.red[i], this.green[i], this.blue[i], alpha,
        outRgba, width, height,
      );
    }

    return anyActive;
  }

  /**
   * Renders particles at `elapsedMs` into a premultiplied Uint32 pixel buffer (`0xAABBGGRR`),
   * matching the software rasterizer hot path. Returns true while any particle remains active.
   */
  renderPremultiplied(elapsedMs: number, pixels: Uint32Array, width: number, height: number): boolean {
    if (width <= 0 || height <= 0) return false;
    pixels.fill(0);
    if (this.isEmpty) return false;

    const scale = this.renderScale;
    const baseSize = this.step;
    const bigSize = this.renderScale >= 2.0 ? this.step + 1 : this.step;
    const mid = baseSize >> 1;
    let anyActive = false;

    for (let i = 0; i < this.count; i++) {
      if (!this.alive[this.piece[i]]) continue;
      const lived = elapsedMs - this.delay[i];
      if (lived <= 0) {
        anyActive = true;
        const px = Math.round(this.startX[i] * scale);
        const py = Math.round(this.startY[i] * scale);
        DustSimulation.putPremul(px, py, baseSize, mid, this.stillPixel[i], pixels, width, height);
        continue;
      }

      const k = lived / this.life[i];
      if (k >= 1.0) continue;

      anyActive = true;
      const s = lived * 0.001;
      const driftX = this.startX[i] + this.vx[i] * s + Math.sin(this.phase[i] + s * 9.0) * 3.0 * k;
      const driftY = this.startY[i] + this.vy[i] * s + this.lift[i] * s * s;
      const px = Math.round(driftX * scale);
      const py = Math.round(driftY * scale);

      const fade = Math.pow(1.0 - k, 1.8);
      const alpha = Math.round(this.baseAlpha[i] * fade);
      if (alpha <= 0) continue;

      const color = premultiplyRGBA(this.red[i], this.green[i], this.blue[i], alpha);
      const size = this.big[i] !== 0 ? bigSize : baseSize;
      DustSimulation.putPremul(px, py, size, mid, color, pixels, width, height);
    }

    return anyActive;
  }

  private static extractSamples(pieces: ReadonlyArray<DustPieceSource>, step: number): DustSample[] {
    const mid = step >> 1;
    const out: DustSample[] = [];
    for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex++) {
      if (pieceIndex >= 255) break;
      const source = pieces[pieceIndex];
      if (source.pixelWidth <= 0 || source.pixelHeight <= 0 || source.widthPt <= 0 || source.heightPt <= 0) {
        continue;
      }
      const scaleX = source.pixelWidth / source.widthPt;
      const scaleY = source.pixelHeight / source.heightPt;
      const spanX = Math.max(1, source.pixelWidth);
      const spanY = Math.max(1, source.pixelHeight);
      const bytes = source.bytes;
      const rowStride = source.bytesPerRow;
      if (bytes.length < source.pixelHeight * rowStride) continue;
      const isBgra = source.format === 'bgra';

      for (let y = 0; y + mid < source.pixelHeight; y += step) {
        const rowOffset = (y + mid) * rowStride;
        const fy = y / spanY;
        const ptY = source.originY + (y + mid + 0.5) / scaleY;
        for (let x = 0; x + mid < source.pixelWidth; x += step) {
          const offset = rowOffset + (x + mid) * 4;
          if (offset + 3 >= bytes.length) continue;
          const pr = isBgra ? bytes[offset + 2] : bytes[offset];
          const pg = bytes[offset + 1];
          const pb = isBgra ? bytes[offset] : bytes[offset + 2];
          const pa = bytes[offset + 3];
          const color = unblendPremultipliedPixel(pr, pg, pb, pa, source.background);
          if (color !== undefined) {
            out.push({
              piece: pieceIndex,
              fx: x / spanX,
              fy,
              x: source.originX + (x + mid + 0.5) / scaleX,
              y: ptY,
              color,
            });
          }
        }
      }
    }
    return out;
  }

  private static putStraightRGBA(
    x: number,
    y: number,
    size: number,
    mid: number,
    r: number,
    g: number,
    b: number,
    a: number,
    out: Uint8ClampedArray,
    width: number,
    height: number,
  ): void {
    const startY = y - mid;
    const endY = startY + size;
    const startX = x - mid;
    const endX = startX + size;
    const sa = a / 255.0;
    const inv = 1.0 - sa;
    for (let py = startY; py < endY; py++) {
      if (py < 0 || py >= height) continue;
      const row = py * width;
      for (let px = startX; px < endX; px++) {
        if (px < 0 || px >= width) continue;
        const idx = (row + px) * 4;
        const da = out[idx + 3];
        if (da === 0 || a >= 255) {
          out[idx] = r;
          out[idx + 1] = g;
          out[idx + 2] = b;
          out[idx + 3] = a;
        } else {
          const daF = da / 255.0;
          const outA = sa + daF * inv;
          if (outA > 0) {
            out[idx] = Math.min(255, Math.round((r * sa + out[idx] * daF * inv) / outA));
            out[idx + 1] = Math.min(255, Math.round((g * sa + out[idx + 1] * daF * inv) / outA));
            out[idx + 2] = Math.min(255, Math.round((b * sa + out[idx + 2] * daF * inv) / outA));
            out[idx + 3] = Math.min(255, Math.round(outA * 255));
          }
        }
      }
    }
  }

  private static blendOver(src: number, dst: number): number {
    if (dst === 0) return src;
    const sa = (src >>> 24) & 0xFF;
    if (sa >= 255) return src;
    const inv = 255 - sa;
    const da = (dst >>> 24) & 0xFF;
    const db = (dst >>> 16) & 0xFF;
    const dg = (dst >>> 8) & 0xFF;
    const dr = dst & 0xFF;
    const outA = Math.min(255, sa + Math.floor((da * inv + 127) / 255));
    const outB = Math.min(255, ((src >>> 16) & 0xFF) + Math.floor((db * inv + 127) / 255));
    const outG = Math.min(255, ((src >>> 8) & 0xFF) + Math.floor((dg * inv + 127) / 255));
    const outR = Math.min(255, (src & 0xFF) + Math.floor((dr * inv + 127) / 255));
    return ((outA << 24) | (outB << 16) | (outG << 8) | outR) >>> 0;
  }

  private static putPremul(
    x: number,
    y: number,
    size: number,
    mid: number,
    color: number,
    pixels: Uint32Array,
    width: number,
    height: number,
  ): void {
    const startY = y - mid;
    const endY = startY + size;
    const startX = x - mid;
    const endX = startX + size;
    for (let py = startY; py < endY; py++) {
      if (py < 0 || py >= height) continue;
      const row = py * width;
      for (let px = startX; px < endX; px++) {
        if (px < 0 || px >= width) continue;
        const idx = row + px;
        pixels[idx] = DustSimulation.blendOver(color, pixels[idx]);
      }
    }
  }
}
