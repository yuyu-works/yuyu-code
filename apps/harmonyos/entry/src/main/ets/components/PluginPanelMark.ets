// Native Plugin Panel Mark renderer (1:1 parity with hi-fi `g6-workbench` & iOS `PluginPanelIcon.swift`):
// Always renders the plugin's own logo (`data:image/` or `https://`), a recognizable brand mark tile
// (Linear, Sentry, Vercel, GitHub, Figma, Jira, Slack, Notion, Stripe, Datadog), or a deterministic
// colored monogram tile — NEVER a generic puzzle-piece placeholder.

import { LengthMetricsUnit } from '@kit.ArkUI';
import type { ThemePalette } from '../theme/Palette';

interface BrandPaletteEntry {
  bg: string;
  fg: string;
  mark: 'linear' | 'vercel' | 'sentry' | 'figma' | 'jira' | 'slack' | 'stripe' | 'monogram';
  letters: string;
}

const MONOGRAM_COLORS: string[] = [
  '#5E6AD2', // Indigo
  '#0F766E', // Teal
  '#2563EB', // Blue
  '#7C3AED', // Violet
  '#C2410C', // Orange
  '#BE123C', // Rose
  '#15803D', // Green
  '#0369A1', // Sky
];

function brandForPlugin(pluginId: string, title: string): BrandPaletteEntry | null {
  const key = `${pluginId} ${title}`.toLowerCase();
  if (key.includes('linear')) return { bg: '#5E6AD2', fg: '#FFFFFF', mark: 'linear', letters: 'L' };
  if (key.includes('vercel')) return { bg: '#111111', fg: '#FFFFFF', mark: 'vercel', letters: '▲' };
  if (key.includes('sentry')) return { bg: '#362D59', fg: '#FFFFFF', mark: 'sentry', letters: 'S' };
  if (key.includes('github')) return { bg: '#24292F', fg: '#FFFFFF', mark: 'monogram', letters: 'GH' };
  if (key.includes('figma')) return { bg: '#1E1E1E', fg: '#FFFFFF', mark: 'figma', letters: 'F' };
  if (key.includes('jira')) return { bg: '#0052CC', fg: '#FFFFFF', mark: 'jira', letters: 'J' };
  if (key.includes('slack')) return { bg: '#4A154B', fg: '#FFFFFF', mark: 'slack', letters: 'SL' };
  if (key.includes('notion')) return { bg: '#1F1F1F', fg: '#FFFFFF', mark: 'monogram', letters: 'N' };
  if (key.includes('stripe')) return { bg: '#635BFF', fg: '#FFFFFF', mark: 'stripe', letters: 'S' };
  if (key.includes('datadog')) return { bg: '#632CA6', fg: '#FFFFFF', mark: 'monogram', letters: 'DD' };
  return null;
}

function deterministicColor(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = Math.abs(hash) % MONOGRAM_COLORS.length;
  return MONOGRAM_COLORS[idx];
}

function monogramLetters(title: string, pluginId: string): string {
  const src = (title.trim().length > 0 ? title.trim() : pluginId.trim());
  if (src.length === 0) return 'P';
  const words = src.split(/[\s._/-]+/).filter((w: string): boolean => w.length > 0);
  if (words.length >= 2) {
    return `${words[0].charAt(0)}${words[1].charAt(0)}`.toUpperCase();
  }
  return src.slice(0, Math.min(2, src.length)).toUpperCase();
}

