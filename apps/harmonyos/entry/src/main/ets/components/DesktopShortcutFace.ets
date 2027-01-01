import { canonicalModifiers, shortcutKey } from '@yuyu/kit';
import type { RemoteDesktopModifier, RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import { fitCompactMacFace, fitWindowsShortcutFace } from '../state/RemoteDesktopLayout';
import type { CompactMacFace, FittedWindowsFace } from '../state/RemoteDesktopLayout';
import { desktopShortcutKeyFace, desktopShortcutSymbol } from '../yuyu/DesktopShortcutStrings';
import { YuyuIcon } from './YuyuIcon';

// Shared visual keycap face: solid YuyuIcon modifiers + main key text on Mac, plain text on Windows.
// When singleLine is false and maxWidth > 0, long Mac combos stack icons over the main key (shrinking
// icons/text if needed) and long Windows combos break cleanly after '+' without mid-key breaks or ellipsis.
@Component
export struct DesktopShortcutFace {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop item: RemoteDesktopShortcut;
  @Prop iconSize: number = 16;
  @Prop gap: number = 3;
  @Prop fontSize: number = 14;
  @Prop maxFontScale: number = 1.4;
  @Prop fontWeight: FontWeight = FontWeight.Medium;
  @Prop tint: string = '#FFFFFF';
  @Prop singleLine: boolean = true;
  @Prop maxWidth: number = 0;
  @Prop textAlign: TextAlign = TextAlign.Center;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) textScale: number = 1;

  private cachedMacKey: string = '';
  private cachedMacFace: CompactMacFace = { stacked: false, iconSize: 16, textScale: 1 };
  private cachedWinKey: string = '';
  private cachedWinFace: FittedWindowsFace = { lines: [], textScale: 1 };

  private macModifiers(): RemoteDesktopModifier[] {
    return canonicalModifiers(shortcutKey(this.item, 'mac').modifiers, 'mac');
  }

  private macMainFace(): string {
    return desktopShortcutKeyFace(this.language, 'mac', shortcutKey(this.item, 'mac').code);
  }

  private columnAlign(): HorizontalAlign {
    if (this.textAlign === TextAlign.Start) return HorizontalAlign.Start;
    if (this.textAlign === TextAlign.End) return HorizontalAlign.End;
    return HorizontalAlign.Center;
  }

  private measureTextVp(content: string, fitScale: number): number {
    const sysScale = Math.min(Math.max(this.textScale, 1), this.maxFontScale);
    const sizeVp = this.fontSize * sysScale * fitScale;
    try {
      const ui = this.getUIContext();
      const size = ui.getMeasureUtils().measureTextSize({
        textContent: content,
        fontSize: `${sizeVp}vp`,
        fontWeight: this.fontWeight,
        maxLines: 1,
      });
      return Math.ceil(ui.px2vp(Number(size.width)));
    } catch {
      let ems = 0;
      for (const ch of content) ems += /[a-z0-9 ]/.test(ch) ? 0.56 : (/[\x21-\x7e]/.test(ch) ? 0.72 : 1);
      return Math.ceil(ems * sizeVp);
    }
  }

  private macFace(): CompactMacFace {
    const mods = this.macModifiers();
    const main = this.macMainFace();
    const key = mods.join('.') + '|' + main + '|' + this.iconSize + '|' + this.gap + '|' +
      this.fontSize + '|' + this.maxFontScale + '|' + this.fontWeight + '|' + this.textScale + '|' + this.maxWidth;
    if (this.cachedMacKey === key) return this.cachedMacFace;
    this.cachedMacKey = key;
    this.cachedMacFace = fitCompactMacFace(
      mods.length, main, this.iconSize, this.gap, this.maxWidth,
      (text: string, scale: number): number => this.measureTextVp(text, scale),
    );
    return this.cachedMacFace;
  }

  private windowsFace(): FittedWindowsFace {
    const symbol = desktopShortcutSymbol(this.language, 'windows', this.item);
    const key = symbol + '|' + this.fontSize + '|' + this.maxFontScale + '|' +
      this.fontWeight + '|' + this.textScale + '|' + this.maxWidth;
    if (this.cachedWinKey === key) return this.cachedWinFace;
    this.cachedWinKey = key;
    this.cachedWinFace = fitWindowsShortcutFace(
      symbol, this.maxWidth,
      (text: string, scale: number): number => this.measureTextVp(text, scale),
    );
    return this.cachedWinFace;
  }

  @Builder
  private MacFitted() {
    if (this.macFace().stacked) {
      Column({ space: 1 }) {
        Row({ space: this.gap }) {
          ForEach(this.macModifiers(), (mod: RemoteDesktopModifier) => {
            YuyuIcon({ icon: 'mac-' + mod, iconSize: this.macFace().iconSize, tint: this.tint });
          }, (mod: RemoteDesktopModifier): string => mod + ':' + this.macFace().iconSize);
        }.alignItems(VerticalAlign.Center);
        Text(this.macMainFace())
          .fontSize(this.fontSize * this.macFace().textScale).maxFontScale(this.maxFontScale)
          .fontWeight(this.fontWeight).fontColor(this.tint)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Clip })
          .textAlign(this.textAlign);
      }.alignItems(this.columnAlign());
    } else {
      Row({ space: this.gap }) {
        ForEach(this.macModifiers(), (mod: RemoteDesktopModifier) => {
          YuyuIcon({ icon: 'mac-' + mod, iconSize: this.macFace().iconSize, tint: this.tint });
        }, (mod: RemoteDesktopModifier): string => mod + ':' + this.macFace().iconSize);
        Text(this.macMainFace())
          .fontSize(this.fontSize * this.macFace().textScale).maxFontScale(this.maxFontScale)
          .fontWeight(this.fontWeight).fontColor(this.tint)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Clip })
          .textAlign(this.textAlign);
      }.alignItems(VerticalAlign.Center);
    }
  }

  @Builder
  private WindowsFitted() {
    if (this.windowsFace().lines.length <= 1) {
      Text(this.windowsFace().lines.length === 1 ? this.windowsFace().lines[0] : '')
        .fontSize(this.fontSize * this.windowsFace().textScale).maxFontScale(this.maxFontScale)
        .fontWeight(this.fontWeight).fontColor(this.tint)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Clip })
        .textAlign(this.textAlign);
    } else {
      Column({ space: 1 }) {
        ForEach(this.windowsFace().lines, (line: string) => {
          Text(line)
            .fontSize(this.fontSize * this.windowsFace().textScale).maxFontScale(this.maxFontScale)
            .fontWeight(this.fontWeight).fontColor(this.tint)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Clip })
            .textAlign(this.textAlign);
        }, (line: string, index: number): string => index + ':' + line + ':' + this.windowsFace().textScale);
      }.alignItems(this.columnAlign());
    }
  }

  build() {
    if (this.os === 'mac') {
      if (!this.singleLine && this.maxWidth > 0) {
        this.MacFitted();
      } else {
        Row({ space: this.gap }) {
          ForEach(this.macModifiers(), (mod: RemoteDesktopModifier) => {
            YuyuIcon({ icon: 'mac-' + mod, iconSize: this.iconSize, tint: this.tint });
          }, (mod: RemoteDesktopModifier): string => mod);
          Text(this.macMainFace())
            .fontSize(this.fontSize).maxFontScale(this.maxFontScale)
            .fontWeight(this.fontWeight).fontColor(this.tint)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        }.alignItems(VerticalAlign.Center);
      }
    } else if (!this.singleLine && this.maxWidth > 0) {
      this.WindowsFitted();
    } else {
      Text(desktopShortcutSymbol(this.language, 'windows', this.item))
        .fontSize(this.fontSize).maxFontScale(this.maxFontScale)
        .fontWeight(this.fontWeight).fontColor(this.tint)
        .maxLines(this.singleLine ? 1 : 2).textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(this.textAlign);
    }
  }
}
