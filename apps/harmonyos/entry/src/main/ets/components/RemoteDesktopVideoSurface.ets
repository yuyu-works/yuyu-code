import { image } from '@kit.ImageKit';
import { REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES, TrackpadViewport } from '@yuyu/kit';
import type { RemoteDesktopVideoPacket } from '@yuyu/kit';
import { createDecoder, VideoDecoder, DecoderStatus } from 'libyuyu_rd_native.so';
import type { DesktopRect } from '../state/RemoteDesktopLayout';

type PresentVideo = (width: number, height: number, pixels?: image.PixelMap) => void;

function validSize(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16777216;
}

function releasePixels(pixels?: image.PixelMap): void {
  if (pixels !== undefined) void pixels.release().catch((): void => {});
}

export class RemoteDesktopVideoController extends XComponentController {
  onDecodeFailed?: () => void;
  onMediaOverflow?: () => void;
  onDecoderDrained?: () => void;
  onSurfaceLost?: () => void;
  onDecoded?: (seq: number, decodeMs: number) => void;
  onHardwareDecoderUnavailable?: () => void;
  onResolutionLimit?: () => void;
  onVideoSizeChanged?: (width: number, height: number) => void;

  private present?: PresentVideo;
  private firstFrame?: () => void;
  private surfaceId: string = '';
  private decoder?: VideoDecoder;
  private submittedPictures: number = 0;
  private beforeWake: number = 0;
  private config?: RemoteDesktopVideoPacket;
  private timer: number = -1;
  private depth: number = 0;
  private needsKeyframe: boolean = false;
  private unavailable: boolean = false;
  private oversized: boolean = false;
  private jpegSizeFailures: number = 0;
  private closed: boolean = false;
  private width: number = 0;
  private height: number = 0;
  private pixels?: image.PixelMap;
  private pending?: RemoteDesktopVideoPacket;
  private jpegMode: boolean = false;
  private decodingJpeg: boolean = false;
  private generation: number = 0;
  private holding: boolean = false;

  bindOutput(present: PresentVideo): void {
    this.present = present;
    if (validSize(this.width, this.height)) present(this.width, this.height, this.pixels);
  }

  unbindOutput(present: PresentVideo): void {
    if (this.present !== present) return;
    this.present = undefined;
    this.onSurfaceDestroyed(this.surfaceId);
  }

  onSurfaceCreated(surfaceId: string): void {
    if (this.closed || !surfaceId || !this.present) return;
    if (this.surfaceId) this.onSurfaceDestroyed(this.surfaceId);
    this.surfaceId = surfaceId;
    if (!this.jpegMode && this.config !== undefined) {
      this.needsKeyframe = true;
      this.submitAvc(this.config);
    } else {
      this.startJpeg();
    }
  }

  onSurfaceDestroyed(surfaceId: string): void {
    if (this.surfaceId !== surfaceId) return;
    this.surfaceId = '';
    this.stopDecoder();
    this.clearJpeg();
    if (!this.closed && surfaceId) this.onSurfaceLost?.();
    if (!this.closed) this.onDecoderDrained?.();
  }

  // Discard queued compressed pictures without clearing the rendered surface.
  discardPictures(): void {
    this.config = undefined;
    this.stopDecoder();
  }

  holdPicture(): void {
    this.holding = true;
    this.firstFrame = undefined;
    this.generation++;
    this.pending = undefined;
    this.config = undefined;
    this.stopDecoder();
  }

  resetDisplay(presented: () => void, waking: boolean = false): void {
    if (this.closed) return;
    if (waking) {
      // The first new picture can be a delta. Keep its references but exclude queued output.
      this.beforeWake = this.submittedPictures;
    } else {
      this.stopDecoder();
      this.config = undefined;
    }
    this.clearJpeg(this.holding || waking);
    this.jpegSizeFailures = 0;
    this.firstFrame = presented;
  }

  private didPresent(): void {
    this.holding = false;
    this.beforeWake = 0;
    const callback = this.firstFrame;
    this.firstFrame = undefined;
    callback?.();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.firstFrame = undefined;
    this.config = undefined;
    this.onSurfaceDestroyed(this.surfaceId);
    this.present = undefined;
  }

  decoderQueueDepth(): number {
    // Reading the depth from an ACK callback must not consume native events recursively.
    return this.depth + (this.decodingJpeg ? 1 : 0) + (this.pending !== undefined ? 1 : 0);
  }

