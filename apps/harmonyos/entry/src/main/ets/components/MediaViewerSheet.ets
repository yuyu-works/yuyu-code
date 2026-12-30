// Full-screen MediaViewer (Pinch-Zoom & Pan ZoomableImage keyed by stable MediaItem.sourceKey per PR #85),
// AudioClipView (36-bar seek waveform + AVPlayer + speed cycle), VideoPreviewView (media.read chunked),
// and LocalFilePreviewSheet (line jump + Markdown Reading/Source toggle).

import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { media } from '@kit.MediaKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import {
  mediaDisplayName,
  mediaProbeOrder,
  parseMarkdown,
  utf8Decode,
  visibleMediaViewerItems,
} from '@yuyu/kit';
import type { MarkdownBlock, MarkdownSpan, MediaItem } from '@yuyu/kit';
import { SIDE_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { resolveMediaSwipeDelta } from '../state/AttachmentPreview';
import type { DraftImageReader } from '../state/AttachmentPreview';
import { formatMediaSaveFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { svgToPngDataUrl } from '../state/BotAvatarPixels';
import { linkIconCacheRoot } from '../state/DeviceCacheStore';
import { readOrientation, writeOrientation } from '../state/MainWindow';
import { MEDIA_CONTROLS_TOP, mediaVideoBox } from '../state/MediaViewerLayout';
import {
  decodeFlexibleBase64,
  mediaBytesToDataUrl,
} from '../state/MediaProtocol';
import type { MediaReadResult } from '../state/MediaProtocol';
import { isGallerySvg } from '../state/ReplyGalleryCache';
import { RemoteDesktopOrientation } from '../state/RemoteDesktopOrientation';
import type { HostFileContent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { yuyuMediaPreviewStrings } from '../yuyu/YuyuMediaPreviewText';
import type { YuyuMediaPreviewStrings } from '../yuyu/YuyuMediaPreviewText';
import { YuyuIcon } from './YuyuIcon';
import { saveMediaBytesToDeviceResult } from './ThreadMediaCards';
import { showAppToast, ToastOverlay } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { minTouchRegion } from '../theme/TouchRegion';

const VIEWER_BG: string = '#000000';
const VIEWER_INK: string = '#EAEAEA';
const VIEWER_MUTED: string = '#979797';
const ZOOM_MIN: number = 1.0;
const ZOOM_MAX: number = 4.0;
const AUDIO_SPEEDS: number[] = [1, 1.25, 1.5, 2, 0.75];

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatAudioClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function writeTempMediaFile(key: string, ext: string, bytes: Uint8Array): string | null {
  const root = linkIconCacheRoot();
  if (root.length === 0) return null;
  const baseDir = root.replace(/\/link-icons\/?$/, '') + '/media-tmp';
  try {
    if (!fileIo.accessSync(baseDir)) fileIo.mkdirSync(baseDir);
  } catch {
    try { fileIo.mkdirSync(baseDir); } catch { /* ignore */ }
  }
  const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-64);
  const fullPath = `${baseDir}/${safe}.${ext}`;
  try {
    const f = fileIo.openSync(fullPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      fileIo.writeSync(f.fd, bytes.buffer as ArrayBuffer);
    } finally {
      fileIo.closeSync(f);
    }
    return fullPath;
  } catch {
    return null;
  }
}

function extensionForMime(mime: string, name: string): string {
  const dot = name.lastIndexOf('.');
  const suffix = dot > 0 ? name.slice(dot + 1) : '';
  if (/^[a-zA-Z0-9]{1,16}$/.test(suffix)) return suffix.toLowerCase();
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('quicktime')) return 'mov';
  if (mime.includes('mpeg')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('aac') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg')) return 'jpg';
  return 'bin';
}

// MARK: - Pinch-Zoom & Pan Image Slot (keyed by stable MediaItem.sourceKey per PR #85)

@Component
export struct ZoomableImageSlot {
  @Prop imageSrc: string = '';
  @Prop imageAlt: string = '';
  @Prop canSwipe: boolean = false;
  @Prop @Watch('onExternalZoomCmd') zoomCommandSeq: number = 0;
  @Prop zoomCommandKind: 'none' | 'in' | 'out' | 'fit' = 'none';
  @State private scaleVal: number = 1.0;
  @State private offsetX: number = 0;
  @State private offsetY: number = 0;
  @State private swipeDragX: number = 0;
  private pinchBaseScale: number = 1.0;
  private panBaseX: number = 0;
  private panBaseY: number = 0;
  private panStartedZoomed: boolean = false;
  private pinchActive: boolean = false;
  private panSawPinch: boolean = false;
  onScaleChanged: (scale: number) => void = () => {};
  onInteractingChanged: (interacting: boolean) => void = () => {};
  onSwipeStep: (delta: number) => void = () => {};

  onExternalZoomCmd(): void {
    if (this.zoomCommandKind === 'in') {
      this.applyScale(Math.min(ZOOM_MAX, this.scaleVal * 1.5));
    } else if (this.zoomCommandKind === 'out') {
      this.applyScale(Math.max(ZOOM_MIN, this.scaleVal / 1.5));
    } else if (this.zoomCommandKind === 'fit') {
      this.applyScale(ZOOM_MIN);
    }
  }

  private applyScale(next: number): void {
    const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next));
    this.scaleVal = clamped;
    if (clamped <= 1.01) {
      this.offsetX = 0;
      this.offsetY = 0;
    } else {
      this.swipeDragX = 0;
    }
    this.onScaleChanged(clamped);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Image(this.imageSrc)
        .width('100%')
        .height('100%')
        .objectFit(ImageFit.Contain)
        .accessibilityText(this.imageAlt)
        .scale({ x: this.scaleVal, y: this.scaleVal })
        .translate({ x: this.scaleVal > 1.01 ? this.offsetX : this.swipeDragX, y: this.offsetY });
    }
    .width('100%')
    .height('100%')
    .clip(true)
    .gesture(
      GestureGroup(
        GestureMode.Parallel,
        TapGesture({ count: 2 }).onAction((): void => {
          this.applyScale(this.scaleVal > 1.05 ? 1.0 : 2.5);
        }),
        PinchGesture({ fingers: 2 })
          .onActionStart((): void => {
            this.pinchActive = true;
            this.panSawPinch = true;
            this.swipeDragX = 0;
            this.pinchBaseScale = this.scaleVal;
            this.onInteractingChanged(true);
          })
          .onActionUpdate((event: GestureEvent): void => {
            this.panSawPinch = true;
            this.applyScale(this.pinchBaseScale * event.scale);
          })
          .onActionEnd((): void => {
            this.pinchActive = false;
            this.onInteractingChanged(false);
          })
          .onActionCancel((): void => {
            this.pinchActive = false;
            this.onInteractingChanged(false);
          }),
        PanGesture({ fingers: 1 })
          .onActionStart((): void => {
            this.panStartedZoomed = this.scaleVal > 1.01;
            this.panSawPinch = this.pinchActive;
            this.panBaseX = this.offsetX;
            this.panBaseY = this.offsetY;
            this.swipeDragX = 0;
            if (this.panStartedZoomed || this.canSwipe) this.onInteractingChanged(true);
          })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.pinchActive || this.panSawPinch) return;
            if (this.panStartedZoomed && this.scaleVal > 1.01) {
              const limit = 240 * (this.scaleVal - 1);
              this.offsetX = Math.max(-limit, Math.min(limit, this.panBaseX + event.offsetX));
              this.offsetY = Math.max(-limit, Math.min(limit, this.panBaseY + event.offsetY));
            } else if (!this.panStartedZoomed && this.canSwipe && this.scaleVal <= 1.01) {
              if (Math.abs(event.offsetX) >= Math.abs(event.offsetY)) {
                this.swipeDragX = Math.max(-120, Math.min(120, event.offsetX * 0.45));
              }
            }
          })
          .onActionEnd((event: GestureEvent): void => {
            const wasZoomed = this.panStartedZoomed;
            const sawPinch = this.panSawPinch;
            this.panStartedZoomed = false;
            this.panSawPinch = false;
            this.swipeDragX = 0;
            this.onInteractingChanged(false);
            if (!wasZoomed && !sawPinch && !this.pinchActive && this.canSwipe && this.scaleVal <= 1.01) {
              const delta = resolveMediaSwipeDelta(event.offsetX, event.offsetY);
              if (delta !== 0) this.onSwipeStep(delta);
            }
          })
          .onActionCancel((): void => {
            this.panStartedZoomed = false;
            this.panSawPinch = false;
            this.swipeDragX = 0;
            this.onInteractingChanged(false);
          }),
      ),
    );
  }
}

