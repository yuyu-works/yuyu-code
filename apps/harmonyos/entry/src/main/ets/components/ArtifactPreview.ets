import { webview } from '@kit.ArkWeb';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import {
  canvasPaper,
  documentPaper,
  isTextArtifactMime,
  normalizeArtifactMimeType,
  sheetPaper,
  slidesPaper,
  toExactArrayBuffer,
  utf8Decode,
} from '@yuyu/kit';
import type { ArtifactSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ArtifactContent, ArtifactFile } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';

const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; worker-src 'none'; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'";
// As in the iOS viewer, peer connections must be unavailable before any artifact script runs.
const NO_PEERS = "for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate'," +
  "'RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'])" +
  "{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false})}";

// Only two offscreen Web renderers at a time, as on iOS.
const waiting: Set<() => void> = new Set();
let rendering = 0;
const pictures = new Map<string, image.PixelMap>();

/** Return an existing thumbnail for this exact revision without starting a renderer or a host read. */
export function cachedArtifactPreview(art: ArtifactSummary, dark: boolean): image.PixelMap | undefined {
  return pictures.get(JSON.stringify([art.hostId, art.id, art.version, dark])) ??
    pictures.get(JSON.stringify([art.hostId, art.id, art.version, !dark]));
}

function pump(): void {
  for (const start of waiting) {
    if (rendering >= 2) break;
    waiting.delete(start);
    rendering++;
    start();
  }
}

@Component
export struct ArtifactPreview {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop dark: boolean;
  @Prop zh: boolean;
  @Prop palette: ThemePalette;
  @Prop detail: boolean = false;
  @Prop offline: boolean = false;
  @State private visible: boolean = false;
  @State private html: string | undefined = undefined;
  @State private failed: boolean = false;
  @State private loaded: boolean = false;
  @State private snapshot: image.PixelMap | undefined = undefined;
  private controller: webview.WebviewController = new webview.WebviewController();
  private root: string = 'https://' + util.generateRandomUUID() + '.artifact.invalid/';
  private home: string = this.root + 'index.html';
  private files: ArtifactFile[] = [];
  private generation: number = 0;
  private renderingSlot: boolean = false;
  private capturing: boolean = false;
  private start: () => void = (): void => { this.renderingSlot = true; void this.load(); };

  private releaseSlot(): void {
    waiting.delete(this.start);
    if (this.renderingSlot) { this.renderingSlot = false; rendering--; pump(); }
  }

  aboutToDisappear(): void {
    this.generation++;
    this.visible = false;
    this.releaseSlot();
  }

  private pictureKey(): string { return JSON.stringify([this.art.hostId, this.art.id, this.art.version, this.dark]); }

  private color(): string {
    if (this.art.kind === 'document') return this.dark ? '#7FA9F2' : '#2F6BD1';
    if (this.art.kind === 'slides') return this.dark ? '#F2A066' : '#C65A14';
    if (this.art.kind === 'sheet') return this.dark ? '#52B788' : '#2F855A';
    if (this.art.kind === 'canvas') return this.dark ? '#A88BEB' : '#7653C9';
    return this.dark ? '#6CC0D2' : '#2D6E7E';
  }

  private async load(): Promise<void> {
    const generation = ++this.generation;
    this.failed = false;
    try {
      const content: ArtifactContent = await this.store.readArtifact(this.art);
      if (generation !== this.generation) return;
      this.files = content.files;
      let html = content.html;
      const path = this.art.kind === 'document' ? 'document.md' : this.art.kind === 'slides' ? 'slides.json' :
        (this.art.kind === 'sheet' || this.files.some(f => f.path === 'workbook.json')) ? 'workbook.json' :
          this.files.some(f => f.path === 'canvas.json') ? 'canvas.json' : '';
      if (path) {
        const source = utf8Decode(await this.store.readArtifactFile(this.art, path));
        if (generation !== this.generation) return;
        html = path === 'slides.json' ? slidesPaper(source) :
          path === 'document.md' ? documentPaper(source, this.dark) :
            path === 'workbook.json' ? sheetPaper(source, this.dark) :
              canvasPaper(source, this.dark);
      }
      // A library sheet shows the top of a desktop-width page, scaled into the small viewport.
      this.html = this.detail ? html : '<style>html{zoom:0.16!important}</style>' + html;
    } catch {
      if (generation === this.generation) { this.failed = true; this.releaseSlot(); }
    }
  }

