// What the pages of a team are made of: headings, rows, cards and notes.

import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AccountAvatar } from './AccountParts';
import { YuyuButton } from './YuyuControls';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct TeamGroupTitle {
  @Prop title: string = '';
  /** Not shown when it is 0. */
  @Prop count: number = 0;
  /** Marks a group that waits for the user. */
  @Prop hasDot: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 6 }) {
      if (this.hasDot) {
        Text(this.title)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(999);
      } else {
        Text(this.title)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
      }
      if (this.count > 0) {
        Text(String(this.count))
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.faint);
      }
    }
    .width('100%')
    .padding({ left: 2, top: 20, bottom: 6 })
    .accessibilityGroup(true);
  }
}

/** An icon, or somebody's face with a small icon on it. */
@Component
export struct TeamMark {
  @Prop icon: string = '';
  /** The icon's color, or '' for the usual one. */
  @Prop tint: string = '';
  /** Somebody's ID. With one there is a face. */
  @Prop personId: string = '';
  @Prop person: string = '';
  @Prop markSize: number = 38;
  @Prop palette: ThemePalette;

  private scaled(size: number): number {
    return Math.round(size * this.markSize / 38);
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      if (this.personId.length > 0) {
        AccountAvatar({
          accountId: this.personId, name: this.person, url: '', avatarSize: this.markSize - 2,
        });
        if (this.icon.length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: this.icon, iconSize: this.scaled(10), tint: this.palette.ink });
          }
          .width(this.scaled(17))
          .height(this.scaled(17))
          .borderRadius(this.scaled(17) / 2)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .offset({ x: 3, y: 3 });
        }
      } else {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.icon, iconSize: this.scaled(18),
            tint: this.tint.length > 0 ? this.tint : this.palette.iconInk,
          });
        }
        .width(this.markSize)
        .height(this.markSize)
        .borderRadius(this.scaled(11))
        .backgroundColor(this.palette.subtle);
      }
    }
    .width(this.markSize)
    .height(this.markSize)
    .accessibilityLevel('no');
  }
}

/** One thing in a list, with an icon or somebody's face before it. */
@Component
export struct TeamRow {
  @Prop icon: string = '';
  /** The icon's color, or '' for the usual one. */
  @Prop tint: string = '';
  /** Somebody's ID. With one there is a face, and the icon is a small mark on it. */
  @Prop personId: string = '';
  @Prop person: string = '';
  @Prop title: string = '';
  @Prop detail: string = '';
  /** Digits to compare, on a line of their own. */
  @Prop digits: string = '';
  @Prop badge: string = '';
  @Prop isGoodBadge: boolean = false;
  /** Whether it leads somewhere. */
  @Prop opens: boolean = false;
  /** Digits shown whole below the row, with a line about them. */
  @Prop code: string = '';
  @Prop codeSpoken: string = '';
  @Prop codeNote: string = '';
  /** Whether another row comes after it in a card. */
  @Prop hasLine: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onOpen: () => void = () => {};

  /** Beside large words there is no room for it on a narrow screen. */
  private hasBadgeBelow(): boolean {
    return this.textSizeIndex > 4;
  }