// MARK: - Audio Clip Player (36-bar seek waveform + AVPlayer + speed cycle)

@Component
export struct AudioClipView {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop filePath: string = '';
  @Prop sessionId: string = '';
  @Prop carriedBase64: string = '';
  @Prop mimeType: string = 'audio/mpeg';
  @Prop displayName: string = '';
  @Prop palette: ThemePalette;
  @Prop zh: boolean = false;
  @State private loading: boolean = false;
  @State private playing: boolean = false;
  @State private durationMs: number = 0;
  @State private positionMs: number = 0;
  @State private speedIndex: number = 0;
  @State private errorText: string = '';
  @State private localPath: string = '';
  private player: media.AVPlayer | null = null;
  private peaks: number[] = [
    0.25, 0.45, 0.7, 0.55, 0.9, 0.65, 0.4, 0.8, 0.95, 0.6, 0.35, 0.5,
    0.75, 0.85, 0.5, 0.3, 0.65, 0.9, 0.7, 0.45, 0.6, 0.8, 0.5, 0.35,
    0.55, 0.85, 0.95, 0.65, 0.4, 0.7, 0.55, 0.35, 0.6, 0.45, 0.3, 0.2,
  ];

  aboutToDisappear(): void {
    void this.releasePlayer();
  }

  private async releasePlayer(): Promise<void> {
    const p = this.player;
    this.player = null;
    this.playing = false;
    if (p !== null) {
      try { await p.release(); } catch { /* ignore */ }
    }
  }

  private async ensurePrepared(): Promise<boolean> {
    if (this.localPath.length > 0 && this.player !== null) return true;
    this.loading = true;
    this.errorText = '';
    try {
      let bytes: Uint8Array | null = null;
      let mime = this.mimeType;
      if (this.carriedBase64.length > 0) {
        bytes = decodeFlexibleBase64(this.carriedBase64);
      } else if (this.hostId.length > 0 && this.filePath.length > 0) {
        const res = await this.store.readMediaFile(
          this.hostId,
          this.projectPath,
          this.filePath,
          this.sessionId.length > 0 ? this.sessionId : undefined,
        );
        if (res.kind !== 'granted' || res.bytes === undefined) {
          this.errorText = this.zh ? '无法读取音频文件' : 'Audio unavailable';
          return false;
        }
        bytes = res.bytes;
        if (res.media?.mimeType) mime = res.media.mimeType;
      }
      if (bytes === null || bytes.length === 0) {
        this.errorText = this.zh ? '音频内容为空' : 'Empty audio';
        return false;
      }
      const ext = extensionForMime(mime, this.displayName || this.filePath);
      const written = writeTempMediaFile(this.filePath || this.displayName || 'audio', ext, bytes);
      if (written === null) {
        this.errorText = this.zh ? '无法缓存音频' : 'Could not cache audio';
        return false;
      }
      this.localPath = written;
      const p = await media.createAVPlayer();
      this.player = p;
      p.on('timeUpdate', (t: number): void => {
        this.positionMs = t;
      });
      p.on('durationUpdate', (d: number): void => {
        this.durationMs = d;
      });
      p.on('stateChange', (state: string): void => {
        if (state === 'initialized') {
          void p.prepare();
        } else if (state === 'prepared') {
          void p.play();
        } else if (state === 'playing') {
          this.playing = true;
        } else if (state === 'paused' || state === 'stopped') {
          this.playing = false;
        } else if (state === 'completed') {
          this.playing = false;
          this.positionMs = this.durationMs;
        }
      });
      p.on('error', (): void => {
        this.playing = false;
        this.errorText = this.zh ? '当前设备无法播放此音频格式。' : "This sound's format can't be played here.";
      });
      const fdFile = fileIo.openSync(written, fileIo.OpenMode.READ_ONLY);
      p.url = `fd://${fdFile.fd}`;
      return true;
    } catch {
      this.errorText = this.zh ? '音频播放失败' : 'Playback failed';
      return false;
    } finally {
      this.loading = false;
    }
  }

