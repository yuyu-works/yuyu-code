// The permission mode menu, ported from Kettu for iOS ComposerMenus.swift: a heading, then each
// mode's icon, name and what it allows, the current one checked. Full access comes last in red.

import { isBotFullAccessMode, isBotPermissionModeAllowed, wordedText } from '@yuyu/kit';
import type { BotGrantLevel, ConfigChoice, SessionConfig } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { modePendingShortHintText } from '../yuyu/YuyuSessionText';
import { MenuRule } from './ComposerParts';

/** A mode's icon, from its value or name: ask, accept edits, plan, auto or full access. */
export function modeIconOf(value: string, name: string, agentId: string): string {
  const text = `${value} ${name}`.toLowerCase();
  if (isFullAccessMode(value, name, agentId)) return 'alert';
  if (text.includes('plan') || text.includes('read')) return 'eye';
  if (text.includes('accept')) return 'edit';
  if (text.includes('auto')) return 'shield-check';
  return 'shield';
}

/** A mode that never asks, which the menu draws in red. */
export function isFullAccessMode(value: string, name: string, agentId: string): boolean {
  return isBotFullAccessMode(value, agentId, name);
}

@Component
export struct ModeMenuCard {
  @Prop option: SessionConfig;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop cardMaxHeight: number = 320;
  @Prop heading: string = '';
  @Prop locked: boolean = false;
  @Prop lockedNote: string = '';
  @Prop botAgentId: string = '';
  @Prop botChatCeiling: BotGrantLevel | '' = '';
  @Prop hostVersion: string = '';
  @Prop footerNote: string = '';
  @Prop footerActionTitle: string = '';
  onFooterAction: () => void = () => {};
  onPick: (value: string) => void = () => {};

  private isChoiceCapped(choice: ConfigChoice): boolean {
    if (this.botChatCeiling === '' || this.botChatCeiling === 'full') return false;
    return !isBotPermissionModeAllowed(
      this.botAgentId,
      choice.value,
      this.botChatCeiling,
      this.hostVersion.length > 0 ? this.hostVersion : undefined,
    );
  }

  private plain(): ConfigChoice[] {
    return this.option.choices.filter((choice: ConfigChoice): boolean => !isFullAccessMode(choice.value, choice.name, this.botAgentId));
  }

  private full(): ConfigChoice[] {
    return this.option.choices.filter((choice: ConfigChoice): boolean => isFullAccessMode(choice.value, choice.name, this.botAgentId));
  }

  private isChoicePending(choice: ConfigChoice): boolean {
    return this.option.pending !== undefined && this.option.pending.value === choice.value;
  }

  private canCancelPending(choice: ConfigChoice): boolean {
    return this.option.pending !== undefined &&
      this.option.pending.wait !== 'restarting' &&
      this.option.value === choice.value;
  }

  private isChoiceDisabled(choice: ConfigChoice): boolean {
    return this.isChoiceCapped(choice) || (this.locked && !this.canCancelPending(choice));
  }

  private choiceSubtitle(choice: ConfigChoice): string {
    const hint = this.option.pending !== undefined && this.option.pending.value === choice.value
      ? modePendingShortHintText(this.lang, this.option.pending.wait)
      : '';
    const desc = choice.description !== undefined && choice.description.length > 0
      ? wordedText(choice.descriptionMessage, choice.description, this.lang)
      : '';
    if (hint.length > 0 && desc.length > 0) return `${hint} · ${desc}`;
    return hint.length > 0 ? hint : desc;
  }

  build() {
    Column() {
      Text(this.heading)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 12, right: 12, top: 6, bottom: 4 })
        .width('100%');
      Scroll() {
        Column() {
          ForEach(this.plain(), (choice: ConfigChoice) => {
            this.ModeRow(choice, false);
          }, (choice: ConfigChoice): string => choice.value);
          if (this.full().length > 0) {
            if (this.plain().length > 0) {
              MenuRule({ palette: this.palette });
            }
            ForEach(this.full(), (choice: ConfigChoice) => {
              this.ModeRow(choice, true);
            }, (choice: ConfigChoice): string => choice.value);
          }
          if (this.locked && this.lockedNote.length > 0) {
            MenuRule({ palette: this.palette });
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
              Text(this.lockedNote)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
            .padding({ left: 12, right: 12, top: 8, bottom: 8 });
          }
          if (this.footerNote.length > 0) {
            MenuRule({ palette: this.palette });
            Column({ space: 4 }) {
              Text(this.footerNote)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
              if (this.footerActionTitle.length > 0) {
                Text(this.footerActionTitle)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .onClick((): void => this.onFooterAction());
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 12, right: 12, top: 6, bottom: 8 });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: this.cardMaxHeight })
      .width('100%');
    }
    .width('100%')
    .padding(6);
  }

  @Builder
  private ModeRow(choice: ConfigChoice, full: boolean) {
    Row({ space: 11 }) {
      YuyuIcon({
        icon: modeIconOf(choice.value, choice.name, this.botAgentId),
        iconSize: 18,
        tint: full ? this.palette.dangerStrong : this.palette.iconInk,
      })
        .width(20)
        .alignSelf(ItemAlign.Start)
        .margin({ top: 2 });
      Column({ space: 2 }) {
        Text(wordedText(choice.nameMessage, choice.name, this.lang))
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontWeight(this.option.value === choice.value || this.isChoicePending(choice) ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(full ? this.palette.dangerStrong : this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.choiceSubtitle(choice).length > 0) {
          Text(this.choiceSubtitle(choice))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(full ? this.palette.dangerStrong : this.palette.ink3)
            .opacity(full ? 0.85 : 1);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (this.isChoiceCapped(choice)) {
        YuyuIcon({ icon: 'lock', iconSize: 14, tint: this.palette.faint });
      } else if (this.option.value === choice.value) {
        YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
      } else if (this.isChoicePending(choice)) {
        YuyuIcon({ icon: 'clock', iconSize: 15, tint: full ? this.palette.dangerStrong : this.palette.control });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(12)
    .backgroundColor(this.option.value === choice.value ? this.palette.hover : Color.Transparent)
    .opacity(this.isChoiceDisabled(choice) ? 0.45 : 1)
    .enabled(!this.isChoiceDisabled(choice))
    .onClick(() => {
      if (!this.isChoiceDisabled(choice)) this.onPick(choice.value);
    });
  }
}
