// Compact Channel plugins group card & 58vp channel row —
// 1:1 port of Kettu for iOS BotChannelCardView.swift.

import {
  botBindingFor,
  botChannelDescription,
  botChannelTitle,
} from '@yuyu/kit';
import type { BotChannelView, BotView } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botActionFailedLead } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botChannelStateText, botPlural, botReplyModeText, botStrings } from '../theme/BotStrings';
import { scaledFont } from '../theme/Typography';
import { BotMiniTag, BotPluginIconTile } from './BotBadges';
import { YuyuIcon } from './YuyuIcon';
import { SettingSwitch } from './SettingSwitch';

@Component
export struct BotChannelCompactRow {
  @ObjectLink store: AppStore;
  @Prop channel: BotChannelView;
  @Prop bot: BotView | undefined = undefined;
  @Prop showHostName: boolean = false;
  @Prop setupOnly: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onSelect: () => void = () => {};

  private liveChannel(): BotChannelView {
    return this.store.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === this.channel.hostId && c.channelKey === this.channel.channelKey) ?? this.channel;
  }

  private liveBot(): BotView | undefined {
    if (this.bot === undefined) return undefined;
    return this.store.botById(this.bot.hostId, this.bot.id) ?? this.bot;
  }

  private hostName(): string {
    return this.store.hostById(this.channel.hostId)?.name ?? this.channel.hostId;
  }

  private hostConnected(): boolean {
    return this.store.isHostConnected(this.channel.hostId);
  }

  private isEnabled(): boolean {
    const lb = this.liveBot();
    const ch = this.liveChannel();
    if (lb !== undefined) {
      return botBindingFor(lb, ch.channelKey)?.enabled === true;
    }
    return ch.config.enabled;
  }

  private defaultTagText(): string {
    const ch = this.liveChannel();
    const defaultId = ch.config.defaultBotId;
    if (defaultId === null || defaultId === undefined || defaultId.length === 0) return '';
    const lb = this.liveBot();
    if (lb !== undefined) {
      return defaultId === lb.id ? botStrings(this.lang).defaultLabel : '';
    }
    const matched = this.store.botById(ch.hostId, defaultId);
    if (matched === undefined) return '';
    const shortName = matched.name.split(' ')[0] ?? matched.name;
    return this.lang === 'zh-CN' ? `默认: ${shortName}` : `Default: ${shortName}`;
  }

  private statusText(ch: BotChannelView): string {
    if (ch.missingRequiredSettings.length > 0) return botStrings(this.lang).needsSetup;
    return botChannelStateText(ch.state, this.lang);
  }

  private statusColor(ch: BotChannelView): string {
    if (ch.missingRequiredSettings.length > 0) return this.palette.warning;
    switch (ch.state) {
      case 'connected': return this.palette.success;
      case 'connecting':
      case 'reconnecting': return this.palette.warning;
      case 'error': return this.palette.danger;
      default: return this.palette.ink3;
    }
  }

  private detailText(ch: BotChannelView): string {
    const s = botStrings(this.lang);
    const lb = this.liveBot();
    const binding = lb !== undefined ? botBindingFor(lb, ch.channelKey) : undefined;
    if (ch.missingRequiredSettings.length > 0) {
      if (ch.capabilities.scopes === true && binding?.scope !== undefined && binding.scope.length > 0) {
        const count = botPlural(binding.scope.length, 'scope', 'scopes', this.lang, '个范围');
        return this.lang === 'zh-CN' ? `已允许 ${count}` : `${count} allowed`;
      }
      return this.lang === 'zh-CN' ? `在 ${this.hostName()} 上配置` : `Configure on ${this.hostName()}`;
    }
    if (lb !== undefined) {
      if (binding?.replyMode !== undefined && binding.replyMode.length > 0) {
        return botReplyModeText(binding.replyMode, this.lang);
      }
      if (binding?.scope !== undefined && binding.scope.length > 0) {
        return botPlural(binding.scope.length, 'scope', 'scopes', this.lang, '个范围');
      }
    }
    const parts: string[] = [];
    if (this.showHostName) parts.push(this.hostName());
    if (ch.detail !== undefined && ch.detail.length > 0) {
      parts.push(ch.detail);
    } else if (ch.config.ownerIds.length > 0) {
      parts.push(s.pairedOwnerDm);
    } else {
      const desc = botChannelDescription(ch, this.lang);
      if (desc !== null) parts.push(desc);
    }
    return parts.join(' · ');
  }

  private toggleKey(): string {
    const ch = this.liveChannel();
    const lb = this.liveBot();
    return lb !== undefined
      ? `bot:channel:${ch.hostId}/${lb.id}/${ch.channelKey}:enabled`
      : `bot:channel:${ch.hostId}/${ch.channelKey}:enabled`;
  }

  private toggleChannel(enabled: boolean): Promise<boolean> {
    if (!this.hostConnected()) return Promise.resolve(false);
    const ch = this.liveChannel();
    const lb = this.liveBot();
    if (lb !== undefined && (lb.hostId !== ch.hostId || this.store.botById(ch.hostId, lb.id) === undefined)) {
      return Promise.resolve(false);
    }
    return this.store.runBotAction(
      this.toggleKey(),
      botActionFailedLead(enabled ? 'channel_enable' : 'channel_disable', this.lang),
      this.lang,
      async (): Promise<void> => {
        if (lb !== undefined) {
          await this.store.bindBotChannel(ch.hostId, lb.id, ch.channelKey, { enabled });
        } else {
          await this.store.configureBotChannel(ch.hostId, ch.channelKey, { enabled });
        }
      },
    );
  }

  build() {
    Row({ space: 11 }) {
      Row({ space: 11 }) {
        BotPluginIconTile({
          channel: this.liveChannel(),
          tileSize: 34,
          radius: 9,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
        });

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(botChannelTitle(this.liveChannel(), this.lang))
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.defaultTagText().length > 0) {
              BotMiniTag({
                text: this.defaultTagText(),
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 5 }) {
            if (!this.setupOnly) {
              Text(this.statusText(this.liveChannel()))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.statusColor(this.liveChannel()))
                .maxLines(1);
              if (this.detailText(this.liveChannel()).length > 0) {
                Text('·')
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Text(this.detailText(this.liveChannel()))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
            } else {
              Text(botChannelDescription(this.liveChannel(), this.lang) ??
                botChannelStateText(this.liveChannel().state, this.lang))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .onClick((): void => this.onSelect());

      if (this.setupOnly || this.liveChannel().missingRequiredSettings.length > 0) {
        Row({ space: 2 }) {
          Text(botStrings(this.lang).setup)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk);
          YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.primaryInk });
        }
        .padding({ left: 10, right: 10 })
        .height(28)
        .backgroundColor(this.palette.primaryBg)
        .borderRadius(9)
        .onClick((): void => this.onSelect());
      } else {
        SettingSwitch({
          on: this.isEnabled(),
          usable: this.hostConnected() && !this.store.isBotActionBusy(this.toggleKey()),
          onColor: this.palette.switchOn,
          track: this.palette.track,
          onSet: (isOn: boolean): Promise<boolean> => this.toggleChannel(isOn),
        });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 58 })
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center);
  }
}

@Component
export struct BotChannelsGroupCard {
  @ObjectLink store: AppStore;
  @Prop channels: BotChannelView[] = [];
  @Prop bot: BotView | undefined = undefined;
  @Prop showHostName: boolean = false;
  @Prop setupOnly: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onSelect: (channel: BotChannelView) => void = () => {};

  build() {
    Column({ space: 0 }) {
      ForEach(this.channels, (channel: BotChannelView, index: number) => {
        if (index > 0) {
          Divider()
            .color(this.palette.lineSubtle)
            .strokeWidth(0.5)
            .margin({ left: 59 });
        }
        BotChannelCompactRow({
          store: this.store,
          channel,
          bot: this.bot,
          showHostName: this.showHostName,
          setupOnly: this.setupOnly,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onSelect: (): void => this.onSelect(channel),
        });
      }, (ch: BotChannelView): string => `${ch.hostId}/${ch.channelKey}`);
    }
    .width('100%')
    .backgroundColor(this.palette.card)
    .borderRadius(18)
    .border({ width: 0.5, color: this.palette.line });
  }
}