  private async togglePlay(): Promise<void> {
    if (this.loading) return;
    if (this.player !== null && this.playing) {
      try { await this.player.pause(); } catch { /* ignore */ }
      this.playing = false;
      return;
    }
    if (this.player !== null && this.localPath.length > 0) {
      try { await this.player.play(); } catch { /* ignore */ }
      return;
    }
    await this.ensurePrepared();
  }

  private cycleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % AUDIO_SPEEDS.length;
    const rate = AUDIO_SPEEDS[this.speedIndex];
    if (this.player !== null) {
      let speedEnum = media.PlaybackSpeed.SPEED_FORWARD_1_00_X;
      if (rate === 0.75) speedEnum = media.PlaybackSpeed.SPEED_FORWARD_0_75_X;
      else if (rate === 1.25) speedEnum = media.PlaybackSpeed.SPEED_FORWARD_1_25_X;
      else if (rate === 1.5) speedEnum = media.PlaybackSpeed.SPEED_FORWARD_1_50_X;
      else if (rate === 2) speedEnum = media.PlaybackSpeed.SPEED_FORWARD_2_00_X;
      try { this.player.setSpeed(speedEnum); } catch { /* ignore */ }
    }
  }

  private seekToIndex(barIndex: number): void {
    if (this.player === null || this.durationMs <= 0) return;
    const target = Math.floor((barIndex / this.peaks.length) * this.durationMs);
    try { this.player.seek(target); } catch { /* ignore */ }
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: 10 }) {
        Stack() {
          if (this.loading) {
            TurnDots({ phase: 'read', color: this.palette.onFill, dotGridSize: 14 });
          } else {
            YuyuIcon({ icon: this.playing ? 'pause' : 'play', iconSize: 15, tint: this.palette.onFill });
          }
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.inkFill)
        .onClick((): void => { void this.togglePlay(); });

        Row({ space: 2 }) {
          ForEach(this.peaks, (peak: number, idx: number) => {
            Column()
              .width(2.5)
              .height(4 + Math.round(peak * 20))
              .borderRadius(1.5)
              .backgroundColor(this.durationMs > 0 && (idx / this.peaks.length) <= (this.positionMs / this.durationMs)
                ? this.palette.control
                : this.palette.lineStrong)
              .onClick((): void => this.seekToIndex(idx));
          }, (_p: number, idx: number): string => `bar-${idx}`);
        }
        .layoutWeight(1)
        .height(28)
        .alignItems(VerticalAlign.Center);

        Text(formatAudioClock(this.playing || this.positionMs > 0 ? this.positionMs : this.durationMs))
          .fontSize(11)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3);

        Text(`${AUDIO_SPEEDS[this.speedIndex]}×`)
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 6, right: 6, top: 3, bottom: 3 })
          .borderRadius(8)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.cycleSpeed());
      }
      .width('100%')
      .constraintSize({ maxWidth: 420 })
      .height(52)
      .padding({ left: 10, right: 10 })
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.6, color: this.palette.line })
      .alignItems(VerticalAlign.Center);

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(11)
          .fontColor(this.palette.danger);
      } else if ((this.displayName || this.filePath).length > 0) {
        Text(this.displayName || mediaDisplayName(this.filePath))
          .fontSize(11)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .alignItems(HorizontalAlign.Start);
  }
}

// MARK: - Full-Screen MediaViewer Sheet (PR #85 stable MediaItem.sourceKey pager)

interface LoadedSlotState {
  status: 'loading' | 'ready' | 'error';
  dataUrl?: string;
  originalBytes?: Uint8Array;
  previewOnly?: boolean;
  videoFilePath?: string;
  width?: number;
  height?: number;
  size?: number;
  errorText?: string;
  retryable?: boolean;
}

function previewFileName(name: string, url: string): string {
  const match = /^data:image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);/i.exec(url);
  if (match === null) return name;
  const format = match[1].toLowerCase();
  const ext = format === 'jpeg' ? 'jpg' : (format.endsWith('icon') ? 'ico' : format);
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name) + '.' + ext;
}

@Component
export struct MediaViewerSheet {
  store: AppStore | undefined = undefined;
  @Prop hostId: string = '';
  @Prop @Watch('onConnectionChanged') online: boolean = true;
  @Prop @Watch('onItemsChanged') items: MediaItem[] = [];
  readDraftImage?: DraftImageReader;
  private draftLoads: Map<string, MediaItem> = new Map();
  @Prop initialSourceKey: string = '';
  @Prop zh: boolean = false;
  @Prop palette: ThemePalette;
  @Prop topSafeInset: number = 0;
  @StorageProp(SIDE_INSET_KEY) sideInset: number = 0;
  @Prop allowSave: boolean = true;
  @State private currentSourceKey: string = '';
  @State private goneKeys: string[] = [];
  @State private pendingGoneKeys: string[] = [];
  @State private interacting: boolean = false;
  @State private loadedRev: number = 0;
  @State private zoomSeq: number = 0;
  @State private zoomKind: 'none' | 'in' | 'out' | 'fit' = 'none';
  @State private currentScale: number = 1.0;
  @State private landscapeMode: boolean = false;
  @State private savingMedia: boolean = false;
  private slotStates: Map<string, LoadedSlotState> = new Map();
  private alive: boolean = false;
  private orientation: RemoteDesktopOrientation<window.Orientation> = new RemoteDesktopOrientation<window.Orientation>({
    follow: window.Orientation.AUTO_ROTATION_UNSPECIFIED,
    portrait: window.Orientation.USER_ROTATION_PORTRAIT,
    landscape: window.Orientation.AUTO_ROTATION_LANDSCAPE,
    read: readOrientation,
    write: writeOrientation,
  });
  onClose: () => void = () => {};
  onShowInFiles: (path: string) => void = () => {};
  onCurrentKeyChange: (key: string) => void = () => {};