  submit(packet: RemoteDesktopVideoPacket): void {
    if (this.closed) return;
    if (packet.width > 8192 || packet.height > 8192 || packet.width * packet.height > 16777216) {
      this.resolutionLimit();
      return;
    }
    if (this.oversized && packet.kind !== 'config' && packet.kind !== 'jpeg') return;
    if (packet.kind !== 'jpeg') this.jpegSizeFailures = 0;
    if (packet.kind === 'config') this.oversized = false;
    if (!packet.payload.length || packet.payload.length > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES) {
      this.onDecodeFailed?.();
      return;
    }
    if (packet.kind === 'jpeg') {
      if (!this.jpegMode) {
        this.jpegMode = true;
        this.stopDecoder();
      }
      this.pending = packet;
      this.startJpeg();
      return;
    }
    if (this.unavailable) return;
    if (this.jpegMode) {
      this.jpegMode = false;
      if (!this.holding) this.clearJpeg();
      // A JPEG interlude can end with a keyframe using the previous configuration.
      if (this.surfaceId && packet.kind !== 'config' && this.config !== undefined) {
        this.submitAvc(this.config);
      }
    }
    // A key can start a clean decoder even if earlier packets were dropped without output.
    if (this.beforeWake > 0 && (packet.kind === 'config' || packet.kind === 'key')) {
      this.stopDecoder();
      if (packet.kind === 'key' && this.surfaceId && this.config) this.submitAvc(this.config);
    }
    if (packet.kind === 'config') this.config = packet;
    if (this.surfaceId && !this.unavailable) this.submitAvc(packet);
  }

  private resolutionLimit(): void {
    if (this.oversized) return;
    this.oversized = true;
    this.config = undefined;
    this.stopDecoder();
    this.clearJpeg();
    this.onResolutionLimit?.();
  }

  private submitAvc(packet: RemoteDesktopVideoPacket): void {
    if (!this.decoder) {
      try {
        this.decoder = createDecoder(this.surfaceId);
      } catch {
        this.disableDecoder();
        return;
      }
      this.timer = setInterval((): void => this.pollDecoder(), 16);
    }
    const kind = packet.kind === 'config' ? 1 : packet.kind === 'key' ? 2 : 3;
    try {
      const accepted = this.onDecoded && packet.kind !== 'config' ?
        this.decoder.submit(kind, packet.width, packet.height, packet.timestampUs, packet.payload, packet.seq) :
        this.decoder.submit(kind, packet.width, packet.height, packet.timestampUs, packet.payload);
      if (accepted === 'overflow') {
        this.onMediaOverflow?.();
      } else if (accepted) {
        this.depth++;
        if (packet.kind !== 'config') this.submittedPictures++;
        if (packet.kind === 'key') this.needsKeyframe = false;
      } else {
        this.needsKeyframe = true;
      }
    } catch {
      this.needsKeyframe = true;
    }
  }

  private pollDecoder(): void {
    const decoder = this.decoder;
    if (!decoder) return;
    let status: DecoderStatus;
    try {
      status = decoder.poll();
    } catch {
      this.disableDecoder();
      return;
    }
    if (status.unavailable) {
      this.disableDecoder();
      return;
    }
    const drained = status.depth < this.depth;
    this.depth = status.depth;
    if (validSize(status.width, status.height) && (status.width !== this.width || status.height !== this.height)) {
      this.show(status.width, status.height);
    }
    if (decoder !== this.decoder) return;
    if (status.rendered > 0 && this.firstFrame && (this.beforeWake === 0 || status.completed > this.beforeWake)) {
      if (this.holding) this.clearJpeg();
      this.didPresent();
    }
    if (status.needsKeyframe || this.needsKeyframe) {
      this.needsKeyframe = false;
      this.onDecodeFailed?.();
    }
    if (drained) this.onDecoderDrained?.();
    if (status.decodedSeq !== undefined && status.decodeMs !== undefined) {
      this.onDecoded?.(status.decodedSeq, status.decodeMs);
    }
  }

  private stopDecoder(): void {
    if (this.timer >= 0) clearInterval(this.timer);
    this.timer = -1;
    this.needsKeyframe = false;
    this.depth = 0;
    this.submittedPictures = 0;
    this.beforeWake = 0;
    const decoder = this.decoder;
    this.decoder = undefined;
    decoder?.close();
  }

