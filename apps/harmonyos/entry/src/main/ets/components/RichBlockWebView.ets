// Sandboxed ArkWeb renderer for KaTeX Math, Mermaid Diagrams, and inline SVG blocks
// matching Kettu for iOS BlockRenderer.swift + ReplyBlocks.swift (including PR #83 4096px
// wide-diagram viewport sync, exact light/dark Mermaid palettes, dark-mode SVG paper toggle,
// equation numbering, streaming state, and full-screen zoomable DiagramViewer).

import { backSteps } from '../state/BackSteps';
import { webview } from '@kit.ArkWeb';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  computeBlockSnapshotMetrics,
  computeBlockViewportSize,
  mermaidThemeVariables,
  svgNeedsLightPaperInDarkMode,
} from '@yuyu/kit';
import type { RenderBridgeOutcome } from '@yuyu/kit';
import { argbHexToCssColor } from '../state/InlineMathStore';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, SERIF_FONT_FAMILY } from '../theme/Typography';
import { ArkWebRenderBridge } from './ArkWebRenderBridge';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export type RichBlockKind = 'math' | 'mermaid' | 'svg';

@Component
export struct RichBlockWebView {
  @Prop kind: RichBlockKind = 'math';
  @Prop @Watch('scheduleRender') source: string = '';
  @Prop @Watch('scheduleRender') isDark: boolean = false;
  @Prop @Watch('scheduleRender') fontSize: number = 15;
  @Prop equationNumber: number = 0;
  @Prop @Watch('scheduleRender') streaming: boolean = false;
  @Prop zh: boolean = false;
  @Prop interactive: boolean = false;
  @Prop @Watch('scheduleRender') palette: ThemePalette;
  @State private showSource: boolean = false;
  @State private useLightPaper: boolean = false;
  @State private renderedWidth: number = 260;
  @State private renderedHeight: number = 44;
  @State private containerWidth: number = 320;
  @State private viewportWidth: number = 800;
  @State private viewportHeight: number = 800;
  @State private hasInternalOverflow: boolean = false;
  @State private ready: boolean = false;
  @State private pageLoaded: boolean = false;
  @State private failedMessage: string = '';
  @State private failedStart: number = -1;
  @State private expandedOpen: boolean = false;
  @State private copied: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ArkWebRenderBridge = new ArkWebRenderBridge();
  private renderGen: number = 0;
  private renderDebounceTimer: number = -1;
  private lastRenderSig: string = '';

  aboutToAppear(): void {
    if (this.kind === 'svg' && this.isDark) {
      this.useLightPaper = svgNeedsLightPaperInDarkMode(this.source);
    }
  }

  aboutToDisappear(): void {
    clearTimeout(this.renderDebounceTimer);
    this.renderGen += 1;
    this.bridge.dispose();
  }

  private renderSignature(): string {
    const ink = this.palette !== undefined ? this.palette.ink : (this.isDark ? '#E9E9EA' : '#1F1F1F');
    return `${this.kind}|${this.isDark ? '1' : '0'}|${ink}|${this.fontSize}|${this.source}`;
  }

  private scheduleRender(): void {
    if (this.kind === 'svg') {
      this.useLightPaper = this.isDark && svgNeedsLightPaperInDarkMode(this.source);
    }
    if (!this.pageLoaded || this.streaming) return;
    // Coalesce simultaneous prop updates (e.g. `isDark` + `palette` during live theme switches)
    // so `runRender` always reads the final palette ink color instead of the previous theme's ink.
    clearTimeout(this.renderDebounceTimer);
    this.renderDebounceTimer = setTimeout((): void => {
      this.renderDebounceTimer = -1;
      if (!this.pageLoaded || this.streaming) return;
      if (this.renderSignature() === this.lastRenderSig && (this.ready || this.failedMessage.length > 0)) return;
      void this.runRender();
    }, 0);
  }

