// Full-screen Canvas overlay and coordinator for the Dust-Dissolve row deletion animation,
// ported 1:1 from Kettu for iOS RowDust.swift and DustSimulation.swift.
// Captures real row pixels via componentSnapshot, runs DustSimulation particle physics on Canvas,
// triggers soft haptics, respects Reduce Motion, and coordinates optimistic hold / commit / rollback.

import { image } from '@kit.ImageKit';
import { vibrator } from '@kit.SensorServiceKit';
import { DustSimulation, parseHexColorToRGBA } from '@yuyu/kit';
import type { DustPieceSource, DustPixelFormat } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';

export interface DustDissolvePiece {
  componentId: string;
  onHold: () => void;
  onCommit: () => void;
  onRollback: () => void;
  performDelete: () => Promise<boolean>;
}

interface ActiveDustRun {
  sim: DustSimulation;
  startMs: number;
  pieces: DustDissolvePiece[];
  held: boolean[];
}

class RowDustCoordinator {
  private listener: (() => void) | null = null;
  private activeRuns: ActiveDustRun[] = [];
  private pendingRows: Map<string, () => boolean> = new Map();

  attach(listener: () => void): void {
    this.listener = listener;
  }

  detach(): void {
    this.listener = null;
  }

  runs(): ActiveDustRun[] {
    return this.activeRuns;
  }

  hasActive(): boolean {
    return this.activeRuns.length > 0;
  }

  private notify(): void {
    if (this.listener !== null) {
      this.listener();
    }
  }

  private triggerSoftHaptic(): void {
    try {
      vibrator.startVibration(
        { type: 'preset', effectId: 'haptic.effect.soft', count: 1 },
        { id: 0, usage: 'touch' },
      ).catch((): void => {});
    } catch {
      // Haptics are optional on emulators and devices without linear motors.
    }
  }

  /**
   * Dissolves one or more visible rows (up to 6 at once), holding them locally once the
   * particle sweep passes, executing the delete RPC, and rolling back cleanly if it fails.
   */
  async dissolve(
    uiContext: UIContext,
    pieces: DustDissolvePiece[],
    groundHex: string,
    reduceMotion: boolean,
  ): Promise<void> {
    if (pieces.length === 0) return;

    if (reduceMotion) {
      for (let i = 0; i < pieces.length; i++) {
        pieces[i].onHold();
      }
      await this.runCommits(pieces);
      return;
    }

    const bgRgba = parseHexColorToRGBA(groundHex);
    const sources: DustPieceSource[] = [];
    const capturedPieces: DustDissolvePiece[] = [];
    const fallbackPieces: DustDissolvePiece[] = [];
    const maxAnimated = Math.min(pieces.length, 6);

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (i >= maxAnimated || piece.componentId.length === 0) {
        fallbackPieces.push(piece);
        continue;
      }
      try {
        const rect = uiContext.getComponentUtils().getRectangleById(piece.componentId);
        if (rect.size.width <= 0 || rect.size.height <= 0) {
          fallbackPieces.push(piece);
          continue;
        }
        const pm: image.PixelMap = await uiContext.getComponentSnapshot().get(piece.componentId);
        try {
          const info: image.ImageInfo = pm.getImageInfoSync();
          const pxW = info.size.width;
          const pxH = info.size.height;
          const byteCount = pm.getPixelBytesNumber();
          if (pxW <= 0 || pxH <= 0 || byteCount <= 0) {
            fallbackPieces.push(piece);
            continue;
          }
          const rawBuf = new ArrayBuffer(byteCount);
          pm.readPixelsToBufferSync(rawBuf);
          const bytes = new Uint8Array(rawBuf);
          const format: DustPixelFormat = info.pixelFormat === image.PixelMapFormat.BGRA_8888 ? 'bgra' : 'rgba';
          const originX = uiContext.px2vp(rect.windowOffset.x);
          const originY = uiContext.px2vp(rect.windowOffset.y);
          const widthPt = uiContext.px2vp(rect.size.width);
          const heightPt = uiContext.px2vp(rect.size.height);
          sources.push({
            originX,
            originY,
            widthPt,
            heightPt,
            pixelWidth: pxW,
            pixelHeight: pxH,
            bytesPerRow: Math.floor(byteCount / pxH),
            bytes,
            format,
            background: bgRgba,
          });
          capturedPieces.push(piece);
        } finally {
          pm.release();
        }
      } catch {
        fallbackPieces.push(piece);
      }
    }