  @Builder
  private Badge() {
    Text(this.badge)
      .fontSize(scaledFont(12, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.isGoodBadge ? this.palette.success : this.palette.ink2)
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .borderRadius(7)
      .backgroundColor(this.isGoodBadge ? this.palette.successTint : this.palette.subtle);
  }

  @Builder
  private Line() {
    Column() {
      Row({ space: 12 }) {
        TeamMark({
          icon: this.icon, tint: this.tint, personId: this.personId, person: this.person, palette: this.palette,
        });
        Column({ space: 2 }) {
          Text(this.title)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.detail.length > 0) {
            Text(this.detail)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.digits.length > 0 && this.code.length === 0) {
            Text(this.digits)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .accessibilityLevel('no');
          }
          if (this.badge.length > 0 && this.hasBadgeBelow()) {
            this.Badge();
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
        if (this.badge.length > 0 && !this.hasBadgeBelow()) {
          this.Badge();
        }
        if (this.opens) {
          YuyuIcon({
            icon: this.code.length > 0 ? 'chevron-down' : 'chevron-right', iconSize: 14, tint: this.palette.faint,
          });
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 58 })
      .padding({ top: 9, bottom: 9 })
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true);
      if (this.code.length > 0) {
        Column({ space: 5 }) {
          Text(this.code)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .lineHeight(scaledFont(22, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .copyOption(CopyOptions.LocalDevice)
            .accessibilityText(this.codeSpoken);
          if (this.codeNote.length > 0) {
            Text(this.codeNote)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 50, bottom: 13 });
      }
      if (this.hasLine) {
        Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 50 });
      }
    }
    .width('100%');
  }

  build() {
    if (this.opens) {
      Column() {
        this.Line();
      }
      .width('100%')
      .onClick((): void => this.onOpen());
    } else {
      this.Line();
    }
  }
}

export type TeamTone = 'normal' | 'warning' | 'danger';

/** Something that has to be seen first, with what can be done about it. */
@Component
export struct TeamNote {
  @Prop tone: TeamTone = 'normal';
  @Prop icon: string = '';
  @Prop title: string = '';
  @Prop message: string = '';
  /** What came of the last try. */
  @Prop problem: string = '';
  @Prop action: string = '';
  @Prop actionIcon: string = '';
  @Prop second: string = '';
  /** Whether the first button is at work. */
  @Prop isBusy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onAction: () => void = () => {};
  onSecond: () => void = () => {};

  private tint(): string {
    return this.tone === 'danger' ? this.palette.danger :
      this.tone === 'warning' ? this.palette.warning : this.palette.ink2;
  }

  private ground(): string {
    return this.tone === 'danger' ? this.palette.dangerTint :
      this.tone === 'warning' ? this.palette.warningTint : this.palette.subtle;
  }