  private async runRender(): Promise<void> {
    const gen = ++this.renderGen;
    const sig = this.renderSignature();
    this.failedMessage = '';
    this.failedStart = -1;
    this.ready = false;
    if (this.kind === 'math' && this.source.trim().length === 0) {
      this.lastRenderSig = sig;
      this.failedMessage = this.zh ? '空公式' : 'Empty formula';
      this.failedStart = 0;
      return;
    }
    try {
      let parsed: RenderBridgeOutcome;
      if (this.kind === 'math') {
        const fallbackColor = this.isDark ? '#E9E9EA' : '#1F1F1F';
        const mathColor = this.palette !== undefined ? argbHexToCssColor(this.palette.ink) : fallbackColor;
        const displaySize = Math.round(this.fontSize * 1.1);
        parsed = await this.bridge.renderMath(this.source, true, mathColor, displaySize);
      } else if (this.kind === 'mermaid') {
        const vars = mermaidThemeVariables(this.isDark);
        parsed = await this.bridge.renderMermaid(this.source, vars);
      } else {
        parsed = await this.bridge.renderSvg(this.source);
      }
      if (gen !== this.renderGen) return;
      this.lastRenderSig = sig;
      if (!parsed.ok) {
        this.failedMessage = parsed.message ?? (this.zh ? '渲染失败' : 'Could not render');
        this.failedStart = parsed.start ?? -1;
        this.ready = false;
        return;
      }
      const contentW = Math.max(24, Math.ceil(parsed.width ?? 260));
      const contentH = Math.max(20, Math.ceil(parsed.height ?? 44));
      const vp = computeBlockViewportSize(this.viewportWidth, this.viewportHeight, contentW, contentH);
      if (vp.width !== this.viewportWidth || vp.height !== this.viewportHeight) {
        this.viewportWidth = vp.width;
        this.viewportHeight = vp.height;
      }
      const metrics = computeBlockSnapshotMetrics(contentW, contentH, 2.0, this.kind === 'math');
      this.renderedWidth = metrics.clampedWidth;
      this.renderedHeight = metrics.clampedHeight + (this.kind === 'math' ? 6 : 12);
      this.hasInternalOverflow = contentH > this.renderedHeight || contentW > this.renderedWidth;
      this.ready = true;
    } catch (err) {
      if (gen !== this.renderGen) return;
      this.failedMessage = err instanceof Error ? err.message : String(err);
      this.ready = false;
    }
  }