  private fileFor(url: string): ArtifactFile | undefined {
    if (!url.startsWith(this.root)) return undefined;
    let path: string;
    try { path = decodeURIComponent(url.slice(this.root.length).split(/[?#]/)[0]); } catch { return undefined; }
    if (path.includes('\\') || path.split('/').some(part => part === '..' || part === '.' || !part)) return undefined;
    return this.files.find(f => f.path === path);
  }

  private intercept(url: string): WebResourceResponse {
    const response = new WebResourceResponse();
    response.setResponseHeader([{ headerKey: 'Content-Security-Policy', headerValue: POLICY },
      { headerKey: 'Access-Control-Allow-Origin', headerValue: '*' },
      { headerKey: 'Cache-Control', headerValue: 'no-store' }, { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' }]);
    const main = url === this.home;
    if (!main && url === `${this.root}favicon.ico`) {
      response.setResponseCode(204);
      response.setReasonMessage('No Content');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    const file = this.fileFor(url);
    const mime = main ? 'text/html' : normalizeArtifactMimeType(file?.type, file?.path);
    response.setResponseCode(main || file ? 200 : 404);
    response.setReasonMessage(main || file ? 'OK' : 'Not found');
    response.setResponseMimeType(main || file ? mime : 'text/plain');
    if (main || !file || isTextArtifactMime(mime)) {
      response.setResponseEncoding('utf-8');
    }
    if (main || !file) {
      response.setResponseData(main ? this.html ?? '' : '');
    } else {
      response.setResponseIsReady(false);
      void this.store.readArtifactFile(this.art, file.path).then((data: Uint8Array): void => {
        response.setResponseData(toExactArrayBuffer(data));
      }).catch((): void => {
        response.setResponseCode(404);
        response.setReasonMessage('Unavailable');
        response.setResponseMimeType('text/plain');
        response.setResponseEncoding('utf-8');
        response.setResponseData('');
      }).finally((): void => response.setResponseIsReady(true));
    }
    return response;
  }

  private finished(): void {
    if (this.detail) { this.loaded = true; return; }
    const generation = this.generation;
    if (!this.visible || this.failed || this.snapshot || this.capturing || !this.renderingSlot) return;
    this.capturing = true;
    try {
      this.controller.webPageSnapshot({ size: { width: '360px', height: this.art.kind === 'slides' ? '225px' : '416px' } },
      (error, result) => {
        if (generation !== this.generation) return;
        this.capturing = false;
        if (!error && result?.imagePixelMap) {
          this.snapshot = result.imagePixelMap;
          pictures.set(this.pictureKey(), result.imagePixelMap);
          if (pictures.size > 24) pictures.delete(Array.from(pictures.keys())[0]);
        } else this.loaded = true;
        this.releaseSlot();
      });
    } catch {
      this.capturing = false;
      this.loaded = true;
      this.releaseSlot();
    }
  }

  @Builder
  private Sketch() {
    Column({ space: 5 }) {
      if (this.art.kind === 'page') {
        Text('● ● ●').fontSize(6).fontColor(this.palette.faint);
      }
      Row().width('50%').height(6).borderRadius(4).backgroundColor(this.color()).opacity(0.75);
      if (this.art.kind === 'page' || this.art.kind === 'canvas') {
        Row().width('100%').height(26).borderRadius(4).backgroundColor(this.color()).opacity(0.22);
      }
      ForEach([0, 1, 2, 3, 4, 5, 6], (i: number) => {
        Row().width(i % 3 === 2 ? '82%' : '100%').height(4).borderRadius(3)
          .backgroundColor(this.dark ? '#21FFFFFF' : '#17000000');
      })
    }.alignItems(HorizontalAlign.Start).padding(9).width('100%').height('100%')
    .backgroundColor(this.dark ? '#303034' : '#FFFFFF').blur(0.7);
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Stack() {
        if (this.snapshot) {
          Image(this.snapshot).width('100%').height('100%').objectFit(ImageFit.Fill);
        } else if (this.visible && this.html !== undefined && !this.failed) {
          Web({ src: this.home, controller: this.controller, incognitoMode: true })
            .width('100%').height('100%').javaScriptAccess(true).javaScriptOnDocumentStart([{ script: NO_PEERS, scriptRules: ['*'] }])
            .fileAccess(false).geolocationAccess(false).databaseAccess(false)
            .domStorageAccess(false).multiWindowAccess(false).blockNetwork(true)
            .onLoadIntercept((event: OnLoadInterceptEvent): boolean => event.data.getRequestUrl() !== this.home && (event.data.isMainFrame() || !this.fileFor(event.data.getRequestUrl())))
            .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse => this.intercept(event.request.getRequestUrl()))
            .onPageEnd((event: OnPageEndEvent): void => { if (event.url === this.home) this.finished(); })
            .onErrorReceive((event: OnErrorReceiveEvent): void => {
              if (event.request.isMainFrame()) { this.failed = true; this.releaseSlot(); }
            });
        }
        if (this.failed || (this.offline && !this.snapshot)) {
          Text(this.offline ? (this.zh ? '电脑离线' : 'Computer offline') : (this.zh ? '暂无预览' : 'No preview'))
            .fontSize(12).fontColor(this.palette.ink3);
          if (this.detail && !this.offline) {
            Button(this.zh ? '重试' : 'Retry').margin({ top: 70 }).onClick(() => { void this.load(); });
          }
        } else if (!this.snapshot && !this.loaded) {
          this.Sketch();
        }
      }.width(this.detail ? '100%' : this.art.kind === 'slides' ? '88%' : 104)
      .height(this.detail ? '100%' : this.art.kind === 'slides' ? 92 : 120)
      .margin({ top: this.detail ? 0 : this.art.kind === 'slides' ? 20 : 5 })
      .backgroundColor(this.dark ? '#303034' : '#FFFFFF').borderRadius(this.detail ? 0 : 6).clip(true);
    }.width('100%').height(this.detail ? '100%' : 112).borderRadius(this.detail ? 0 : 11).clip(true)
    .backgroundColor(this.palette.subtle)
    .radialGradient({ center: ['50%', '110%'], radius: '75%', colors: [['#54' + this.color().slice(1), 0], ['#00' + this.color().slice(1), 1]] })
    .onVisibleAreaChange([0], (visible: boolean): void => {
      this.visible = visible;
      if (visible && !this.detail && !this.offline && !this.snapshot) this.snapshot = pictures.get(this.pictureKey());
      if (visible && !this.offline && !this.snapshot && this.html === undefined) {
        if (this.detail) void this.load();
        else { waiting.add(this.start); pump(); }
      }
      if (!visible) {
        this.generation++; this.html = undefined; this.loaded = false; this.capturing = false; this.releaseSlot();
      }
    });
  }
}