@Component
export struct PluginPanelMark {
  @Prop pluginId: string = '';
  @Prop title: string = '';
  @Prop iconUrl: string = '';
  @Prop markSize: number = 28;
  @Prop palette: ThemePalette;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);

  private isImageUrl(): boolean {
    const u = this.iconUrl.trim();
    return u.startsWith('data:image/') || u.startsWith('https://') || u.startsWith('http://');
  }

  private resolvedBrand(): BrandPaletteEntry {
    const hit = brandForPlugin(this.pluginId, this.title);
    if (hit !== null) return hit;
    return {
      bg: deterministicColor(this.pluginId || this.title),
      fg: '#FFFFFF',
      mark: 'monogram',
      letters: monogramLetters(this.title, this.pluginId),
    };
  }

  private drawVectorMark(brand: BrandPaletteEntry): void {
    const s = this.getUIContext().vp2px(this.markSize);
    const ctx = this.ctx;
    ctx.resetTransform();
    ctx.clearRect(0, 0, s, s);
    ctx.fillStyle = brand.bg;
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = brand.fg;
    ctx.strokeStyle = brand.fg;

    if (brand.mark === 'vercel') {
      ctx.beginPath();
      ctx.moveTo(s * 0.5, s * 0.24);
      ctx.lineTo(s * 0.78, s * 0.74);
      ctx.lineTo(s * 0.22, s * 0.74);
      ctx.closePath();
      ctx.fill();
    } else if (brand.mark === 'linear') {
      ctx.lineWidth = Math.max(1.5, s * 0.085);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(s * 0.5, s * 0.5, s * 0.28, -Math.PI * 0.65, Math.PI * 0.35);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s * 0.26, s * 0.54);
      ctx.lineTo(s * 0.46, s * 0.74);
      ctx.moveTo(s * 0.28, s * 0.36);
      ctx.lineTo(s * 0.64, s * 0.72);
      ctx.stroke();
    } else if (brand.mark === 'sentry') {
      ctx.lineWidth = Math.max(1.5, s * 0.08);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(s * 0.44, s * 0.70, s * 0.30, -Math.PI * 0.55, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(s * 0.44, s * 0.70, s * 0.16, -Math.PI * 0.55, 0);
      ctx.stroke();
    } else if (brand.mark === 'figma') {
      const r = s * 0.13;
      const colors: string[] = ['#F24E1E', '#FF7262', '#A259FF', '#1ABCFE', '#0ACF83'];
      const pts: number[][] = [
        [0.40, 0.28],
        [0.60, 0.28],
        [0.40, 0.50],
        [0.60, 0.50],
        [0.40, 0.72],
      ];
      for (let i = 0; i < pts.length; i++) {
        ctx.fillStyle = colors[i];
        ctx.beginPath();
        ctx.arc(s * pts[i][0], s * pts[i][1], r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (brand.mark === 'jira') {
      ctx.beginPath();
      ctx.moveTo(s * 0.50, s * 0.20);
      ctx.lineTo(s * 0.76, s * 0.46);
      ctx.lineTo(s * 0.58, s * 0.64);
      ctx.lineTo(s * 0.46, s * 0.52);
      ctx.lineTo(s * 0.60, s * 0.38);
      ctx.lineTo(s * 0.42, s * 0.28);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(s * 0.26, s * 0.54);
      ctx.lineTo(s * 0.50, s * 0.78);
      ctx.lineTo(s * 0.58, s * 0.70);
      ctx.lineTo(s * 0.34, s * 0.46);
      ctx.closePath();
      ctx.fill();
    } else if (brand.mark === 'slack') {
      const colors: string[] = ['#36C5F0', '#2EB67D', '#ECB22E', '#E01E5A'];
      const rects: number[][] = [
        [0.24, 0.44, 0.22, 0.10],
        [0.46, 0.24, 0.10, 0.22],
        [0.54, 0.46, 0.22, 0.10],
        [0.44, 0.54, 0.10, 0.22],
      ];
      for (let i = 0; i < rects.length; i++) {
        ctx.fillStyle = colors[i];
        ctx.fillRect(s * rects[i][0], s * rects[i][1], s * rects[i][2], s * rects[i][3]);
      }
    } else if (brand.mark === 'stripe') {
      ctx.lineWidth = Math.max(1.8, s * 0.11);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(s * 0.66, s * 0.30);
      ctx.lineTo(s * 0.36, s * 0.42);
      ctx.lineTo(s * 0.64, s * 0.58);
      ctx.lineTo(s * 0.34, s * 0.70);
      ctx.stroke();
    }
  }

  build() {
    if (this.isImageUrl()) {
      Image(this.iconUrl)
        .width(this.markSize)
        .height(this.markSize)
        .borderRadius(Math.round(this.markSize * 0.26))
        .objectFit(ImageFit.Cover)
        .border({ width: 0.5, color: this.palette.lineSubtle });
    } else if (this.resolvedBrand().mark !== 'monogram') {
      Canvas(this.ctx)
        .width(this.markSize)
        .height(this.markSize)
        .borderRadius(Math.round(this.markSize * 0.26))
        .clip(true)
        .onReady((): void => this.drawVectorMark(this.resolvedBrand()));
    } else {
      Stack({ alignContent: Alignment.Center }) {
        Text(this.resolvedBrand().letters)
          .fontSize(Math.max(10, Math.round(this.markSize * 0.42)))
          .fontWeight(700)
          .fontColor(this.resolvedBrand().fg)
          .maxLines(1);
      }
      .width(this.markSize)
      .height(this.markSize)
      .borderRadius(Math.round(this.markSize * 0.26))
      .backgroundColor(this.resolvedBrand().bg);
    }
  }
}