  private disableDecoder(): void {
    this.unavailable = true;
    this.config = undefined;
    this.stopDecoder();
    this.onDecoderDrained?.();
    this.onHardwareDecoderUnavailable?.();
  }

  private show(width: number, height: number, pixels?: image.PixelMap): void {
    const changed = width !== this.width || height !== this.height;
    const previous = this.pixels;
    this.pixels = pixels;
    this.width = width;
    this.height = height;
    this.present?.(width, height, pixels);
    releasePixels(previous);
    if (changed) this.onVideoSizeChanged?.(width, height);
  }

  private clearJpeg(keepPicture: boolean = false): void {
    this.generation++;
    this.pending = undefined;
    if (!keepPicture && this.pixels) this.show(this.width, this.height);
  }

  // One asynchronous decode and one replaceable pending frame, even across remounts.
  private startJpeg(): void {
    if (!this.surfaceId || this.decodingJpeg || !this.pending) return;
    const packet = this.pending;
    this.pending = undefined;
    this.decodingJpeg = true;
    void this.decodeJpeg(packet.payload, this.generation);
  }

  private async decodeJpeg(bytes: Uint8Array, generation: number): Promise<void> {
    let source: image.ImageSource | undefined = undefined;
    try {
      const data = bytes.byteOffset === 0 && bytes.length === bytes.buffer.byteLength
        ? bytes.buffer as ArrayBuffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      source = image.createImageSource(data);
      const info = await source.getImageInfo(0);
      if (generation !== this.generation) return;
      // Check the encoded dimensions before decoding, regardless of the wire hints.
      if (info.mimeType === 'image/jpeg' && info.size.width > 0 && info.size.height > 0 &&
        !validSize(info.size.width, info.size.height)) {
        // A single corrupt JPEG may disagree with otherwise valid wire dimensions.
        if (++this.jpegSizeFailures < 2) throw new Error('Invalid desktop JPEG size');
        this.resolutionLimit();
        return;
      }
      if (info.mimeType !== 'image/jpeg' || !validSize(info.size.width, info.size.height)) {
        throw new Error('Invalid desktop JPEG');
      }
      const pixels = await source.createPixelMap({ desiredDynamicRange: image.DecodingDynamicRange.SDR });
      if (generation === this.generation) {
        this.oversized = false;
        this.jpegSizeFailures = 0;
        this.show(info.size.width, info.size.height, pixels);
        if (generation === this.generation) this.didPresent();
      }
      else releasePixels(pixels);
    } catch {
      if (generation === this.generation) this.onDecodeFailed?.();
    } finally {
      if (source) await source.release().catch((): void => {});
      this.decodingJpeg = false;
      this.startJpeg();
      if (this.surfaceId) this.onDecoderDrained?.();
    }
  }
}

@Component
export struct RemoteDesktopVideoSurface {
  controller: RemoteDesktopVideoController = new RemoteDesktopVideoController();
  // Where the video is without zoom.
  @Prop picture: DesktopRect;
  @Prop viewport: TrackpadViewport = new TrackpadViewport();
  @State private pixels: image.PixelMap | undefined = undefined;

  private present: PresentVideo = (_width: number, _height: number, pixels?: image.PixelMap): void => {
    this.pixels = pixels;
  };

  aboutToAppear(): void {
    this.controller.bindOutput(this.present);
  }

  aboutToDisappear(): void {
    this.controller.unbindOutput(this.present);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Stack() {
        XComponent({ type: XComponentType.SURFACE, controller: this.controller })
          .width('100%').height('100%').backgroundColor(Color.Black)
        if (this.pixels !== undefined) {
          Image(this.pixels).width('100%').height('100%').objectFit(ImageFit.Fill)
        }
      }
      .width(this.picture.width).height(this.picture.height)
      .position({ x: this.picture.x, y: this.picture.y })
      .scale({ x: this.viewport.zoom, y: this.viewport.zoom })
      .translate({
        x: (0.5 - this.viewport.panX) * this.picture.width * this.viewport.zoom,
        y: (0.5 - this.viewport.panY) * this.picture.height * this.viewport.zoom,
      })
    }
    .width('100%').height('100%').clip(true).backgroundColor(Color.Black)
  }
}
