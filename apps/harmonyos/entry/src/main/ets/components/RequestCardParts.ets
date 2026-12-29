// Shared visual building blocks for in-session request cards and settled lines,
// ported from Kettu for iOS CardParts.swift.

import {
  formatCountdown, hostMessageText, KETTU_ALLOW_READ_ONLY_OPTION_ID, permissionRuleText, visibleText, wordedText,
} from '@yuyu/kit';
import type { PermissionOption } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { resolvePermissionOptionLabel, resolvePlanOptionLabel } from '../yuyu/YuyuServerCopy';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export function permissionOptionLabel(opt: PermissionOption, lang: AppLanguage): string {
  if (opt.kind === 'reject_always') return requestStrings(lang).alwaysDeny;
  return permissionRuleText(opt.ruleMeta, lang) ?? hostMessageText(opt.labelMessage, lang) ??
    resolvePermissionOptionLabel(opt.optionId, opt.kind, opt.label, lang);
}

export function planOptionLabel(opt: PermissionOption, lang: AppLanguage): string {
  return hostMessageText(opt.labelMessage, lang) ?? resolvePlanOptionLabel(opt.optionId, opt.label, lang);
}

// Keep the whole scope next to the answers even when the button fits only one line.
@Component
export struct ReadOnlyStepScope {
  @Prop options: PermissionOption[];
  @Prop lang: AppLanguage;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  private option(): PermissionOption | undefined {
    return this.options.find((opt: PermissionOption): boolean =>
      opt.kind === 'allow_always' && opt.optionId === KETTU_ALLOW_READ_ONLY_OPTION_ID);
  }

  private description(): string {
    const opt = this.option();
    return opt ? visibleText(wordedText(opt.descriptionMessage, opt.description ?? '', this.lang)) : '';
  }

  build() {
    if (this.description().length > 0) {
      Column({ space: 2 }) {
        Text(permissionOptionLabel(this.option()!, this.lang))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(this.description())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink2);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

@Component
export struct RequestAgentHeading {
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop title: string = '';
  @Prop badgeText: string = '';
  @Prop badgeDanger: boolean = false;
  @Prop icon: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  build() {
    Row({ space: 8 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: 16, tint: this.palette.ink });
      } else if (agentMarkMedia(this.agentId, this.isDark) !== null) {
        Image(agentMarkMedia(this.agentId, this.isDark) as Resource)
          .width(18)
          .height(18)
          .objectFit(ImageFit.Contain);
      } else {
        Stack({ alignContent: Alignment.Center }) {
          Text(this.agentName.length > 0 ? this.agentName.substring(0, 1).toUpperCase() : '?')
            .fontSize(10)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        .width(18)
        .height(18)
        .borderRadius(9)
        .backgroundColor(this.palette.subtle);
      }

      Text(this.title)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      if (this.badgeText.length > 0) {
        Text(this.badgeText)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.badgeDanger ? this.palette.dangerStrong : this.palette.ink2)
          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
          .backgroundColor(this.badgeDanger ? this.palette.dangerTint : this.palette.subtle)
          .borderRadius(999);
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }
}

/** The command or file a request is about, whole: a long one scrolls here, so the answers stay in view. */
@Component
export struct RequestSubject {
  @Prop @Watch('showStart') subject: string = '';
  @Prop palette: ThemePalette;
  @Prop baseSize: number = 13.5;
  @Prop shownHeight: number = 150;
  @Prop textSizeIndex: number = 2;
  private scroller: Scroller = new Scroller();

  private showStart(): void {
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
  }

  build() {
    Scroll(this.scroller) {
      Text(this.subject)
        .fontSize(scaledFont(this.baseSize, this.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .width('100%');
    }
    .width('100%')
    .constraintSize({ maxHeight: this.shownHeight })
    .scrollBar(BarState.On)
    .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST });
  }
}

@Component
export struct RequestReasonBar {
  @Prop reason: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    if (this.reason.length > 0) {
      Row({ space: 8 }) {
        Column()
          .width(2)
          .constraintSize({ minHeight: 16 })
          .backgroundColor(this.palette.lineStrong)
          .borderRadius(1);
        Text(this.reason)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
    }
  }
}

@Component
export struct RequestCountdown {
  @Prop expiresAt: number = 0;
  /** What to add to the computer's times to get this phone's. */
  @Prop clockOffset: number = 0;
  @Prop closes: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State now: number = Date.now();
  private timer: number = -1;

  aboutToAppear(): void {
    this.now = Date.now();
    if (this.expiresAt > 0) {
      this.timer = setInterval((): void => {
        this.now = Date.now();
      }, 1000);
    }
  }

  aboutToDisappear(): void {
    clearInterval(this.timer);
  }

  private labelText(): string {
    const s = requestStrings(this.lang);
    const time = formatCountdown(this.expiresAt + this.clockOffset, this.now);
    return (this.closes ? s.closesIn : s.autoDenyIn).replace('{time}', time);
  }

  build() {
    if (this.expiresAt > 0) {
      Row({ space: 4 }) {
        YuyuIcon({ icon: 'clock', iconSize: 12, tint: this.palette.ink3 });
        Text(this.labelText())
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
    }
  }
}

@Component
export struct RequestChoiceMark {
  @Prop multi: boolean = false;
  @Prop checked: boolean = false;
  @Prop palette: ThemePalette;

  build() {
    if (this.multi) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.checked) {
          YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
        }
      }
      .width(18)
      .height(18)
      .borderRadius(5)
      .backgroundColor(this.checked ? this.palette.control : Color.Transparent)
      .border({ width: 1.5, color: this.checked ? this.palette.control : this.palette.lineStrong });
    } else {
      Stack({ alignContent: Alignment.Center }) {
        if (this.checked) {
          Column()
            .width(8)
            .height(8)
            .borderRadius(4)
            .backgroundColor(this.palette.control);
        }
      }
      .width(18)
      .height(18)
      .borderRadius(9)
      .backgroundColor(Color.Transparent)
      .border({ width: 1.5, color: this.checked ? this.palette.control : this.palette.lineStrong });
    }
  }
}

export type DoneLineTone = 'ok' | 'danger' | 'muted' | 'warning';

@Component
export struct RequestDoneLine {
  @Prop icon: string = 'check-circle';
  @Prop tone: DoneLineTone = 'ok';
  @Prop text: string = '';
  @Prop deviceName: string = '';
  @Prop trailingLabel: string = '';
  @Prop trailingDanger: boolean = false;
  @Prop trailingDisabled: boolean = false;
  @Prop trailingBusy: boolean = false;
  @Prop expanded: boolean = false;
  @Prop expandable: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTrailingClick: () => void = () => {};
  onToggleExpand: () => void = () => {};

