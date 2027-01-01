import { canonicalModifiers, shortcutKey } from '@yuyu/kit';
import type { RemoteDesktopModifier, RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import { desktopShortcutKeyFace, desktopShortcutSymbol } from '../yuyu/DesktopShortcutStrings';
import { YuyuIcon } from './YuyuIcon';

// Shared visual keycap face: solid YuyuIcon modifiers + main key text on Mac, plain text on Windows.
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
  @Prop textAlign: TextAlign = TextAlign.Center;

  private macModifiers(): RemoteDesktopModifier[] {
    return canonicalModifiers(shortcutKey(this.item, 'mac').modifiers, 'mac');
  }

  private macMainFace(): string {
    return desktopShortcutKeyFace(this.language, 'mac', shortcutKey(this.item, 'mac').code);
  }

  build() {
    if (this.os === 'mac') {
      Row({ space: this.gap }) {
        ForEach(this.macModifiers(), (mod: RemoteDesktopModifier) => {
          YuyuIcon({ icon: 'mac-' + mod, iconSize: this.iconSize, tint: this.tint });
        }, (mod: RemoteDesktopModifier): string => mod);
        Text(this.macMainFace())
          .fontSize(this.fontSize).maxFontScale(this.maxFontScale)
          .fontWeight(this.fontWeight).fontColor(this.tint)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
      }.alignItems(VerticalAlign.Center);
    } else {
      Text(desktopShortcutSymbol(this.language, 'windows', this.item))
        .fontSize(this.fontSize).maxFontScale(this.maxFontScale)
        .fontWeight(this.fontWeight).fontColor(this.tint)
        .maxLines(this.singleLine ? 1 : 2).textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(this.textAlign);
    }
  }
}
