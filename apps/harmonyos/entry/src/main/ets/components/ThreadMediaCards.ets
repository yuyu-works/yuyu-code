// Inline video playback card with fullscreen button & device save,
// plus friendly unsupported media fallbacks (g4-thread hi-fi parity).

import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import type { AppStore } from '../state/AppStore';
import { formatMediaSaveFailure } from '../state/ActionFeedback';
import type { MediaSaveResult } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { linkIconCacheRoot } from '../state/DeviceCacheStore';
import { decodeFlexibleBase64 } from '../state/MediaProtocol';
import type { ThemePalette } from '../theme/Palette';
import { formatRequestBytes } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';

function videoExtForMime(mime: string, name: string): string {
  const dot = name.lastIndexOf('.');
  const suffix = dot > 0 ? name.slice(dot + 1) : '';
  if (/^[a-zA-Z0-9]{1,16}$/.test(suffix)) return suffix.toLowerCase();
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('quicktime')) return 'mov';
  return 'mp4';
}

function writeInlineTempVideo(key: string, ext: string, bytes: Uint8Array): string | null {
  const root = linkIconCacheRoot();
  if (root.length === 0) return null;
  const dir = root.replace(/\/link-icons\/?$/, '') + '/media-tmp';
  try {
    if (!fileIo.accessSync(dir)) fileIo.mkdirSync(dir);
  } catch {
    try { fileIo.mkdirSync(dir); } catch { /* ignore */ }
  }
  const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-64);
  const fullPath = `${dir}/vid_${safe}.${ext}`;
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

