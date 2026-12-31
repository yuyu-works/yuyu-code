import { LengthMetrics } from '@kit.ArkUI';
import { AgentMark } from '../../components/AgentMark';
import { YuyuIcon } from '../../components/YuyuIcon';
import { usageText } from '../../components/UsageFormat';
import { usageLimitsDuration } from '../../state/UsageLimitsFormat';
import type { ThemePalette } from '../../theme/Palette';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { scaledFont } from '../../theme/Typography';
import { usageStyle } from './UsageStyle';
import { QuotaRings } from './QuotaCard';
import type { RingArc } from './QuotaBoard';
import { balanceAmount, ProviderBoard } from './ProviderBoard';
import type { ProviderRow } from './ProviderBoard';

function providerMark(item: ProviderRow, dark: boolean): Resource | null {
  const id = (item.preset || item.reader).toLowerCase();
  if (id.startsWith('deepseek')) return $r('app.media.usage_deepseek');
  if (id.startsWith('moonshot') || id.startsWith('kimi')) return dark ? $r('app.media.usage_kimi_dark') : $r('app.media.usage_kimi');
  if (id.startsWith('openrouter')) return dark ? $r('app.media.usage_openrouter_dark') : $r('app.media.usage_openrouter');
  if (id.startsWith('siliconflow')) return $r('app.media.usage_siliconflow');
  if (id.startsWith('zhipu') || id === 'zai') return $r('app.media.usage_zhipu');
  if (id.startsWith('bailian') || id.startsWith('dashscope')) return $r('app.media.usage_bailian');
  if (id.startsWith('qwen')) return $r('app.media.usage_qwen');
  if (id === 'yuyu' || id === 'yuyu-api') return $r('app.media.usage_yuyu');
  if (id === 'new-api' || id === 'sub2api') return $r('app.media.usage_newapi');
  return null;
}

@Component
export struct ProviderCards {
  @Prop board: ProviderBoard;
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop dark: boolean = false;
  @Prop step: number = 2;
  @Prop widthVp: number = 390;
  @Prop now: number = 0;
  @Prop mixed: boolean = false;
  @Prop reading: boolean = false;
  onRead: (item: ProviderRow) => void = () => {};
  onEdit: (item: ProviderRow) => void = () => {};
  onWebsite: (item: ProviderRow) => void = () => {};
  onStats: () => void = () => {};

  private t(en: string, zh: string): string { return usageText(this.language, en, zh); }
  private font(n: number): number { return scaledFont(n, this.step); }
  private cardWidth(): number {
    const columns = this.step > 4 ? 1 : Math.max(2, Math.floor((this.widthVp - 22) / 190));
    return (this.widthVp - 22) / columns - 10;
  }
  private amount(item: ProviderRow, n?: number | null): string {
    return n == null ? '—' : balanceAmount(n, item.read.currency, this.language);
  }
  private narrow(): boolean { return this.widthVp < 392 && this.step <= 4; }
  private age(item: ProviderRow): string {
    const elapsed = this.now - (item.read.at ?? 0);
    const hours = Math.floor(elapsed / 3600000);
    const time = hours > 0 && hours < 24 ? this.t(hours + 'h', hours + ' 小时') :
      usageLimitsDuration(elapsed, this.language);
    return time + this.t(' ago', '前的数');
  }
  private arcs(item: ProviderRow): RingArc[] {
    return [{ name: '', elapsed: 0, reset: '', percent: item.read.percent ?? 0,
      level: item.read.tone === 'bad' ? 2 : item.read.tone === 'warn' ? 1 : 0 }];
  }
  private agentCount(count: number): string {
    return this.t(count === 1 ? '1 agent' : count + ' agents', count + ' 个智能体在用');
  }
  private quotaNote(item: ProviderRow): string {
    const left = this.amount(item, item.read.left);
    return this.t(left + ' left', '还剩 ' + left);
  }
  private barHeight(cost: number): number {
    const peak = this.board.monthCosts.reduce((a, b) => Math.max(a, b), 0);
    return cost > 0 ? Math.max(1, 44 * cost / peak) : 0;
  }