    // Immediate collapse for any pieces beyond animation cap or offscreen.
    if (fallbackPieces.length > 0) {
      for (let i = 0; i < fallbackPieces.length; i++) {
        fallbackPieces[i].onHold();
      }
      void this.runCommits(fallbackPieces);
    }

    if (sources.length === 0) return;

    const sim = DustSimulation.create(sources, 1, 1);
    if (sim === null) {
      for (let i = 0; i < capturedPieces.length; i++) {
        capturedPieces[i].onHold();
      }
      await this.runCommits(capturedPieces);
      return;
    }

    this.triggerSoftHaptic();
    const heldFlags: boolean[] = [];
    for (let i = 0; i < capturedPieces.length; i++) heldFlags.push(false);
    const run: ActiveDustRun = {
      sim,
      startMs: Date.now(),
      pieces: capturedPieces,
      held: heldFlags,
    };
    this.activeRuns = this.activeRuns.concat([run]);
    this.notify();

    // Execute remote deletes immediately in parallel with particle sweep; stop piece on failure.
    for (let i = 0; i < capturedPieces.length; i++) {
      const idx = i;
      const p = capturedPieces[idx];
      void p.performDelete().then((ok: boolean): void => {
        if (ok) {
          p.onCommit();
        } else {
          run.sim.stopPiece(idx);
          p.onRollback();
        }
      }).catch((): void => {
        run.sim.stopPiece(idx);
        p.onRollback();
      });
    }
  }

  private async runCommits(pieces: DustDissolvePiece[]): Promise<void> {
    await Promise.all(pieces.map(async (p: DustDissolvePiece): Promise<void> => {
      try {
        const ok = await p.performDelete();
        if (ok) p.onCommit();
        else p.onRollback();
      } catch {
        p.onRollback();
      }
    }));
  }

  /** Helper for dissolving a single session row cleanly via AppStore hold/commit/rollback. */
  dissolveSession(
    uiContext: UIContext,
    store: AppStore,
    fullSessionId: string,
    componentId: string,
    groundHex: string,
    onError?: () => void,
    current?: () => boolean,
  ): void {
    const piece: DustDissolvePiece = {
      componentId,
      onHold: (): void => store.holdDeleteSession(fullSessionId),
      onCommit: (): void => store.commitDeleteSession(fullSessionId),
      onRollback: (): void => {
        store.rollbackDeleteSession(fullSessionId);
        if (onError !== undefined) onError();
      },
      performDelete: (): Promise<boolean> => store.deleteSession(fullSessionId, current),
    };
    this.dissolveRow(uiContext, piece, groundHex, store.reduceMotion, 'session/' + fullSessionId, current,
      () => store.rollbackDeleteSession(fullSessionId));
  }

  /** Helper for dissolving a single workflow task row cleanly via AppStore hold/commit/rollback. */
  dissolveTask(
    uiContext: UIContext,
    store: AppStore,
    hostId: string,
    taskId: string,
    componentId: string,
    groundHex: string,
    onError?: () => void,
    current?: () => boolean,
  ): void {
    const piece: DustDissolvePiece = {
      componentId,
      onHold: (): void => store.holdDeleteTask(hostId, taskId),
      onCommit: (): void => store.commitDeleteTask(hostId, taskId),
      onRollback: (): void => {
        store.rollbackDeleteTask(hostId, taskId);
        if (onError !== undefined) onError();
      },
      performDelete: (): Promise<boolean> => store.deleteTask(hostId, taskId, current),
    };
    this.dissolveRow(uiContext, piece, groundHex, store.reduceMotion, 'task/' + hostId + '/' + taskId, current,
      () => store.rollbackDeleteTask(hostId, taskId));
  }

  private dissolveRow(ui: UIContext, piece: DustDissolvePiece, ground: string, reduced: boolean,
    key: string, current: (() => boolean) | undefined, release: () => void): void {
    if (!current) {
      void this.dissolve(ui, [piece], ground, reduced);
      return;
    }
    if (this.pendingRows.get(key)?.()) return;
    this.pendingRows.set(key, current);
    const owns = (): boolean => this.pendingRows.get(key) === current;
    // The reply can precede the sweep. An old sweep must never hide a newer row.
    const finish = (ok: boolean): void => {
      if (!owns()) return;
      this.pendingRows.delete(key);
      if (!ok) piece.onRollback();
      else if (current()) piece.onCommit();
      else release();
    };
    const guarded: DustDissolvePiece = {
      componentId: piece.componentId,
      onHold: (): void => { if (owns() && current()) piece.onHold(); },
      onCommit: (): void => finish(true),
      onRollback: (): void => finish(false),
      performDelete: (): Promise<boolean> => owns() && current() ? piece.performDelete() : Promise.resolve(false),
    };
    void this.dissolve(ui, [guarded], ground, reduced);
  }

  /** Advances all active runs, fires hold callbacks once sweep passes, and removes finished runs. */
  step(nowMs: number): ActiveDustRun[] {
    const remaining: ActiveDustRun[] = [];
    for (let i = 0; i < this.activeRuns.length; i++) {
      const run = this.activeRuns[i];
      const elapsed = nowMs - run.startMs;
      for (let p = 0; p < run.pieces.length; p++) {
        if (!run.held[p] && elapsed >= run.sim.sweepPassedMs(p)) {
          run.held[p] = true;
          run.pieces[p].onHold();
        }
      }
      if (!run.sim.isEmpty && elapsed <= run.sim.totalDurationMs + 120) {
        remaining.push(run);
      }
    }
    this.activeRuns = remaining;
    return remaining;
  }
}