  onConnectionChanged(): void {
    if (!this.alive || !this.online) return;
    this.slotStates.forEach((state: LoadedSlotState, key: string): void => {
      if (state.previewOnly) this.slotStates.delete(key);
    });
    void this.loadActiveAndNeighbors(true);
  }

  onItemsChanged(): void {
    // An upload can acquire a host record while the picker URI is still being checked.
    this.draftLoads.forEach((old: MediaItem, key: string): void => {
      if (!this.items.some((row: MediaItem): boolean => row.sourceKey === key && row.attachmentId === old.attachmentId)) {
        this.draftLoads.delete(key);
        this.slotStates.delete(key);
      }
    });
    if (this.alive) void this.loadActiveAndNeighbors();
  }

  aboutToAppear(): void {
    this.alive = true;
    this.currentSourceKey = this.initialSourceKey || (this.items[0]?.sourceKey ?? '');
    void this.loadActiveAndNeighbors();
    void this.probeRemainingInBackground();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.draftLoads.clear();
    this.slotStates.clear();
    this.orientation.leave();
  }

  private setLandscape(on: boolean): void {
    this.landscapeMode = on;
    if (on) this.orientation.turn(true);
    else this.orientation.leave();
  }

  private async saveActiveMedia(): Promise<void> {
    const item = this.currentItem();
    if (item === undefined || this.savingMedia) return;
    const state = this.slotStateOf(item.sourceKey);
    if (state.status !== 'ready') return;
    const lang = this.zh ? 'zh-CN' : 'en';
    this.savingMedia = true;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      let bytes: Uint8Array | null = null;
      if (state.videoFilePath !== undefined && state.videoFilePath.length > 0) {
        const f = fileIo.openSync(state.videoFilePath, fileIo.OpenMode.READ_ONLY);
        try {
          const st = fileIo.statSync(f.fd);
          const buf = new ArrayBuffer(st.size);
          fileIo.readSync(f.fd, buf);
          bytes = new Uint8Array(buf);
        } finally {
          fileIo.closeSync(f);
        }
      } else if (state.originalBytes !== undefined) {
        bytes = state.originalBytes;
      } else if (state.dataUrl !== undefined) {
        const comma = state.dataUrl.indexOf(',');
        if (comma >= 0) {
          bytes = decodeFlexibleBase64(state.dataUrl.substring(comma + 1));
        }
      }
      if (bytes === null || bytes.byteLength === 0) {
        showAppToast(
          formatMediaSaveFailure(item.mediaKind, new Error('empty_media'), lang),
          '',
          undefined,
          'alert',
          4.5,
        );
        return;
      }
      const fallbackName = item.mediaKind === 'video' ? 'video.mp4' : 'image.png';
      const original = item.name.length > 0 ? item.name : fallbackName;
      const name = state.previewOnly ? previewFileName(original, state.dataUrl ?? '') : original;
      const res = await saveMediaBytesToDeviceResult(ctx, name, bytes, lang);
      if (res.status === 'failed') {
        showAppToast(
          formatMediaSaveFailure(item.mediaKind, res.error, lang),
          '',
          undefined,
          'alert',
          4.5,
        );
      }
    } catch (error) {
      showAppToast(
        formatMediaSaveFailure(item.mediaKind, error as BotActionError, lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.savingMedia = false;
    }
  }

  private visibleItems(): MediaItem[] {
    return visibleMediaViewerItems(
      this.items,
      new Set<string>(this.goneKeys),
      this.initialSourceKey,
      this.currentSourceKey,
    );
  }

  private currentIndex(): number {
    const list = this.visibleItems();
    const idx = list.findIndex((it: MediaItem): boolean => it.sourceKey === this.currentSourceKey);
    return idx >= 0 ? idx : 0;
  }

  private currentItem(): MediaItem | undefined {
    const list = this.visibleItems();
    return list[this.currentIndex()];
  }

  private hasPager(): boolean {
    return this.visibleItems().length > 1;
  }

  private slotStateOf(key: string): LoadedSlotState {
    // Depend on loadedRev so ArkUI observes updates
    const _rev = this.loadedRev;
    void _rev;
    return this.slotStates.get(key) ?? { status: 'loading' };
  }

  private setSlotState(key: string, next: LoadedSlotState): void {
    this.slotStates.set(key, next);
    this.loadedRev++;
  }

  private async localImageReadable(uri: string): Promise<boolean> {
    try {
      const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
      try {
        const source = image.createImageSource(file.fd);
        try {
          const info = await source.getImageInfo(0);
          return info.size.width > 0 && info.size.height > 0;
        } finally {
          await source.release();
        }
      } finally {
        await fileIo.close(file);
      }
    } catch {
      return false;
    }
  }

  private async loadDraft(item: MediaItem): Promise<void> {
    const host = this.hostId;
    const key = item.sourceKey;
    this.draftLoads.set(key, item);
    const current = (): boolean => this.alive && this.draftLoads.get(key) === item && this.hostId === host &&
      this.items.some((row: MediaItem): boolean => row.sourceKey === key && row.attachmentId === item.attachmentId);
    this.setSlotState(key, { status: 'loading', dataUrl: item.thumb });
    let url: string | undefined;
    if (item.dataUrl && item.dataUrl !== item.thumb && await this.localImageReadable(item.dataUrl)) url = item.dataUrl;
    if (!url && current() && item.attachmentId && this.readDraftImage) {
      try {
        url = await this.readDraftImage(host, item.attachmentId, current);
      } catch { /* Keep the thumbnail when the original is unavailable. */ }
    }
    if (!current()) return;
    if (url || item.thumb) {
      this.setSlotState(key, { status: 'ready', dataUrl: url ?? item.thumb, size: item.size });
    } else {
      this.setSlotState(key, { status: 'error', errorText: this.previewCopy().draftImageUnavailable, retryable: true });
    }
  }

  private showOfflinePreview(item: MediaItem): boolean {
    if (this.online || item.sourceKind !== 'file' || item.mediaKind !== 'image' || !item.thumb) return false;
    this.setSlotState(item.sourceKey, { status: 'ready', dataUrl: item.thumb, previewOnly: true });
    return true;
  }

  private async loadSlot(item: MediaItem, force: boolean = false): Promise<void> {
    const existing = this.slotStates.get(item.sourceKey);
    // Item refreshes and neighboring preloads must leave a failed picture for the retry button.
    if (existing !== undefined && !force && (item.mediaKind === 'image' || existing.status !== 'error')) return;
    if (item.sourceKey.startsWith('draft:')) {
      await this.loadDraft(item);
      return;
    }
    if (this.showOfflinePreview(item)) return;
    this.setSlotState(item.sourceKey, { status: 'loading', dataUrl: item.mediaKind === 'image' ? item.thumb ?? item.dataUrl : undefined });
    try {
      if (item.dataUrl !== undefined && item.dataUrl.length > 0 && item.mediaKind === 'image') {
        this.setSlotState(item.sourceKey, {
          status: 'ready',
          dataUrl: item.dataUrl,
          width: item.width,
          height: item.height,
          size: item.size,
        });
        return;
      }
      if (item.sourceKind === 'blob' && item.sessionId && item.blobHash && this.store !== undefined) {
        const cached = this.store.sessionBlobUrl(item.sessionId, item.blobHash) ?? '';
        const url: string = cached.length > 0
          ? cached
          : await this.store.fetchSessionBlobUrl(item.sessionId, item.blobHash);
        if (!this.alive) return;
        if (url.length > 0) {
          this.setSlotState(item.sourceKey, { status: 'ready', dataUrl: url, width: item.width, height: item.height, size: item.size });
        } else {
          this.setSlotState(item.sourceKey, { status: 'error', errorText: this.zh ? '无法加载图片' : 'Could not load image', retryable: true });
        }
        return;
      }
      if (item.sourceKind === 'carried' && item.dataUrl !== undefined && item.mediaKind === 'video') {
        const comma = item.dataUrl.indexOf(',');
        const b64 = comma >= 0 ? item.dataUrl.slice(comma + 1) : item.dataUrl;
        const bytes = decodeFlexibleBase64(b64);
        if (bytes !== null && bytes.length > 0) {
          const ext = extensionForMime(item.mimeType ?? 'video/mp4', item.name);
          const file = writeTempMediaFile(item.sourceKey, ext, bytes);
          if (file !== null) {
            this.setSlotState(item.sourceKey, { status: 'ready', videoFilePath: file, size: bytes.length });
            return;
          }
        }
      }
      if (item.sourceKind === 'file' && item.path !== undefined && this.store !== undefined) {
        const res: MediaReadResult = await this.store.readMediaFile(
          this.hostId,
          item.projectPath ?? '',
          item.path,
          item.sessionId,
        );
        if (!this.alive) return;
        if (res.kind !== 'granted') {
          const msg = res.kind === 'forbidden'
            ? (this.zh ? '无权读取此文件' : 'This file is outside the project')
            : res.kind === 'not_media'
              ? (this.zh ? '不是媒体文件' : 'Not a media file')
              : (this.zh ? '找不到此媒体文件' : 'Media file not found');
          this.setSlotState(item.sourceKey, { status: 'error', errorText: msg, retryable: res.kind === 'not_found' });
          return;
        }
        const mime = res.media?.mimeType ?? item.mimeType ?? 'image/png';
        if (item.mediaKind === 'video') {
          if (res.bytes !== undefined && res.bytes.length > 0) {
            const ext = extensionForMime(mime, item.name);
            const file = writeTempMediaFile(item.sourceKey, ext, res.bytes);
            if (file !== null) {
              this.setSlotState(item.sourceKey, { status: 'ready', videoFilePath: file, size: res.media?.size ?? res.bytes.length });
              return;
            }
          }
          this.setSlotState(item.sourceKey, { status: 'error', errorText: this.zh ? '无法播放此视频' : 'Could not play video', retryable: true });
          return;
        }
        if (res.bytesBase64 !== undefined && res.bytesBase64.length > 0) {
          let url = mediaBytesToDataUrl(res.bytesBase64, mime);
          let originalBytes: Uint8Array | undefined;
          if (res.bytes !== undefined && isGallerySvg(item.path, mime)) {
            // ArkUI needs a raster preview, but saving the file must preserve the vector source.
            originalBytes = res.bytes;
            const png = await svgToPngDataUrl(utf8Decode(res.bytes)).catch((): string => '');
            if (!this.alive) return;
            if (png.length > 0) url = png;
          }
          this.setSlotState(item.sourceKey, {
            status: 'ready',
            dataUrl: url,
            originalBytes,
            width: res.media?.width,
            height: res.media?.height,
            size: res.media?.size ?? res.length,
          });
          return;
        }
      }
      this.setSlotState(item.sourceKey, { status: 'error', errorText: this.zh ? '暂不支持预览此媒体' : 'Preview unavailable', retryable: false });
    } catch {
      if (!this.alive || this.showOfflinePreview(item)) return;
      this.setSlotState(item.sourceKey, { status: 'error', errorText: this.zh ? '加载失败' : 'Failed to load', retryable: true });
    }
  }

  private async loadActiveAndNeighbors(retryVisible: boolean = false): Promise<void> {
    const list = this.visibleItems();
    const idx = this.currentIndex();
    const cur = list[idx];
    if (cur !== undefined) {
      const state = this.slotStates.get(cur.sourceKey);
      await this.loadSlot(cur, retryVisible && state?.status === 'error' && state.retryable === true);
    }
    if (!this.alive) return;
    if (cur?.sourceKey.startsWith('draft:')) return;
    if (idx + 1 < list.length) void this.loadSlot(list[idx + 1]);
    if (idx - 1 >= 0) void this.loadSlot(list[idx - 1]);
  }

  /** PR #85 nearest-first background probing (`media.read(..., length: 0)`), deferred while user is zooming/panning. */
  private async probeRemainingInBackground(): Promise<void> {
    if (this.store === undefined) return;
    const order = mediaProbeOrder(this.items.length, this.currentIndex());
    for (let i = 0; i < order.length; i++) {
      if (!this.alive) return;
      const item = this.items[order[i]];
      if (item.sourceKind !== 'file' || item.path === undefined) continue;
      if (item.sourceKey === this.initialSourceKey || item.sourceKey === this.currentSourceKey) continue;
      try {
        const state = await this.store.probeMediaAvailability(
          this.hostId,
          item.projectPath ?? '',
          item.path,
          item.sessionId,
          item.canonicalKey,
        );
        if (!this.alive) return;
        if (state === 'gone') {
          if (this.interacting) {
            if (!this.pendingGoneKeys.includes(item.sourceKey)) {
              this.pendingGoneKeys = this.pendingGoneKeys.concat([item.sourceKey]);
            }
          } else if (!this.goneKeys.includes(item.sourceKey)) {
            this.goneKeys = this.goneKeys.concat([item.sourceKey]);
          }
        }
      } catch { /* ignore probe failure */ }
    }
  }

  private flushDeferredPrunes(): void {
    if (this.interacting || this.pendingGoneKeys.length === 0) return;
    const merged = this.goneKeys.slice();
    for (let i = 0; i < this.pendingGoneKeys.length; i++) {
      if (!merged.includes(this.pendingGoneKeys[i])) merged.push(this.pendingGoneKeys[i]);
    }
    this.pendingGoneKeys = [];
    this.goneKeys = merged;
  }

  private step(delta: number): void {
    const list = this.visibleItems();
    const nextIdx = this.currentIndex() + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    this.currentSourceKey = list[nextIdx].sourceKey;
    this.currentScale = 1.0;
    this.onCurrentKeyChange(this.currentSourceKey);
    void this.loadActiveAndNeighbors(true);
  }

  private triggerZoom(kind: 'in' | 'out' | 'fit'): void {
    this.zoomKind = kind;
    this.zoomSeq++;
  }

  private lang(): AppLanguage {
    return this.zh ? 'zh-CN' : 'en';
  }

  private previewCopy(): YuyuMediaPreviewStrings {
    return yuyuMediaPreviewStrings(this.lang());
  }

  private detailSubtitle(item: MediaItem, state: LoadedSlotState): string {
    const parts: string[] = [];
    if (state.previewOnly) {
      const copy = sessionStrings(this.lang());
      parts.push(copy.delegateOfflineHost, copy.previewAttachment);
    }
    if (state.width !== undefined && state.height !== undefined) {
      parts.push(`${state.width} × ${state.height}`);
    }
    if (state.size !== undefined && state.size > 0) {
      parts.push(formatBytesShort(state.size));
    }
    return parts.join(' · ');
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // Main active media slot keyed by stable MediaItem.sourceKey (PR #85)
      if (this.currentItem() !== undefined) {
        ForEach(
          [this.currentItem() as MediaItem],
          (item: MediaItem) => {
            if (this.slotStateOf(item.sourceKey).status === 'loading' &&
              this.slotStateOf(item.sourceKey).dataUrl === undefined) {
              Column({ space: 10 }) {
                TurnDots({ phase: 'read', color: VIEWER_MUTED, dotGridSize: 22 });
              }
              .width('100%')
              .height('100%')
              .justifyContent(FlexAlign.Center);
            } else if (this.slotStateOf(item.sourceKey).status === 'error') {
              Column({ space: 12 }) {
                Text(this.slotStateOf(item.sourceKey).errorText ?? (this.zh ? '无法加载媒体' : 'Could not load media'))
                  .fontSize(15)
                  .fontColor(VIEWER_INK)
                  .textAlign(TextAlign.Center);
                if (this.slotStateOf(item.sourceKey).retryable === true) {
                  Button(this.zh ? '重试' : 'Try again')
                    .height(34)
                    .fontColor(VIEWER_INK)
                    .backgroundColor('#26FFFFFF')
                    .borderRadius(12)
                    .onClick((): void => { void this.loadSlot(item, true); });
                }
              }
              .width('100%')
              .height('100%')
              .padding(32)
              .justifyContent(FlexAlign.Center);
            } else if (item.mediaKind === 'video' && this.slotStateOf(item.sourceKey).videoFilePath !== undefined) {
              Video({ src: 'file://' + (this.slotStateOf(item.sourceKey).videoFilePath ?? '') })
                .width('100%')
                .height(`${mediaVideoBox(this.hasPager()).height}%`)
                .position({ x: 0, y: `${mediaVideoBox(this.hasPager()).top}%` })
                .objectFit(ImageFit.Contain)
                .controls(true)
                .autoPlay(true);
            } else if (this.slotStateOf(item.sourceKey).dataUrl !== undefined) {
              ZoomableImageSlot({
                imageSrc: this.slotStateOf(item.sourceKey).dataUrl ?? '',
                imageAlt: item.name,
                canSwipe: this.hasPager(),
                zoomCommandSeq: this.zoomSeq,
                zoomCommandKind: this.zoomKind,
                onScaleChanged: (s: number): void => { this.currentScale = s; },
                onInteractingChanged: (active: boolean): void => {
                  this.interacting = active;
                  if (!active) this.flushDeferredPrunes();
                },
                onSwipeStep: (delta: number): void => this.step(delta),
              });
            }
          },
          (item: MediaItem): string => item.sourceKey,
        );
      }

      // Top dark bar
      Column() {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(this.currentItem()?.name ?? '')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(VIEWER_INK)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.currentItem() !== undefined &&
              this.detailSubtitle(this.currentItem() as MediaItem, this.slotStateOf((this.currentItem() as MediaItem).sourceKey)).length > 0) {
              Text(this.detailSubtitle(this.currentItem() as MediaItem, this.slotStateOf((this.currentItem() as MediaItem).sourceKey)))
                .fontSize(12)
                .fontColor(VIEWER_MUTED);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.currentItem()?.mediaKind === 'video') {
            Row() {
              YuyuIcon({ icon: 'fit', iconSize: 16, tint: VIEWER_INK });
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.landscapeMode ? '#553C85E9' : '#28FFFFFF')
            .justifyContent(FlexAlign.Center)
            .accessibilityText(
              this.landscapeMode
                ? sessionStrings(this.lang()).videoExitFullscreen
                : sessionStrings(this.lang()).videoFullscreen,
            )
            .onClick((): void => this.setLandscape(!this.landscapeMode));
          }

          if (this.allowSave && this.currentItem() !== undefined &&
            this.slotStateOf((this.currentItem() as MediaItem).sourceKey).status === 'ready') {
            Row() {
              YuyuIcon({ icon: 'upload', iconSize: 16, tint: VIEWER_INK });
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor('#28FFFFFF')
            .justifyContent(FlexAlign.Center)
            .opacity(this.savingMedia ? 0.5 : 1)
            .accessibilityText(sessionStrings(this.lang()).videoSaveAction)
            .onClick((): void => { void this.saveActiveMedia(); });
          }

          Row() {
            YuyuIcon({ icon: 'close', iconSize: 18, tint: VIEWER_INK })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor('#28FFFFFF')
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(sessionStrings(this.lang()).closeLabel)
          .onClick((): void => this.onClose());
        }
        .width('100%')
        .padding({ left: 16 + this.sideInset, right: 16 + this.sideInset, top: 18 + this.topSafeInset, bottom: 12 })
        .backgroundColor('#99000000')
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .position({ x: 0, y: 0 });

      // Bottom capsule controls (Prev/Next + Zoom Out/Fit/Zoom In + Show in Files)
      Column({ space: 10 }) {
        if (this.currentItem()?.sourceKind === 'file' && this.currentItem()?.sessionId === undefined &&
          (this.currentItem()?.path ?? '').length > 0) {
          Button(this.zh ? '在文件中查看' : 'Show in Files')
            .constraintSize({ minHeight: 36 })
            .padding({ left: 14, right: 14, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36))
            .fontSize(13)
            .fontColor(VIEWER_INK)
            .backgroundColor('#33FFFFFF')
            .borderRadius(18)
            .onClick((): void => {
              const p = this.currentItem()?.path ?? '';
              this.onClose();
              if (p.length > 0) this.onShowInFiles(p);
            });
        }

        Row({ space: 8 }) {
          if (this.hasPager()) {
            Row() {
              YuyuIcon({ icon: 'back', iconSize: 15, tint: this.currentIndex() > 0 ? VIEWER_INK : '#55FFFFFF' });
            }
            .width(34)
            .height(34)
            .borderRadius(17)
            .justifyContent(FlexAlign.Center)
            .enabled(this.currentIndex() > 0)
            .accessibilityText(this.previewCopy().mediaPrevious)
            .onClick((): void => this.step(-1));

            Text(`${this.currentIndex() + 1} / ${this.visibleItems().length}`)
              .fontSize(12.5)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(VIEWER_INK)
              .accessibilityText(
                this.previewCopy().mediaPagePosition
                  .replace('{current}', String(this.currentIndex() + 1))
                  .replace('{total}', String(this.visibleItems().length)),
              );

            Row() {
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.currentIndex() < this.visibleItems().length - 1 ? VIEWER_INK : '#55FFFFFF' });
            }
            .width(34)
            .height(34)
            .borderRadius(17)
            .justifyContent(FlexAlign.Center)
            .enabled(this.currentIndex() < this.visibleItems().length - 1)
            .accessibilityText(this.previewCopy().mediaNext)
            .onClick((): void => this.step(1));
          }

          if (this.currentItem()?.mediaKind === 'image') {
            if (this.hasPager()) {
              Column().width(1).height(18).backgroundColor('#33FFFFFF');
            }
            Text('−')
              .fontSize(18)
              .fontColor(this.currentScale > 1.02 ? VIEWER_INK : '#55FFFFFF')
              .width(32)
              .height(34)
              .textAlign(TextAlign.Center)
              .accessibilityText(this.previewCopy().mediaZoomOut)
              .onClick((): void => this.triggerZoom('out'));
            Text(this.previewCopy().mediaZoomFit)
              .fontSize(12.5)
              .fontColor(VIEWER_INK)
              .padding({ left: 6, right: 6 })
              .accessibilityText(this.previewCopy().mediaZoomFit)
              .onClick((): void => this.triggerZoom('fit'));
            Text('+')
              .fontSize(18)
              .fontColor(this.currentScale < 3.98 ? VIEWER_INK : '#55FFFFFF')
              .width(32)
              .height(34)
              .textAlign(TextAlign.Center)
              .accessibilityText(this.previewCopy().mediaZoomIn)
              .onClick((): void => this.triggerZoom('in'));
          }
        }
        .padding({ left: 10, right: 10, top: 4, bottom: 4 })
        .borderRadius(22)
        .backgroundColor('#B318181B')
        .border({ width: 0.6, color: '#33FFFFFF' })
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({ bottom: 28 })
      .position({ x: 0, y: `${MEDIA_CONTROLS_TOP}%` });


      Column() {
        ToastOverlay({
          palette: this.palette,
          textSizeIndex: this.store?.textSizeIndex ?? 2,
          bottomOffset: 24,
          language: this.zh ? 'zh-CN' : 'en',
        });
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.End)
      .alignItems(HorizontalAlign.Center)
      .hitTestBehavior(HitTestMode.None);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(VIEWER_BG)
    .gesture(
      PanGesture({ direction: PanDirection.Horizontal, distance: 24 })
        .onActionEnd((event: GestureEvent): void => {
          if (this.currentScale > 1.01 || this.visibleItems().length <= 1) return;
          const delta = resolveMediaSwipeDelta(event.offsetX, event.offsetY);
          if (delta !== 0) this.step(delta);
        }),
    );
  }
}

// MARK: - Local Project File Preview Sheet (line jump + Markdown Reading/Source toggle)

@Component
export struct LocalFilePreviewSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop relativePath: string = '';
  @Prop focusLine: number = 0;
  @Prop zh: boolean = false;
  @Prop palette: ThemePalette;
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private content: HostFileContent | undefined = undefined;
  @State private showMarkdownRendered: boolean = true;
  private scroller: Scroller = new Scroller();
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.showMarkdownRendered = this.focusLine <= 0 && /\.(?:md|markdown|mdx)$/i.test(this.relativePath);
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      this.content = await this.store.readProjectFile(this.hostId, this.projectPath, this.relativePath);
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  private isMarkdownFile(): boolean {
    return /\.(?:md|markdown|mdx)$/i.test(this.relativePath);
  }