  @Builder
  private Mark(item: ProviderRow, list: boolean) {
    if (providerMark(item, this.dark)) {
      Image(providerMark(item, this.dark)!).width(list ? 22 : 18).height(list ? 22 : 18)
        .objectFit(ImageFit.Contain).borderRadius(item.preset === 'yuyu-api' || item.preset === 'yuyu' ? 5 : 0);
    } else {
      Text((Array.from(item.name)[0] ?? '').toUpperCase()).fontSize(list ? 14 : 12).fontColor(this.palette.ink2)
        .fontWeight(600).textAlign(TextAlign.Center).width(list ? 22 : 18).height(list ? 22 : 18)
        .backgroundColor(usageStyle(this.dark).rail).borderRadius(5).accessibilityLevel('no');
    }
    Column({ space: 2 }) {
      Text(item.name).fontSize(this.font(list ? 15.5 : this.narrow() ? 13.5 : 14.5))
        .fontWeight(list ? 400 : 600).letterSpacing(-0.25).fontColor(this.palette.ink)
        .maxLines(this.step > 4 || list ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (item.hostName) {
        Text(item.hostName).fontSize(this.font(12)).fontColor(this.palette.ink3)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
  }

  @Builder
  private Agents(item: ProviderRow) {
    if (item.agents.length) {
      Row({ space: 5 }) {
        ForEach(item.agents.slice(0, 3), (id: string) => {
          AgentMark({ agentId: id, agentName: '', markSize: 15, ink: this.palette.ink, isDark: this.dark });
        });
      }
    }
  }

  @Builder
  private Part(label: string, value: string, keyLimit: boolean) {
    Row({ space: 3 }) {
      Text(label).fontSize(this.font(keyLimit && !this.narrow() ? 14 : 12.5)).fontColor(this.palette.ink3);
      Text(value).fontSize(this.font(this.narrow() ? 12.5 : 14))
        .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(this.font(this.narrow() ? 12.5 : 14)))
        .fontColor(keyLimit ? this.palette.ink : this.palette.ink2).textAlign(TextAlign.End).layoutWeight(1);
    }.width('100%').constraintSize({ minHeight: this.font(keyLimit ? 20 : 16) });
  }

  @Builder
  private Key(item: ProviderRow) {
    Row({ space: this.narrow() ? 8 : 13 }) {
      QuotaRings({ arcs: this.arcs(item), diameter: this.narrow() ? 54 : 62, dark: this.dark });
      Column() {
        if (item.read.tone === 'bad') {
          Text(this.t('Used up', '已用完')).fontWeight(600).fontSize(this.font(14)).fontColor(usageStyle(this.dark).danger);
        } else {
          this.Part(this.t('Used', '已用'), item.read.percent + '%', true);
        }
        this.Part(this.t('Limit', '上限'), this.amount(item, item.read.limit).replace(/\.00$/, ''), true);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
    }.width('100%');
  }

  @Builder
  private Value(item: ProviderRow) {
    if (item.read.kind === 'quota') {
      this.Key(item);
    } else if (item.read.kind === 'unlimited' || item.read.kind === 'key') {
      Text(item.read.kind === 'key' ? this.t('Invalid key', '密钥失效了') : this.t('Unlimited', '不限额'))
        .fontWeight(600).fontSize(this.font(this.narrow() ? 18.5 : 20)).lineHeight(this.font(30))
        .fontColor(item.read.kind === 'key' ? usageStyle(this.dark).warning : this.palette.ink);
      Text(item.read.kind === 'key' ? this.t(item.name + ' doesn’t recognize this key', item.name + '不认这把密钥') :
        this.t('This key has no spending limit', '这把密钥没设上限'))
        .fontColor(this.palette.ink3).fontSize(this.font(this.narrow() ? 12 : 12.5)).lineHeight(this.font(16));
    } else if (item.read.kind === 'unread') {
      Text(this.t('Not read yet', '尚未读取')).fontColor(this.palette.ink3).fontSize(this.font(14));
    } else {
      Column() {
        Text(this.amount(item, item.read.kind === 'failed' ? item.read.old : item.read.amount))
          .fontFamily(usageNumberFont()).fontWeight(600).fontSize(this.font(this.narrow() ? 24 : 27)).lineHeight(this.font(30))
          .letterSpacing(usageTracking(this.font(this.narrow() ? 24 : 27)))
          .fontColor(item.read.kind === 'out' ? usageStyle(this.dark).danger : this.palette.ink);
        if (item.read.kind === 'out') {
          Text(this.t('Used up. Messages will fail.', '用完了，发消息会失败'))
            .fontSize(this.font(this.narrow() ? 12 : 12.5)).lineHeight(this.font(16)).fontColor(this.palette.ink3);
        } else if (item.toppedUp !== undefined || item.granted !== undefined) {
          if (item.toppedUp !== undefined) {
            this.Part(this.t('Top-up', '充值'), this.amount(item, item.toppedUp), false);
          }
          if (item.granted !== undefined) {
            this.Part(this.t('Gift', '赠送'), this.amount(item, item.granted), false);
          }
        } else if (item.read.kind !== 'failed') {
          Text(this.t('Left in account', '账户里还剩')).fontSize(this.font(12.5)).lineHeight(this.font(16)).fontColor(this.palette.ink3);
        }
      }.alignItems(HorizontalAlign.Start).width('100%').opacity(item.read.kind === 'failed' ? 0.42 : 1);
    }
  }

  @Builder
  private Action(item: ProviderRow) {
    if (item.read.kind === 'key' || item.read.kind === 'out' || item.read.kind === 'unread') {
      Text(item.read.kind === 'key' ? this.t('Replace key', '更换密钥') :
        item.read.kind === 'out' ? this.t('Top up', '去充值') : this.t('Read balance', '读取余额'))
        .fontColor(this.palette.ink).fontSize(this.font(13.5)).fontWeight(600).textAlign(TextAlign.Center)
        .padding(5).width('100%').constraintSize({ minHeight: 34 }).borderRadius(17)
        .backgroundColor(usageStyle(this.dark).rail).accessibilityRole(AccessibilityRoleType.BUTTON)
        .enabled(item.online && !(this.reading && item.read.kind === 'unread'))
        .opacity(item.online && !(this.reading && item.read.kind === 'unread') ? 1 : 0.45)
        .onClick((): void => {
          if (item.read.kind === 'key') this.onEdit(item);
          else if (item.read.kind === 'out') this.onWebsite(item);
          else this.onRead(item);
        });
    } else if (item.read.kind === 'failed') {
      Row({ space: 4 }) {
        Column() {
          Text(this.t('Could not read', '没读到')).fontColor(usageStyle(this.dark).danger)
            .fontSize(this.font(12.5)).lineHeight(this.font(17));
          if (item.read.at && item.read.old != null) {
            Text(this.age(item)).fontColor(this.palette.ink3).fontSize(this.font(12)).lineHeight(this.font(17));
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        Text(this.t('Retry', '重试')).fontColor(this.palette.ink).fontSize(this.font(13.5)).fontWeight(600)
          .padding({ left: this.narrow() ? 12 : 15, right: this.narrow() ? 12 : 15 }).constraintSize({ minHeight: 34 })
          .borderRadius(17).backgroundColor(usageStyle(this.dark).rail).accessibilityRole(AccessibilityRoleType.BUTTON)
          .enabled(!this.reading && item.online).opacity(!this.reading && item.online ? 1 : 0.45)
          .onClick((): void => this.onRead(item));
      }.width('100%');
    } else {
      Row({ space: 4 }) {
        if (item.read.kind === 'quota') {
          Text(this.quotaNote(item)).fontSize(this.font(12.5)).lineHeight(this.font(17)).layoutWeight(1)
            .fontColor(item.read.tone === 'bad' ? usageStyle(this.dark).danger :
              item.read.tone === 'warn' ? usageStyle(this.dark).warning : this.palette.ink2);
        } else if (item.agents.length) {
          Text(this.agentCount(item.agents.length)).fontSize(this.font(this.narrow() ? 12 : 12.5))
            .fontColor(this.palette.ink3).lineHeight(this.font(17)).layoutWeight(1);
        }
        this.Agents(item);
      }.width('100%').constraintSize({ minHeight: 17 });
    }
  }

  @Builder
  private Cards() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Stretch,
      space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(10) } }) {
      ForEach(this.board.cards, (item: ProviderRow) => {
        Column({ space: 12 }) {
          Column({ space: 12 }) {
            Row({ space: 7 }) { this.Mark(item, false); }.width('100%').constraintSize({ minHeight: 20 });
            Column() {
              this.Value(item);
            }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({ minHeight: 62 });
          }.width('100%').accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
            if (item.read.tone === 'bad') this.onWebsite(item);
            else this.onEdit(item);
          }).enabled(item.online);
          this.Action(item);
        }.justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
          .padding({ left: this.narrow() ? 12 : 14, right: this.narrow() ? 12 : 14, top: 13, bottom: 13 })
          .width(this.cardWidth()).backgroundColor(usageStyle(this.dark).card).borderRadius(18)
          .border({ width: 0.5, color: usageStyle(this.dark).border })
          .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 });
      }, (item: ProviderRow): string => this.language + JSON.stringify(item));
    }.width('100%');
  }

  @Builder
  private Header() {
    Column({ space: 2 }) {
      if (this.board.amounts.length) {
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.End, space: { main: LengthMetrics.vp(7) } }) {
          ForEach(this.board.amounts, (value: string, index: number) => {
            Text(index ? '+ ' + value : value).fontFamily(usageNumberFont()).fontWeight(600)
              .fontSize(this.font(index ? 19 : 27)).letterSpacing(usageTracking(this.font(index ? 19 : 27)))
              .fontColor(index ? this.palette.ink2 : this.palette.ink).lineHeight(this.font(index ? 27 : 34))
              .margin({ bottom: index ? 2 : 0 });
          }, (value: string, index: number): string => index + '/' + value);
        }.width('100%');
      } else {
        Text(this.board.heading).fontSize(this.font(28)).fontWeight(600).letterSpacing(-0.9)
          .lineHeight(this.font(34)).fontColor(this.palette.ink);
      }
      if (this.board.note) {
        Text(this.board.note).fontColor(this.palette.ink3).fontSize(this.font(14)).lineHeight(this.font(19));
      }
    }.alignItems(HorizontalAlign.Start).padding({ left: 4, right: 4, top: 10, bottom: 16 }).width('100%');
  }

  @Builder
  private Spend() {
    Column() {
      if (this.board.month) {
        Row({ space: 14 }) {
          Column() {
            Text(this.t('Estimated spend in 30 days', '最近 30 天约花了'))
              .fontSize(this.font(14)).lineHeight(this.font(19)).fontColor(this.palette.ink3);
            Text(this.board.month).fontFamily(usageNumberFont()).fontWeight(600).fontSize(this.font(30))
              .letterSpacing(usageTracking(this.font(30))).lineHeight(this.font(34)).fontColor(this.palette.ink);
          }.alignItems(HorizontalAlign.Start).flexShrink(1);
          if (this.board.monthCosts.length) {
            Row({ space: this.narrow() ? 1.5 : 2.5 }) {
              ForEach(this.board.monthCosts, (cost: number, index: number) => {
                Row().layoutWeight(1).height(this.barHeight(cost)).borderRadius({ topLeft: 1.5, topRight: 1.5 })
                  .backgroundColor(index === this.board.monthCosts.length - 1 ? usageStyle(this.dark).blue : usageStyle(this.dark).gray);
              }, (cost: number, index: number): string => index + '/' + cost);
            }.height(44).alignItems(VerticalAlign.Bottom).layoutWeight(1).constraintSize({ maxWidth: 240 });
          }
        }.alignItems(VerticalAlign.Bottom).width('100%').justifyContent(FlexAlign.SpaceBetween)
          .padding({ left: 18, right: 18, top: 16, bottom: 14 });
        Divider().strokeWidth(0.5).color(usageStyle(this.dark).line);
      }
      Row() {
        Text(this.t('View usage', '看用量统计')).fontColor(usageStyle(this.dark).blue).fontSize(this.font(15)).layoutWeight(1);
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: usageStyle(this.dark).blue });
      }.width('100%').padding({ left: 18, right: 18 }).constraintSize({ minHeight: 46 });
    }.width('100%').borderRadius(20).backgroundColor(usageStyle(this.dark).card)
      .border({ width: 0.5, color: usageStyle(this.dark).border })
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onStats);
  }

  @Builder
  private Unavailable() {
    Row({ space: 8 }) {
      Text(this.board.page.title.kind === 'metered' ? this.t('Check on the website', '余额到官网看') :
        this.t('Balance unavailable', '查不到余额')).fontSize(this.font(16)).fontWeight(600).fontColor(this.palette.ink)
        .lineHeight(this.font(21)).layoutWeight(1);
      Text(this.t('No balance API', '这几家没有查询接口')).fontSize(this.font(13)).fontColor(this.palette.ink3).flexShrink(1);
    }.width('100%').padding({ top: 30, bottom: 9, left: 4, right: 4 });
    Column() {
      ForEach(this.board.none, (item: ProviderRow, index: number) => {
        if (index) {
          Divider().strokeWidth(0.5).color(usageStyle(this.dark).line);
        }
        Row({ space: 10 }) {
          this.Mark(item, true);
          this.Agents(item);
          Row({ space: 3 }) {
            Text(item.preset ? this.t('Website', '去官网看') : this.t('Provider settings', '服务商设置'))
              .fontSize(this.font(14)).fontColor(usageStyle(this.dark).blue).flexShrink(1);
            if (item.preset) {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: usageStyle(this.dark).blue });
            }
          }.constraintSize({ minHeight: 34, maxWidth: '45%' }).enabled(item.online).opacity(item.online ? 1 : 0.45)
            .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => { if (item.preset) this.onWebsite(item); else this.onEdit(item); });
        }.width('100%').padding({ top: 6, bottom: 6 }).constraintSize({ minHeight: 52 });
      }, (item: ProviderRow, index: number): string => index + '/' + JSON.stringify(item));
    }.padding({ left: 16, right: 16 }).width('100%').backgroundColor(usageStyle(this.dark).card).borderRadius(20)
      .border({ width: 0.5, color: usageStyle(this.dark).border })
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 });
  }

  build() {
    Column() {
      if (!this.mixed && this.board.heading) {
        this.Header();
        if (this.board.page.title.kind === 'metered') {
          this.Spend();
        }
      }
      if (this.board.cards.length) {
        this.Cards();
      }
      if (this.board.none.length) {
        this.Unavailable();
      }
      if (!this.mixed) {
        Text(this.board.page.title.kind === 'metered' ?
          this.t('No plan or reset time. Balances appear here for providers with a balance API.',
            '按用量付费，没有套餐，也没有重置时间。接了能查余额的服务商，这里会直接写还剩多少。') :
          this.t('No plan or reset time. Tap refresh to read balances from your providers.',
            '按用量付费，没有套餐，也没有重置时间。余额由服务商给出，点右上角重新读。'))
          .fontSize(this.font(12.5)).lineHeight(this.font(18)).fontColor(this.palette.ink3)
          .padding({ left: 4, right: 4, top: 18, bottom: 20 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
