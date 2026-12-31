// The round and capsule buttons on glass, for the top bars and the drawers.
// Material rules: docs/architecture.md#liquid-glass-material.

import { BarSize, TypeSize } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

export function glassOptions(palette: ThemePalette, isDark: boolean): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    colorMode: isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    inactiveColor: palette.card,
  };
}

export function glassEdge(palette: ThemePalette, isDark: boolean): BorderOptions {
  return { width: 0.5, color: isDark ? palette.lineStrong : palette.line };
}

export function glassShadow(isDark: boolean, palette: ThemePalette): ShadowOptions {
  return { radius: 8, color: isDark ? palette.scrim : palette.line, offsetY: 2 };
}

/** One round button on glass. */
@Component
export struct GlassButton {
  @Prop icon: string = '';
  @Prop label: string = '';
  @Prop spokenState: string = '';
  @Prop buttonSize: number = BarSize.drawerButton;
  @Prop iconSize: number = 20;
  /** The icon's colour, the ink unless given. */
  @Prop tint: string = '';
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.isDark) {
        // The thin material turns near black over a dark page: a light veil inside lifts it.
        Column().width('100%').height('100%').backgroundColor(this.palette.line);
      }
      YuyuIcon({
        icon: this.icon, iconSize: this.iconSize, tint: this.tint.length > 0 ? this.tint : this.palette.ink,
      })
        .accessibilityLevel('no-hide-descendants');
    }
    .width(this.buttonSize)
    .height(this.buttonSize)
    .borderRadius(this.buttonSize / 2)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark))
    .shadow(glassShadow(this.isDark, this.palette))
    .opacity(this.pressed ? 0.7 : 1)
    .responseRegion(this.buttonSize < 48
      ? { x: -(48 - this.buttonSize) / 2, y: -(48 - this.buttonSize) / 2, width: 48, height: 48 }
      : { x: 0, y: 0, width: '100%', height: '100%' })
    .enabled(this.usable)
    .accessibilityGroup(true).accessibilityText(this.label)
    .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityDescription(this.spokenState)
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick((): void => this.onTap());
  }
}

/** Icon buttons that share one glass capsule. */
@Component
export struct GlassGroup {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @BuilderParam content: () => void = this.Nothing;

  @Builder
  Nothing() {
  }

  build() {
    Row() {
      this.content();
    }
    .height(BarSize.button)
    .borderRadius(BarSize.button / 2)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark))
    .shadow(glassShadow(this.isDark, this.palette));
  }
}

/** One icon of a `GlassGroup`. */
@Component
export struct GlassGroupIcon {
  @Prop icon: string = '';
  @Prop label: string = '';
  @Prop palette: ThemePalette;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({ icon: this.icon, iconSize: 19, tint: this.palette.ink })
        .accessibilityLevel('no-hide-descendants');
    }
    .width(BarSize.button)
    .height(BarSize.button)
    .responseRegion({ x: 0, y: -2, width: '100%', height: 48 })
    .accessibilityGroup(true).accessibilityText(this.label)
    .accessibilityRole(AccessibilityRoleType.BUTTON);
  }
}

/** The capsule at a tab title's end, such as New or a filter with a chevron. */
@Component
export struct TitlePill {
  @Prop title: string = '';
  @Prop icon: string = '';
  @Prop menu: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 6 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: 15, tint: this.palette.control })
          .accessibilityLevel('no-hide-descendants');
      }
      Text(this.title)
        .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .wordBreak(WordBreak.BREAK_WORD).flexShrink(1);
      if (this.menu) {
        YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
    }
    .constraintSize({ minHeight: BarSize.button })
    .accessibilityGroup(true).accessibilityText(this.title).accessibilityRole(AccessibilityRoleType.BUTTON)
    .padding({ left: 14, right: 14, top: 6, bottom: 6 })
    .borderRadius(18)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark));
  }
}