  private copyPath(): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.relativePath);
    void pasteboard.getSystemPasteboard().setData(data);
    this.store.showToast(this.zh ? '已复制路径' : 'Path copied');
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(mediaDisplayName(this.relativePath))
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.focusLine > 0 ? `${this.relativePath}:${this.focusLine}` : this.relativePath)
            .fontSize(11.5)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.isMarkdownFile() && this.content?.kind === 'text') {
          Button(this.showMarkdownRendered ? (this.zh ? '源码' : 'Source') : (this.zh ? '阅读' : 'Read'))
            .constraintSize({ minHeight: 34 })
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(34))
            .fontSize(12)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .borderRadius(10)
            .onClick((): void => { this.showMarkdownRendered = !this.showMarkdownRendered; });
        }

        Row() {
          YuyuIcon({ icon: 'copy', iconSize: 16, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.zh ? '复制路径' : 'Copy path')
        .onClick((): void => this.copyPath());

        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.zh ? '关闭' : 'Close')
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 16, right: 14, top: 16, bottom: 10 })
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else if (this.errorText.length > 0) {
        Column({ space: 10 }) {
          Text(this.errorText).fontSize(14).fontColor(this.palette.danger);
          Button(this.zh ? '重试' : 'Retry')
            .height(34)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .onClick((): void => { void this.load(); });
        }
        .width('100%')
        .layoutWeight(1)
        .padding(24)
        .justifyContent(FlexAlign.Center);
      } else if (this.content?.kind === 'text' && this.content.text !== undefined) {
        if (this.isMarkdownFile() && this.showMarkdownRendered) {
          Scroll(this.scroller) {
            Column({ space: 8 }) {
              ForEach(parseMarkdown(this.content.text, { allowReplyCards: false }), (blk: MarkdownBlock, _idx: number) => {
                Text(blk.code ?? blk.spans.map((s: MarkdownSpan): string => s.text).join(''))
                  .fontSize(blk.kind === 'heading' ? (blk.level === 1 ? 20 : 17) : 14.5)
                  .fontWeight(blk.kind === 'heading' ? 600 : FontWeight.Normal)
                  .fontFamily(blk.kind === 'code' ? MONO_FONT_FAMILY : '')
                  .fontColor(this.palette.ink)
                  .padding(blk.kind === 'code' ? 10 : 0)
                  .backgroundColor(blk.kind === 'code' ? this.palette.codeBlock : Color.Transparent)
                  .borderRadius(blk.kind === 'code' ? 8 : 0)
                  .width('100%')
                  .copyOption(CopyOptions.LocalDevice);
              }, (_blk: MarkdownBlock, idx: number): string => `md-${idx}`);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(16);
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .width('100%');
        } else {
          List({ initialIndex: this.focusLine > 3 ? this.focusLine - 3 : 0 }) {
            ForEach(this.content.text.split('\n'), (lineText: string, idx: number) => {
              ListItem() {
                Row({ space: 10 }) {
                  Text(`${idx + 1}`)
                    .fontSize(11)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(idx + 1 === this.focusLine ? this.palette.control : this.palette.faint)
                    .width(38)
                    .textAlign(TextAlign.End);
                  Text(lineText.length > 0 ? lineText : ' ')
                    .fontSize(12.5)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .copyOption(CopyOptions.LocalDevice)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 12, top: 2, bottom: 2 })
                .backgroundColor(idx + 1 === this.focusLine ? this.palette.controlTint : Color.Transparent);
              }
            }, (_line: string, idx: number): string => `ln-${idx}`);
          }
          .layoutWeight(1)
          .width('100%');
        }
      } else if (this.content?.kind === 'too-large') {
        Column() {
          Text(this.zh ? '文件过大，无法直接预览。' : 'This file is too large to preview.')
            .fontSize(14)
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else {
        Column() {
          Text(this.zh ? '二进制文件无法以文本预览。' : 'Binary file cannot be shown as text.')
            .fontSize(14)
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }
}