export const rowDustCoordinator: RowDustCoordinator = new RowDustCoordinator();

@Component
export struct RowDustOverlay {
  @State active: boolean = false;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private canvasReady: boolean = false;
  private widthVp: number = 0;
  private heightVp: number = 0;
  private frameTimer: number = -1;
  private cachedImg: ImageData | null = null;
  private cachedW: number = 0;
  private cachedH: number = 0;

  aboutToAppear(): void {
    rowDustCoordinator.attach((): void => this.syncRunning());
    this.syncRunning();
  }

  aboutToDisappear(): void {
    rowDustCoordinator.detach();
    this.stopLoop();
  }

  private syncRunning(): void {
    const has = rowDustCoordinator.hasActive();
    this.active = has;
    if (has && this.frameTimer < 0) {
      this.frameTimer = setInterval((): void => this.drawFrame(), 16);
    } else if (!has && this.frameTimer >= 0) {
      this.stopLoop();
    }
  }

  private stopLoop(): void {
    if (this.frameTimer >= 0) {
      clearInterval(this.frameTimer);
      this.frameTimer = -1;
    }
    if (this.canvasReady && this.widthVp > 0 && this.heightVp > 0) {
      this.ctx.clearRect(0, 0, this.widthVp, this.heightVp);
    }
  }

  private drawFrame(): void {
    const now = Date.now();
    const runs = rowDustCoordinator.step(now);
    if (runs.length === 0) {
      this.active = false;
      this.stopLoop();
      return;
    }
    if (!this.canvasReady || this.widthVp <= 0 || this.heightVp <= 0) return;

    const w = Math.max(1, Math.floor(this.widthVp));
    const h = Math.max(1, Math.floor(this.heightVp));
    this.ctx.clearRect(0, 0, w, h);

    if (this.cachedImg === null || this.cachedW !== w || this.cachedH !== h) {
      this.cachedImg = this.ctx.createImageData(w, h);
      this.cachedW = w;
      this.cachedH = h;
    }
    const img = this.cachedImg;
    if (img === null) return;

    let anyAlive = false;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const elapsed = now - run.startMs;
      const alive = run.sim.renderRGBA(elapsed, img.data, w, h);
      if (alive) {
        anyAlive = true;
        this.ctx.putImageData(img, 0, 0);
      }
    }
    if (!anyAlive) {
      this.active = false;
      this.stopLoop();
    }
  }

  build() {
    if (this.active) {
      Canvas(this.ctx)
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None)
        .onReady((): void => {
          this.canvasReady = true;
          this.widthVp = this.ctx.width;
          this.heightVp = this.ctx.height;
          this.drawFrame();
        })
        .onAreaChange((_old: Area, next: Area): void => {
          if (typeof next.width === 'number') this.widthVp = next.width;
          if (typeof next.height === 'number') this.heightVp = next.height;
        });
    }
  }
}
