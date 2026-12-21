// Reusable visual building blocks for Marketplace screens on HarmonyOS:
// item tiles, verified publisher badge, stacked agent marks, status pills,
// inline warning tags (no left accent stripes), and HarmonyOS radio indicators.

import type { MarketplaceItemKind } from '@yuyu/kit';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { SiteIconBadge } from './SiteIconBadge';
import { marketplaceKindIcon } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';

/** Square item tile (40vp in lists, 72vp in hero headers, 30vp in compact previews). */
@Component
export struct MarketItemTile {
  @Prop kind: MarketplaceItemKind = 'plugin';
  @Prop iconDataUrl: string = '';
  @Prop siteUrl: string = '';
  @Prop title: string = '';
  @Prop builtIn: boolean = false;
  @Prop tileSize: number = 40;
  @Prop palette: ThemePalette = DARK_PALETTE;

  private tileRadius(): number {
    if (this.tileSize >= 64) return 18;
    if (this.tileSize >= 38) return 11;
    return 8;
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private tileBg(): string {
    if (this.builtIn) {
      return this.isDark() ? '#2B2B30' : '#18181B';
    }
    if (this.kind === 'plugin') return this.palette.violetTint;
    if (this.kind === 'skill') return this.palette.controlTint;
    if (this.kind === 'mcp') return this.palette.infoTint;
    if (this.kind === 'theme') return this.palette.attTint;
    return this.palette.successTint;
  }

  private iconTint(): string {
    if (this.builtIn) return '#FFFFFF';
    if (this.kind === 'plugin') return this.palette.violet;
    if (this.kind === 'skill') return this.palette.control;
    if (this.kind === 'mcp') return this.palette.ink2;
    if (this.kind === 'theme') return this.palette.att;
    return this.palette.success;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.iconDataUrl.startsWith('data:image/')) {
        Image(this.iconDataUrl)
          .width(this.tileSize)
          .height(this.tileSize)
          .borderRadius(this.tileRadius())
          .objectFit(ImageFit.Cover);
      } else if (this.kind === 'mcp' && this.siteUrl.length > 0 && !this.builtIn) {
        SiteIconBadge({
          url: this.siteUrl,
          iconSize: Math.round(this.tileSize * 0.56),
          tint: this.iconTint(),
        });
      } else {
        YuyuIcon({
          icon: this.builtIn ? 'marketplace' : marketplaceKindIcon(this.kind),
          iconSize: Math.round(this.tileSize * 0.48),
          tint: this.iconTint(),
        });
      }
    }
    .width(this.tileSize)
    .height(this.tileSize)
    .borderRadius(this.tileRadius())
    .backgroundColor(this.iconDataUrl.startsWith('data:image/') ? this.palette.subtle : this.tileBg())
    .border({
      width: 0.5,
      color: this.builtIn ? Color.Transparent : this.palette.lineSubtle,
    })
    .clip(true);
  }
}

/** Blue verified badge shown beside official / verified publisher names (D2). */
@Component
export struct VerifiedBadge {
  @Prop badgeSize: number = 14;
  @Prop fillColor: string = '#0A59F7';

  private readonly settings: RenderingContextSettings = new RenderingContextSettings(true);
  private readonly ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);

  private redraw(): void {
    const s = this.badgeSize;
    this.ctx.clearRect(0, 0, s, s);
    const cx = s / 2;
    const cy = s / 2;
    const r = s * 0.46;

    this.ctx.fillStyle = this.fillColor;
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, r, 0, Math.PI * 2);
    this.ctx.fill();

    this.ctx.strokeStyle = '#FFFFFF';
    this.ctx.lineWidth = Math.max(1.3, s * 0.13);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    this.ctx.moveTo(s * 0.30, s * 0.52);
    this.ctx.lineTo(s * 0.44, s * 0.66);
    this.ctx.lineTo(s * 0.72, s * 0.36);
    this.ctx.stroke();
  }

  build() {
    Canvas(this.ctx)
      .width(this.badgeSize)
      .height(this.badgeSize)
      .onReady((): void => this.redraw());
  }
}

/** Overlapping circular agent marks used in "Who can use it" and Installed rows. */
@Component
export struct StackedAgentMarks {
  @Prop agentIds: string[] = [];
  @Prop isDark: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop markSize: number = 22;
  @Prop maxShown: number = 4;

  private shownAgents(): string[] {
    if (this.agentIds.length <= this.maxShown) return this.agentIds;
    return this.agentIds.slice(0, this.maxShown);
  }

  build() {
    Row({ space: 0 }) {
      ForEach(this.shownAgents(), (agentId: string, index: number) => {
        Stack({ alignContent: Alignment.Center }) {
          if (agentMarkMedia(agentId, this.isDark) !== null) {
            Image(agentMarkMedia(agentId, this.isDark) as Resource)
              .width(Math.round(this.markSize * 0.62))
              .height(Math.round(this.markSize * 0.62))
              .objectFit(ImageFit.Contain);
          } else {
            Text(agentId.length > 0 ? agentId.substring(0, 1).toUpperCase() : '?')
              .fontSize(Math.round(this.markSize * 0.42))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
        }
        .width(this.markSize)
        .height(this.markSize)
        .borderRadius(this.markSize / 2)
        .backgroundColor(this.palette.card)
        .border({ width: 1.5, color: this.palette.card })
        .margin({ left: index === 0 ? 0 : -Math.round(this.markSize * 0.25) });
      }, (agentId: string, index: number): string => `${agentId}-${index}`);
    }
    .alignItems(VerticalAlign.Center);
  }
}

/** Rounded pill showing a dot and status label (Ready, Running, Needs sign-in, Off, etc.). */
@Component
export struct MarketStatusPill {
  @Prop label: string = '';
  @Prop fgColor: string = '#2E7550';
  @Prop bgColor: string = '#EAF1ED';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 5 }) {
      Column()
        .width(6)
        .height(6)
        .borderRadius(3)
        .backgroundColor(this.fgColor);
      Text(this.label)
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.fgColor)
        .maxLines(1);
    }
    .padding({ left: 8, right: 8, top: 3, bottom: 3 })
    .borderRadius(11)
    .backgroundColor(this.bgColor)
    .alignItems(VerticalAlign.Center);
  }
}

/** Inline attention marker (orange alert icon + short note). Never draws a left border stripe. */
@Component
export struct MarketWarnTag {
  @Prop text: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 4 }) {
      YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.att });
      Text(this.text)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.att)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .alignItems(VerticalAlign.Center);
  }
}

/** Trailing HarmonyOS-style radio indicator (solid blue circle with white center when selected). */
@Component
export struct MarketRadioDot {
  @Prop selected: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.selected) {
        Column()
          .width(8)
          .height(8)
          .borderRadius(4)
          .backgroundColor('#FFFFFF');
      }
    }
    .width(20)
    .height(20)
    .borderRadius(10)
    .backgroundColor(this.selected ? this.palette.switchOn : Color.Transparent)
    .border({
      width: this.selected ? 0 : 1.5,
      color: this.palette.lineStrong,
    });
  }
}
