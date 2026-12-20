
import { display } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { image } from '@kit.ImageKit';
import {
  INLINE_MATH_ACTIVE_KEY,
  InlineMathRequest,
  inlineMathStore,
} from '../state/InlineMathStore';
import { ArkWebRenderBridge } from './ArkWebRenderBridge';

const INLINE_MATH_WEB_ID = 'kettu_inline_math_renderer';
const SNAPSHOT_TIMEOUT_MS = 2500;

@Component
export struct InlineMathHost {
  @StorageProp(INLINE_MATH_ACTIVE_KEY) private active: boolean = false;
  @State private stageW: number = 320;
  @State private stageH: number = 72;
  private confirmedW: number = 0;
  private confirmedH: number = 0;
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ArkWebRenderBridge = new ArkWebRenderBridge();
  private pageLoaded: boolean = false;
  private draining: boolean = false;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.confirmedW = 0;
    this.confirmedH = 0;
    inlineMathStore.ensureStorageInitialized();
    try {
      webview.WebviewController.enableWholeWebPageDrawing();
    } catch {
      // Ignore duplicate initialization errors.
    }
    inlineMathStore.setWakeupHandler((): void => {
      this.kickDrain();
    });
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.confirmedW = 0;
    this.confirmedH = 0;
    inlineMathStore.setWakeupHandler(undefined);
    this.bridge.dispose();
  }

  private kickDrain(): void {
    if (this.disposed || !this.pageLoaded || this.draining) return;
    void this.drainQueue();
  }

  private screenDensity(): number {
    try {
      const density = display.getDefaultDisplaySync().densityPixels;
      if (Number.isFinite(density) && density > 0) {
        return Math.max(1, Math.min(4, density));
      }
    } catch {
      // Fall back to 2x display density if synchronous display query is unavailable.
    }
    return 2;
  }

  private captureSnapshot(pxW: number, pxH: number): Promise<image.PixelMap | undefined> {
    return new Promise<image.PixelMap | undefined>((resolve: (value: image.PixelMap | undefined) => void): void => {
      let settled = false;
      const timer = setTimeout((): void => {
        if (settled) return;
        settled = true;
        resolve(undefined);
      }, SNAPSHOT_TIMEOUT_MS);

      try {
        this.controller.webPageSnapshot(
          {
            id: INLINE_MATH_WEB_ID,
            size: { width: `${pxW}px`, height: `${pxH}px` },
          },
          (error, result) => {
            if (settled) {
              if (!error && result?.imagePixelMap) {
                try { void result.imagePixelMap.release().catch((): void => {}); } catch {}
              }
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (!error && result?.imagePixelMap) {
              resolve(result.imagePixelMap);
            } else {
              resolve(undefined);
            }
          },
        );
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(undefined);
        }
      }
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.draining || this.disposed || !this.pageLoaded) return;
    this.draining = true;
    try {
      while (!this.disposed) {
        const req: InlineMathRequest | undefined = inlineMathStore.nextPending();
        if (req === undefined) break;
        await this.renderOne(req);
      }
    } finally {
      this.draining = false;
    }
  }

  private async renderOne(req: InlineMathRequest): Promise<void> {
    let settled = false;
    try {
      const outcome = await this.bridge.renderInlineMath(req.tex, req.colorHex, req.fontSizeVp);
      if (this.disposed) return;
      if (!outcome.ok) {
        const isParseErr = (outcome.start ?? -1) >= 0;
        if (isParseErr) {
          inlineMathStore.resolveFailed(req.key, outcome.start ?? 0, true);
        } else {
          inlineMathStore.resolveTransientFailure(req);
        }
        settled = true;
        return;
      }
      const w = Math.min(Math.max(4, Math.ceil(outcome.width ?? 16)), 1024);
      const h = Math.min(Math.max(10, Math.ceil(outcome.height ?? 18)), 256);
      if (w > this.stageW || h > this.stageH) {
        this.stageW = Math.max(this.stageW, w);
        this.stageH = Math.max(this.stageH, h);
      }
      if (w > this.confirmedW || h > this.confirmedH) {
        const requestedW = this.stageW;
        const requestedH = this.stageH;
        const paintOutcome = await this.bridge.waitForPaint(requestedW, requestedH);
        if (this.disposed) return;
        if (!paintOutcome.ok) {
          inlineMathStore.resolveTransientFailure(req);
          settled = true;
          return;
        }
        this.confirmedW = Math.max(this.confirmedW, requestedW, paintOutcome.width ?? 0);
        this.confirmedH = Math.max(this.confirmedH, requestedH, paintOutcome.height ?? 0);
      }
      const density = this.screenDensity();
      const pxW = Math.max(1, Math.ceil(w * density));
      const pxH = Math.max(1, Math.ceil(h * density));
      let pixelMap = await this.captureSnapshot(pxW, pxH);
      if (pixelMap === undefined && !this.disposed) {
        await new Promise<void>((resolve: () => void): void => {
          setTimeout(resolve, 80);
        });
        if (!this.disposed) {
          pixelMap = await this.captureSnapshot(pxW, pxH);
        }
      }
      if (this.disposed) {
        if (pixelMap !== undefined) {
          try { void pixelMap.release().catch((): void => {}); } catch {}
        }
        return;
      }
      if (pixelMap !== undefined) {
        inlineMathStore.resolveReady(req.key, pixelMap, w, h);
        settled = true;
      } else {
        // Snapshot failure degrades gracefully to italic serif prose and schedules bounded retries while retained.
        inlineMathStore.resolveTransientFailure(req);
        settled = true;
      }
    } catch {
      if (!this.disposed) {
        inlineMathStore.resolveTransientFailure(req);
        settled = true;
      }
    } finally {
      if (!settled) {
        inlineMathStore.requeueInFlight(req);
      }
    }
  }

  build() {
    Stack() {
      if (this.active) {
        Web({ src: $rawfile('render/render.html'), controller: this.controller, incognitoMode: true })
          .id(INLINE_MATH_WEB_ID)
          .width(this.stageW)
          .height(this.stageH)
          .backgroundColor(Color.Transparent)
          .opacity(0.004)
          .hitTestBehavior(HitTestMode.None)
          .enabled(false)
          .focusable(false)
          .javaScriptAccess(true)
          .fileAccess(true)
          .domStorageAccess(false)
          .databaseAccess(false)
          .geolocationAccess(false)
          .multiWindowAccess(false)
          .blockNetwork(true)
          .zoomAccess(false)
          .onPageEnd((): void => {
            this.confirmedW = 0;
            this.confirmedH = 0;
            this.bridge.attach(this.controller);
            this.pageLoaded = true;
            this.kickDrain();
          });
      }
    }
    .width(this.active ? this.stageW : 0)
    .height(this.active ? this.stageH : 0)
    .position({ x: 0, y: 0 })
    .hitTestBehavior(HitTestMode.None);
  }
}
