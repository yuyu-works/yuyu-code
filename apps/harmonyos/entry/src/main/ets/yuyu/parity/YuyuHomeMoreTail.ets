import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';

export interface HomeMoreTailView {
  more: number;
  all: boolean;
  loading: boolean;
  label: string;
  status: string;
  statusUrgent: boolean;
  allText: string;
  allLabel: string;
  canShorten: boolean;
  shortened: boolean;
  toggleLabel: string;
  onlyShorten: boolean;
  accessibilityLabel: string;
}

export interface HomeSentTailView {
  label: string;
  status: string;
  statusUrgent: boolean;
  accessibilityLabel: string;
}

@Component
export struct YuyuHomeMoreTail {
  @Prop data: HomeMoreTailView;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onMore: () => void = () => {};
  onOpenAll: () => void = () => {};
  onShorten: () => void = () => {};

  @Builder
  private ShortenButton() {
    Stack() {
      Stack() {
        YuyuIcon({ icon: this.data.shortened ? 'chevron-down' : 'chevron-up', iconSize: 14, tint: this.palette.ink2 });
      }.width(30).height(30).borderRadius(15).backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle });
    }.width(44).height(44).flexShrink(0).displayPriority(3)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.data.toggleLabel)
      .onClick((): void => this.onShorten());
  }

  build() {
    Row() {
      if (this.data.onlyShorten) {
        Blank();
        this.ShortenButton();
      } else {
        // Icon slot starts at 12 + 13 = 25vp, width 40vp, aligning with card mark;
        // label starts at +12 = 77vp and never truncates.
        Row() {
          Stack() {
            if (this.data.loading) {
              TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16, reduceMotion: this.reduceMotion });
            } else {
              YuyuIcon({
                icon: this.data.all && this.data.more === 0 ? 'chevron-up' : 'chevron-down',
                iconSize: 16,
                tint: this.palette.ink2,
              });
            }
          }.width(40).height(44).flexShrink(0);
          Text(this.data.label)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(this.textSizeIndex > 2 ? 2 : 1)
            .flexShrink(this.textSizeIndex > 2 ? 1 : 0)
            .margin({ left: 12 });
        }.constraintSize({ minHeight: 44 }).alignItems(VerticalAlign.Center)
          .flexShrink(this.textSizeIndex > 2 ? 1 : 0).displayPriority(3)
          .enabled(!this.data.loading)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.data.accessibilityLabel)
          .onClick((): void => this.onMore());

        // Hidden activity summary drops first on narrow screens (displayPriority 1).
        if (this.data.status.length > 0 && !this.data.loading && !(this.data.all && this.data.more === 0)) {
          Text(' · ' + this.data.status)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.data.statusUrgent ? this.palette.att : this.palette.ink3)
            .maxLines(1).flexShrink(1).displayPriority(1)
            .padding({ top: 11, bottom: 11 })
            .accessibilityLevel('no')
            .onClick((): void => this.onMore());
        }

        Blank().layoutWeight(1).displayPriority(3);

        // "All" word drops second (displayPriority 2), leaving the chevron always visible.
        if (this.data.allText.length > 0) {
          Text(this.data.allText)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1).flexShrink(0).displayPriority(2)
            .padding({ left: 6, right: 2, top: 11, bottom: 11 })
            .accessibilityLevel('no')
            .onClick((): void => this.onOpenAll());
        }
        Stack() {
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
        }.constraintSize({ minWidth: 28, minHeight: 44 }).flexShrink(0).displayPriority(3)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.data.allLabel)
          .onClick((): void => this.onOpenAll());

        if (this.data.canShorten && !this.data.all) {
          this.ShortenButton();
        }
      }
    }.width('100%').constraintSize({ minHeight: 44 })
      .padding({ left: 13, right: (this.data.canShorten && !this.data.all) || this.data.onlyShorten ? 4 : 12 })
      .margin({ top: -5 }).alignItems(VerticalAlign.Center);
  }
}

@Component
export struct YuyuHomeSentTail {
  @Prop data: HomeSentTailView;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Row() {
      Blank().width(40).flexShrink(0);
      Text() {
        Span(this.data.label).fontColor(this.palette.ink2);
        if (this.data.status.length > 0) {
          Span(' · ').fontColor(this.palette.ink3);
          Span(this.data.status).fontColor(this.data.statusUrgent ? this.palette.att : this.palette.ink3);
        }
      }.fontSize(scaledFont(15, this.textSizeIndex))
        .maxLines(this.textSizeIndex > 2 ? 2 : 1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1).margin({ left: 12, right: 6 });
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 }).flexShrink(0);
    }.width('100%').constraintSize({ minHeight: 44 })
      .padding({ left: 13, right: 16 }).margin({ top: -5 }).alignItems(VerticalAlign.Center)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.data.accessibilityLabel)
      .onClick((): void => this.onTap());
  }
}