export async function saveMediaBytesToDeviceResult(
  context: common.UIAbilityContext | undefined,
  filename: string,
  bytes: Uint8Array,
  lang: AppLanguage,
): Promise<MediaSaveResult> {
  if (context === undefined) {
    return { status: 'failed', error: new Error('unavailable') };
  }
  if (bytes.byteLength === 0) {
    return { status: 'failed', error: new Error('empty_media') };
  }
  try {
    const opts = new picker.DocumentSaveOptions();
    opts.newFileNames = [filename];
    const uris = await new picker.DocumentViewPicker(context).save(opts);
    if (uris.length === 0) return { status: 'cancelled' };
    const f = await fileIo.open(uris[0], fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
    try {
      await fileIo.write(f.fd, bytes.buffer as ArrayBuffer);
    } finally {
      await fileIo.close(f);
    }
    showAppToast(sessionStrings(lang).mediaSavedToast.replace('{path}', filename), '', undefined, 'check', 2.2);
    return { status: 'saved' };
  } catch (error) {
    return { status: 'failed', error: error as BotActionError };
  }
}

@Component
export struct InlineVideoCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop cacheKey: string = '';
  @Prop displayName: string = '';
  @Prop mimeType: string = 'video/mp4';
  @Prop inlineData: string = '';
  @Prop filePath: string = '';
  @Prop fileSize: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenFullscreen: () => void = () => {};

  @State private localUri: string = '';
  @State private loading: boolean = false;
  @State private playing: boolean = false;
  @State private saving: boolean = false;
  @State private errorText: string = '';
  private cachedBytes: Uint8Array | null = null;
  private controller: VideoController = new VideoController();

  private async ensureVideoReady(): Promise<boolean> {
    if (this.localUri.length > 0) return true;
    this.loading = true;
    this.errorText = '';
    try {
      let bytes: Uint8Array | null = null;
      if (this.inlineData.length > 0) {
        bytes = decodeFlexibleBase64(this.inlineData);
      } else if (this.hostId.length > 0 && this.filePath.length > 0) {
        const res = await this.store.readMediaFile(this.hostId, this.projectPath, this.filePath, this.sessionId);
        if (res.kind === 'granted' && res.bytes !== undefined && res.bytes.byteLength > 0) {
          bytes = res.bytes;
        }
      }
      if (bytes === null || bytes.byteLength === 0) {
        this.errorText = this.lang === 'zh-CN' ? '当前视频格式无法在此播放。' : "This video's format can't be played here.";
        return false;
      }
      this.cachedBytes = bytes;
      const ext = videoExtForMime(this.mimeType, this.displayName || this.filePath || 'video.mp4');
      const path = writeInlineTempVideo(this.cacheKey || this.displayName || `${Date.now()}`, ext, bytes);
      if (path === null) {
        this.errorText = this.lang === 'zh-CN' ? '无法准备视频播放。' : 'Could not prepare video playback.';
        return false;
      }
      this.localUri = `file://${path}`;
      return true;
    } catch {
      this.errorText = this.lang === 'zh-CN' ? '视频加载失败。' : 'Failed to load video.';
      return false;
    } finally {
      this.loading = false;
    }
  }

  private async handlePlayTap(): Promise<void> {
    const ok = await this.ensureVideoReady();
    if (!ok) return;
    if (this.playing) {
      this.controller.pause();
      this.playing = false;
    } else {
      this.controller.start();
      this.playing = true;
    }
  }

  private async handleSave(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      const ok = await this.ensureVideoReady();
      if (!ok || this.cachedBytes === null) return;
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      const name = this.displayName.length > 0
        ? this.displayName
        : `video.${videoExtForMime(this.mimeType, 'video.mp4')}`;
      const res = await saveMediaBytesToDeviceResult(ctx, name, this.cachedBytes, this.lang);
      if (res.status === 'failed') {
        showAppToast(formatMediaSaveFailure('video', res.error, this.lang), '', undefined, 'alert', 4.5);
      }
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 6 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.localUri.length > 0) {
          Video({ src: this.localUri, controller: this.controller })
            .width('100%')
            .height('100%')
            .objectFit(ImageFit.Contain)
            .controls(true)
            .autoPlay(this.playing)
            .onStart((): void => { this.playing = true; })
            .onPause((): void => { this.playing = false; })
            .onFinish((): void => { this.playing = false; })
            .onError((): void => {
              this.playing = false;
              this.errorText = this.lang === 'zh-CN' ? '当前视频格式无法在此播放。' : "This video's format can't be played here.";
            });
        } else {
          Column({ space: 8 }) {
            Stack({ alignContent: Alignment.Center }) {
              if (this.loading) {
                TurnDots({ phase: 'read', color: '#FFFFFF', dotGridSize: 15 });
              } else {
                YuyuIcon({ icon: 'play', iconSize: 20, tint: '#FFFFFF' });
              }
            }
            .width(46)
            .height(46)
            .borderRadius(23)
            .backgroundColor('#AA000000');

            Text(this.displayName.length > 0 ? this.displayName : 'Video')
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor('#EAEAEA')
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .backgroundColor('#141416')
          .onClick((): void => { void this.handlePlayTap(); });
        }

        // Top-right fullscreen & save pills
        Row({ space: 6 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'fit', iconSize: 13, tint: '#FFFFFF' });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor('#99000000')
          .accessibilityText(sessionStrings(this.lang).videoFullscreen)
          .onClick((): void => this.onOpenFullscreen());

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'upload', iconSize: 13, tint: '#FFFFFF' });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor('#99000000')
          .accessibilityText(sessionStrings(this.lang).videoSaveAction)
          .onClick((): void => { void this.handleSave(); });
        }
        .position({ x: '100%', y: 8 })
        .translate({ x: -72, y: 0 });
      }
      .width('100%')
      .constraintSize({ maxWidth: 420 })
      .height(206)
      .borderRadius(14)
      .border({ width: 0.6, color: this.palette.line })
      .clip(true);

      Row({ space: 6 }) {
        Text(this.displayName.length > 0 ? this.displayName : 'Video')
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        if (this.fileSize > 0) {
          Text(formatRequestBytes(this.fileSize))
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 420 });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.danger);
      }
    }
    .alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct MediaFallbackCard {
  @Prop mediaKind: 'audio' | 'image' = 'image';
  @Prop name: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 9 }) {
      YuyuIcon({
        icon: this.mediaKind === 'audio' ? 'play' : 'artifacts',
        iconSize: 15,
        tint: this.palette.threadMuted,
      });
      Column({ space: 2 }) {
        if (this.name.length > 0) {
          Text(this.name)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.threadText)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        Text(this.mediaKind === 'audio'
          ? sessionStrings(this.lang).audioUnsupportedFormat
          : sessionStrings(this.lang).imageUnsupportedFormat)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.threadMuted);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .constraintSize({ maxWidth: 420 })
    .padding({ left: 11, right: 11, top: 9, bottom: 9 })
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .border({ width: 0.6, color: this.palette.line });
  }
}