  build() {
    Column({ space: 14 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: this.icon, iconSize: 19, tint: this.tint() });
        }
        .width(38)
        .height(38)
        .borderRadius(11)
        .backgroundColor(this.ground())
        .accessibilityLevel('no');
        Column({ space: 4 }) {
          Text(this.title)
            .fontSize(scaledFont(16, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          if (this.message.length > 0) {
            Text(this.message)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .lineHeight(scaledFont(19.5, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
          if (this.problem.length > 0) {
            Text(this.problem)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .lineHeight(scaledFont(18.5, this.textSizeIndex))
              .fontColor(this.palette.dangerStrong);
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
      if (this.action.length > 0) {
        YuyuButton({
          text: this.action, icon: this.actionIcon, buttonStyle: this.tone === 'danger' ? 'subtle' : 'primary',
          enabledState: !this.isBusy, palette: this.palette, textSizeIndex: this.textSizeIndex,
          onTap: (): void => this.onAction(),
        });
      }
      if (this.second.length > 0) {
        YuyuButton({
          text: this.second, buttonStyle: 'subtle', enabledState: !this.isBusy, palette: this.palette,
          textSizeIndex: this.textSizeIndex, onTap: (): void => this.onSecond(),
        });
      }
    }
    .width('100%')
    .padding(16)
    .borderRadius(20)
    .backgroundColor(this.tone === 'danger' ? this.palette.dangerTint : this.palette.card)
    .border({ width: 0.5, color: this.tone === 'danger' ? this.palette.dangerBorder : this.palette.line });
  }
}

@Component
export struct TeamUpdateNote {
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onOpenUpdates: () => void = () => {};

  build() {
    TeamNote({
      icon: 'refresh',
      title: yuyuTeamCopy(this.language).updateRequired,
      action: yuyuInstanceCopy(this.language).actionCheckUpdates,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onAction: (): void => this.onOpenUpdates(),
    });
  }
}

/** Something that goes on by itself or is only worth a small line. */
@Component
export struct TeamSideNote {
  @Prop icon: string = '';
  @Prop title: string = '';
  @Prop message: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 10 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: 16, tint: this.palette.ink3 });
      }
      Column({ space: 3 }) {
        Text(this.title)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .lineHeight(scaledFont(18.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        if (this.message.length > 0) {
          Text(this.message)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .lineHeight(scaledFont(18, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 2, right: 2, top: 8, bottom: 8 })
    .alignItems(VerticalAlign.Top)
    .accessibilityGroup(true);
  }
}

const SKELETON_WIDTHS: number[][] = [[92, 128], [70, 116], [108, 104]];

/** Stands for a row that is not there yet. */
@Component
export struct TeamSkeletonRow {
  @Prop icon: string = '';
  @Prop index: number = 0;
  @Prop palette: ThemePalette;

  private barWidth(line: number): number {
    return SKELETON_WIDTHS[this.index % SKELETON_WIDTHS.length][line];
  }

  build() {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.icon.length > 0) {
          YuyuIcon({ icon: this.icon, iconSize: 18, tint: this.palette.faint });
        }
      }
      .width(38)
      .height(38)
      .borderRadius(11)
      .backgroundColor(this.palette.subtle);
      Column({ space: 9 }) {
        Column().width(this.barWidth(0)).height(9).borderRadius(4.5).backgroundColor(this.palette.subtle);
        Column().width(this.barWidth(1)).height(8).borderRadius(4).backgroundColor(this.palette.subtle);
      }
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height(58)
    .alignItems(VerticalAlign.Center)
    .accessibilityLevel('no');
  }
}

/** All there is to say when there is nothing else to show, with the ways on at the bottom. */
@Component
export struct TeamFullNote {
  @Prop icon: string = '';
  @Prop title: string = '';
  @Prop message: string = '';
  @Prop action: string = '';
  @Prop second: string = '';
  @Prop third: string = '';
  @Prop isThirdOff: boolean = false;
  @Prop topSpace: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onAction: () => void = () => {};
  onSecond: () => void = () => {};
  onThird: () => void = () => {};
  @State private isLow: boolean = false;

  build() {
    Column() {
      Scroll() {
        Column({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: this.icon, iconSize: 26, tint: this.palette.ink });
          }
          .width(60)
          .height(60)
          .borderRadius(30)
          .backgroundColor(this.palette.subtle)
          .margin({ bottom: 10 })
          .accessibilityLevel('no');
          Text(this.title)
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);
          Text(this.message)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .lineHeight(scaledFont(21.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
        }
        .width('100%')
        .padding({ left: 28, right: 28, top: this.topSpace + (this.isLow ? 16 : 88), bottom: 24 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
      Column({ space: 10 }) {
        if (this.action.length > 0) {
          YuyuButton({
            text: this.action, palette: this.palette, textSizeIndex: this.textSizeIndex,
            onTap: (): void => this.onAction(),
          });
        }
        if (this.second.length > 0) {
          YuyuButton({
            text: this.second, buttonStyle: 'subtle', palette: this.palette, textSizeIndex: this.textSizeIndex,
            onTap: (): void => this.onSecond(),
          });
        }
        if (this.third.length > 0) {
          YuyuButton({
            text: this.third, buttonStyle: 'ghost', palette: this.palette, textSizeIndex: this.textSizeIndex,
            enabledState: !this.isThirdOff, onTap: (): void => this.onThird(),
          });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 16 + this.bottomInset });
    }
    .width('100%')
    .height('100%')
    .constraintSize({ maxWidth: 480 })
    .onAreaChange((_old: Area, now: Area): void => {
      this.isLow = typeof now.height === 'number' && now.height < 640;
    });
  }
}
