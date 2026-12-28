// Single lazily-mounted off-screen ArkWeb host for both inline and display KaTeX rendering:
// renders formulas serially via `ArkWebRenderBridge`, verifies per-render paint sentinel and
// visible ink on every `webPageSnapshot` `image.PixelMap` before cropping and caching, and
// avoids spawning per-equation WebView instances inside threads or documents.

import { display } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { image } from '@kit.ImageKit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import {
  computeMathSnapshotSize,
  formulaExpectsVisibleInk,
  INLINE_MATH_ACTIVE_KEY,
  InlineMathRequest,
  inlineMathStore,
  MAX_MATH_SNAPSHOT_PIXELS,
  sentinelRgbForToken,
  verifyMathSnapshotBuffer,
} from '../state/InlineMathStore';
import type { SentinelRgb, SnapshotPixelFormat, SnapshotVerifyResult } from '../state/InlineMathStore';
import { ArkWebRenderBridge } from './ArkWebRenderBridge';

const INLINE_MATH_WEB_ID = 'kettu_inline_math_renderer';
const SNAPSHOT_TIMEOUT_MS = 2500;
const SENTINEL_STRIP_VP = 10;
const DEFAULT_STAGE_W = 320;
const DEFAULT_STAGE_H = 88;
const MAX_SNAPSHOT_ATTEMPTS = 3;

@Component
export struct InlineMathHost {
  @StorageProp(INLINE_MATH_ACTIVE_KEY) private active: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') private hostForeground: boolean = true;
  @State private stageW: number = DEFAULT_STAGE_W;
  @State private stageH: number = DEFAULT_STAGE_H;
  private confirmedW: number = 0;
  private confirmedH: number = 0;
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ArkWebRenderBridge = new ArkWebRenderBridge();
  private pageLoaded: boolean = false;
  private draining: boolean = false;
  private disposed: boolean = false;
  private sentinelToken: number = 0;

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

  private onForegroundChanged(): void {
    if (this.hostForeground) {
      this.kickDrain();
    }
  }