  private iconColor(): string {
    if (this.tone === 'ok') return this.palette.ok;
    if (this.tone === 'danger') return this.palette.dangerStrong;
    if (this.tone === 'warning') return this.palette.warning;
    return this.palette.threadFaint;
  }

  build() {
    Row({ space: 7 }) {
      YuyuIcon({ icon: this.icon, iconSize: 14, tint: this.iconColor() });
      Text(this.text)
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(this.palette.threadMuted)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      if (this.deviceName.length > 0) {
        Text(this.deviceName)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.threadFaint)
          .maxLines(1);
      }

      if (this.trailingLabel.length > 0) {
        Row({ space: 5 }) {
          if (this.trailingBusy) {
            TurnDots({
              phase: 'chase',
              color: this.trailingDanger ? this.palette.danger : this.palette.control,
              dotGridSize: 12,
            });
          }
          Text(this.trailingLabel)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.trailingDanger ? this.palette.danger : this.palette.control);
        }
        .alignItems(VerticalAlign.Center)
        .opacity(this.trailingDisabled && !this.trailingBusy ? 0.45 : 1)
        .padding({ left: 6, right: 2, top: 4, bottom: 4 })
        .onClick((): void => {
          if (!this.trailingDisabled && !this.trailingBusy) this.onTrailingClick();
        });
      }

      if (this.expandable) {
        YuyuIcon({
          icon: this.expanded ? 'chevron-up' : 'chevron-down',
          iconSize: 12,
          tint: this.palette.threadFaint,
        });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 26 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (this.expandable) this.onToggleExpand();
    });
  }
}

@Component
export struct RequestWaitingFooter {
  @Prop text: string = '';
  @Prop expiresAt: number = 0;
  @Prop clockOffset: number = 0;
  @Prop closes: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 8 }) {
      Text(this.text.length > 0 ? this.text : requestStrings(this.lang).waitingForYou)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.att)
        .layoutWeight(1);

      if (this.expiresAt > 0) {
        RequestCountdown({
          expiresAt: this.expiresAt,
          clockOffset: this.clockOffset,
          closes: this.closes,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
        });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 7, bottom: 8 });
  }
}