  private copySource(): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.source);
    void pasteboard.getSystemPasteboard().setData(data);
    this.copied = true;
    setTimeout((): void => { this.copied = false; }, 1200);
  }

  @Builder
  private ExpandedViewerSheet() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.kind === 'mermaid' ? 'Mermaid' : this.kind === 'svg' ? 'SVG' : (this.zh ? '公式' : 'Math'))
          .fontSize(17)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Row({ space: 6 }) {
          Button(this.showSource ? (this.zh ? '查看图表' : 'Show diagram') : (this.zh ? '查看源码' : 'Show source'))
            .height(30)
            .fontSize(12)
            .fontColor(this.palette.ink2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onClick((): void => { this.showSource = !this.showSource; });
          Button(this.copied ? (this.zh ? '已复制' : 'Copied') : (this.zh ? '复制' : 'Copy'))
            .height(30)
            .fontSize(12)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .borderRadius(10)
            .onClick((): void => this.copySource());
          Row() {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => { this.expandedOpen = false; });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 10 })
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.showSource) {
        Scroll() {
          Text(this.source)
            .fontSize(12.5)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
            .padding(16);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      } else {
        Scroll() {
          Column() {
            RichBlockWebView({
              kind: this.kind,
              source: this.source,
              isDark: this.isDark,
              fontSize: this.fontSize + 2,
              equationNumber: this.equationNumber,
              streaming: false,
              zh: this.zh,
              interactive: true,
              palette: this.palette,
            });
          }
          .width('100%')
          .padding(12);
        }
        .scrollable(ScrollDirection.Vertical)
        .align(Alignment.TopStart)
        .layoutWeight(1)
        .width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }

  build() {
    Column({ space: 6 }) {
      if (this.streaming && (this.kind === 'mermaid' || this.kind === 'svg')) {
        Row({ space: 8 }) {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
          Text(this.kind === 'mermaid'
            ? (this.zh ? '正在绘制图表…' : 'Drawing diagram…')
            : (this.zh ? '正在绘制 SVG…' : 'Drawing SVG…'))
            .fontSize(13)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          Text(this.showSource ? (this.zh ? '隐藏源码' : 'Hide source') : (this.zh ? '查看源码' : 'Show source'))
            .fontSize(12)
            .fontColor(this.palette.control)
            .onClick((): void => { this.showSource = !this.showSource; });
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .backgroundColor(this.palette.codeBlock)
        .borderRadius(12)
        .border({ width: 0.5, color: this.palette.line });
      } else if (this.showSource || this.failedMessage.length > 0) {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(this.kind === 'math' ? 'LaTeX' : this.kind === 'mermaid' ? 'Mermaid' : 'SVG')
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .flexShrink(0);
            if (this.failedMessage.length > 0) {
              Text(this.failedMessage)
                .fontSize(11)
                .fontColor(this.palette.danger)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            } else {
              Blank();
            }
            if (this.failedMessage.length === 0) {
              Text(this.zh ? '查看渲染' : 'Show rendered')
                .fontSize(11.5)
                .fontColor(this.palette.control)
                .maxLines(1)
                .flexShrink(0)
                .onClick((): void => { this.showSource = false; });
            }
            Text(this.copied ? (this.zh ? '已复制' : 'Copied') : (this.zh ? '复制' : 'Copy'))
              .fontSize(11.5)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .flexShrink(0)
              .onClick((): void => this.copySource());
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.kind === 'math' && this.failedMessage.length > 0 && this.failedStart >= 0 && this.failedStart < this.source.length) {
            Text() {
              Span(this.source.slice(0, this.failedStart)).fontColor(this.palette.ink);
              Span(this.source.slice(this.failedStart)).fontColor(this.palette.dangerStrong);
            }
            .fontSize(12.5)
            .fontFamily(MONO_FONT_FAMILY)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%');
          } else {
            Text(this.source)
              .fontSize(12.5)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.failedMessage.length > 0 && this.kind === 'math' ? this.palette.dangerStrong : this.palette.ink)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12)
        .backgroundColor(this.palette.codeBlock)
        .borderRadius(12)
        .border({ width: 0.5, color: this.failedMessage.length > 0 ? this.palette.dangerBorder : this.palette.line });
      } else {
        Column({ space: 4 }) {
          if (this.kind === 'mermaid' || this.kind === 'svg') {
            Row({ space: 8 }) {
              Text(this.kind === 'mermaid' ? 'Mermaid' : 'SVG')
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
              if (this.kind === 'svg' && this.isDark) {
                Text(this.useLightPaper ? (this.zh ? '深底' : 'Dark bg') : (this.zh ? '亮纸' : 'Light paper'))
                  .fontSize(11)
                  .fontColor(this.palette.ink3)
                  .onClick((): void => { this.useLightPaper = !this.useLightPaper; });
              }
              Text(this.zh ? '源码' : 'Source')
                .fontSize(11)
                .fontColor(this.palette.ink3)
                .onClick((): void => { this.showSource = true; });
              Text(this.zh ? '全屏' : 'Expand')
                .fontSize(11)
                .fontColor(this.palette.control)
                .onClick((): void => { this.expandedOpen = true; });
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 6 });
          }

          Row({ space: 8 }) {
            Scroll() {
              Stack({ alignContent: Alignment.TopStart }) {
                Web({ src: $rawfile('render/render.html'), controller: this.controller, incognitoMode: true })
                  .width(this.ready ? Math.max(this.renderedWidth, 32) : 260)
                  .height(this.ready ? Math.max(this.renderedHeight, 26) : 44)
                  .backgroundColor(this.kind === 'svg' && this.isDark && this.useLightPaper ? '#ECECEF' : Color.Transparent)
                  .opacity(this.ready ? 1 : 0.01)
                  .hitTestBehavior(this.interactive || this.hasInternalOverflow ? HitTestMode.Default : HitTestMode.None)
                  .javaScriptAccess(true)
                  .fileAccess(true)
                  .domStorageAccess(false)
                  .databaseAccess(false)
                  .geolocationAccess(false)
                  .multiWindowAccess(false)
                  .blockNetwork(true)
                  .zoomAccess(this.interactive && this.kind !== 'math')
                  .nestedScroll({
                    scrollForward: NestedScrollMode.SELF_FIRST,
                    scrollBackward: NestedScrollMode.SELF_FIRST,
                  })
                  .onPageEnd((): void => {
                    this.lastRenderSig = '';
                    this.bridge.attach(this.controller);
                    this.pageLoaded = true;
                    if (!this.streaming) {
                      void this.runRender();
                    }
                  });
                if (!this.ready) {
                  Row() {
                    TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
                  }
                  .width(260)
                  .height(44)
                  .justifyContent(FlexAlign.Center)
                  .alignItems(VerticalAlign.Center);
                }
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .align(this.ready && this.renderedWidth > this.containerWidth ? Alignment.Start : Alignment.Center)
            .onAreaChange((_oldValue: Area, newValue: Area): void => {
              const w = Number(newValue.width);
              if (Number.isFinite(w) && w > 0) {
                this.containerWidth = w;
              }
            })
            .layoutWeight(1);

            if (this.kind === 'math' && this.equationNumber > 0) {
              Text(`(${this.equationNumber})`)
                .fontSize(13)
                .fontFamily(SERIF_FONT_FAMILY)
                .fontColor(this.palette.ink3)
                .padding({ right: 4 });
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          .padding({ left: 8, right: 8, bottom: 6 });
        }
        .width('100%')
        .backgroundColor(this.kind === 'svg' && this.isDark && this.useLightPaper
          ? '#ECECEF'
          : (this.kind === 'math' ? Color.Transparent : this.palette.card))
        .borderRadius(12)
        .border(this.kind === 'math' ? { width: 0 } : { width: 0.5, color: this.palette.line })
        .onClick((): void => {
          if (this.kind !== 'math') this.expandedOpen = true;
        });
      }
    }
    .width('100%')
    .bindSheet($$this.expandedOpen, this.ExpandedViewerSheet, {
      onWillAppear: (): void => backSteps.notifyCover(),
      height: SheetSize.LARGE, showClose: false,
    });
  }
}