  private kickDrain(): void {
    if (this.disposed || !this.pageLoaded || !this.hostForeground || this.draining) return;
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

  private releasePixelMap(pm: image.PixelMap | undefined): void {
    if (pm === undefined) return;
    try {
      void pm.release().catch((): void => {});
    } catch {
      // Ignore duplicate release errors.
    }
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
                this.releasePixelMap(result.imagePixelMap);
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

  private verifyAndCropSnapshot(
    pixelMap: image.PixelMap,
    wVp: number,
    hVp: number,
    totalHVp: number,
    sentinel: SentinelRgb,
    expectsInk: boolean,
  ): SnapshotVerifyResult {
    try {
      const info = pixelMap.getImageInfoSync();
      const imgW = info.size.width;
      const imgH = info.size.height;
      if (imgW <= 0 || imgH <= 0 || imgW * imgH > MAX_MATH_SNAPSHOT_PIXELS) return 'blank';
      const scaleX = imgW / Math.max(1, wVp);
      const scaleY = imgH / Math.max(1, totalHVp);
      const cropH = Math.min(imgH, Math.max(1, Math.round(hVp * scaleY)));
      const sentinelX = Math.floor(3 * scaleX);
      const sentinelY = Math.floor((hVp + 5) * scaleY);

      const byteLen = imgW * imgH * 4;
      const buf = new ArrayBuffer(byteLen);
      let fmt: SnapshotPixelFormat = 'bgra';
      try {
        const area: image.PositionArea = {
          pixels: buf,
          offset: 0,
          stride: imgW * 4,
          region: { x: 0, y: 0, size: { width: imgW, height: imgH } },
        };
        pixelMap.readPixelsSync(area);
        fmt = 'bgra';
      } catch {
        pixelMap.readPixelsToBufferSync(buf);
        fmt = info.pixelFormat === image.PixelMapFormat.RGBA_8888 ? 'rgba' : 'bgra';
      }

      const result = verifyMathSnapshotBuffer(
        new Uint8Array(buf),
        imgW,
        imgH,
        cropH,
        fmt,
        sentinelX,
        sentinelY,
        sentinel,
        expectsInk,
      );
      if (result !== 'ok') {
        return result;
      }
      if (cropH < imgH) {
        pixelMap.cropSync({ x: 0, y: 0, size: { width: imgW, height: cropH } });
      }
      return 'ok';
    } catch {
      return 'blank';
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.draining || this.disposed || !this.pageLoaded || !this.hostForeground) return;
    this.draining = true;
    try {
      while (!this.disposed && this.hostForeground) {
        const req: InlineMathRequest | undefined = inlineMathStore.nextPending();
        if (req === undefined) break;
        await this.renderOne(req);
      }
    } finally {
      this.draining = false;
      if (!this.disposed && (this.stageW > 420 || this.stageH > 140)) {
        // Release oversized off-screen surfaces once wide/tall display equations finish draining.
        this.stageW = DEFAULT_STAGE_W;
        this.stageH = DEFAULT_STAGE_H;
        this.confirmedW = 0;
        this.confirmedH = 0;
      }
    }
  }

  private async renderOne(req: InlineMathRequest): Promise<void> {
    let settled = false;
    try {
      const isDisplay = req.display === true;
      this.sentinelToken += 1;
      const sentinel = sentinelRgbForToken(this.sentinelToken);
      const sentinelCss = `rgb(${sentinel.r},${sentinel.g},${sentinel.b})`;

      const outcome = isDisplay
        ? await this.bridge.renderDisplayMath(req.tex, req.colorHex, req.fontSizeVp, sentinelCss)
        : await this.bridge.renderInlineMath(req.tex, req.colorHex, req.fontSizeVp, sentinelCss);
      if (this.disposed) return;
      if (!outcome.ok) {
        const isParseErr = (outcome.start ?? -1) >= 0;
        if (isParseErr) {
          inlineMathStore.resolveFailed(req.key, outcome.start ?? 0, true, outcome.message);
          settled = true;
        } else if (!this.hostForeground) {
          // App moved to background while rendering: requeue cleanly without burning transient retries.
          return;
        } else {
          inlineMathStore.resolveTransientFailure(req);
          settled = true;
        }
        return;
      }

      const maxW = isDisplay ? 4096 : 1024;
      const maxH = isDisplay ? 2048 : 256;
      const minW = isDisplay ? 12 : 6;
      const minH = isDisplay ? 16 : 10;
      const rawW = Math.ceil(outcome.width ?? 16);
      const rawH = Math.ceil(outcome.height ?? 18);
      if (rawW > maxW || rawH > maxH) {
        inlineMathStore.resolveSourceFallback(req.key);
        settled = true;
        return;
      }
      const w = Math.max(minW, rawW);
      const h = Math.max(minH, rawH);
      const totalH = h + SENTINEL_STRIP_VP;
      const density = this.screenDensity();
      const snapSize = computeMathSnapshotSize(w, totalH, density);
      if (snapSize === undefined) {
        // Formula exceeds the snapshot pixel budget: render readable source text instead of allocating a giant bitmap.
        inlineMathStore.resolveSourceFallback(req.key);
        settled = true;
        return;
      }

      if (w > this.stageW || totalH > this.stageH) {
        this.stageW = Math.max(this.stageW, w);
        this.stageH = Math.max(this.stageH, totalH);
      }
      if (w > this.confirmedW || totalH > this.confirmedH) {
        const requestedW = this.stageW;
        const requestedH = this.stageH;
        const paintOutcome = await this.bridge.waitForPaint(requestedW, requestedH);
        if (this.disposed) return;
        if (!paintOutcome.ok) {
          if (!this.hostForeground) return;
          inlineMathStore.resolveTransientFailure(req);
          settled = true;
          return;
        }
        this.confirmedW = Math.max(this.confirmedW, requestedW, paintOutcome.width ?? 0);
        this.confirmedH = Math.max(this.confirmedH, requestedH, paintOutcome.height ?? 0);
      }

      const pxW = snapSize.pxW;
      const pxTotalH = snapSize.pxTotalH;
      const expectsInk = formulaExpectsVisibleInk(req.tex);

      let verifiedMap: image.PixelMap | undefined = undefined;
      for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt++) {
        if (this.disposed || !this.hostForeground) break;
        if (attempt > 0) {
          await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 65);
          });
          if (this.disposed || !this.hostForeground) break;
        }
        const candidate = await this.captureSnapshot(pxW, pxTotalH);
        if (this.disposed) {
          this.releasePixelMap(candidate);
          return;
        }
        if (candidate === undefined) continue;
        const check = this.verifyAndCropSnapshot(candidate, w, h, totalH, sentinel, expectsInk);
        if (check === 'ok') {
          verifiedMap = candidate;
          break;
        }
        this.releasePixelMap(candidate);
      }

      if (this.disposed) {
        this.releasePixelMap(verifiedMap);
        return;
      }
      if (!this.hostForeground && verifiedMap === undefined) {
        return;
      }
      if (verifiedMap !== undefined) {
        inlineMathStore.resolveReady(req.key, verifiedMap, w, h);
        settled = true;
      } else {
        // Snapshot failure degrades gracefully to readable source text and schedules bounded retries while retained.
        inlineMathStore.resolveTransientFailure(req);
        settled = true;
      }
    } catch {
      if (!this.disposed && this.hostForeground) {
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
