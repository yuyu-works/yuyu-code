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
  private out(item: ProviderRow): boolean {
    return item.read.kind === 'out' || item.read.tone === 'bad';
  }
  private arcs(item: ProviderRow): RingArc[] {
    return [{ name: '', elapsed: 0, reset: '', percent: item.read.percent ?? 0,
      level: item.read.tone === 'bad' ? 2 : item.read.tone === 'warn' ? 1 : 0 }];
  }

  @Builder
  private Label(value: string, big: number, alert: boolean) {
    Text(value).fontFamily(usageNumberFont()).fontWeight(FontWeight.Medium).fontSize(this.font(big))
      .letterSpacing(usageTracking(this.font(big))).maxLines(1).minFontSize(10).maxFontSize(this.font(big))
      .fontColor(alert ? this.palette.dangerStrong : this.palette.ink).flexShrink(1);
  }

  @Builder
  private Mark(item: ProviderRow) {
    if (providerMark(item, this.dark)) {
      Image(providerMark(item, this.dark)!).width(18).height(18).objectFit(ImageFit.Contain);
    } else {
      YuyuIcon({ icon: 'plug', iconSize: 18, tint: this.palette.ink2 });
    }
    Column({ space: 2 }) {
      Text(item.name).fontSize(this.font(14)).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (item.hostName) {
        Text(item.hostName).fontSize(this.font(12)).fontColor(this.palette.ink2)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
  }

  @Builder
  private Part(label: string, value: string) {
    Row({ space: 5 }) {
      Text(label).fontSize(this.font(12)).fontColor(this.palette.ink2).flexShrink(1);
      Blank();
      this.Label(value, 14, false);
    }.width('100%');
  }

  @Builder
  private Value(item: ProviderRow) {
    if (item.read.kind === 'quota') {
      Row({ space: 6 }) {
        Stack() {
          QuotaRings({ arcs: this.arcs(item), diameter: this.widthVp < 392 ? 54 : 62, dark: this.dark });
          this.Label(item.read.percent + '%', 15, this.out(item));
        }
        Column({ space: 3 }) {
          Text(this.t('Left', '还剩')).fontColor(this.palette.ink2).fontSize(this.font(12));
          this.Label(this.amount(item, item.read.left), 18, this.out(item));
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      }.width('100%');
      this.Part(this.t('Limit', '上限'), this.amount(item, item.read.limit));
    } else if (item.read.kind === 'unlimited') {
      Text(this.t('Unlimited', '不限额')).fontSize(this.font(23)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
    } else if (item.read.kind === 'key') {
      Text(this.t('Invalid API key', '密钥失效了')).fontSize(this.font(16)).fontColor(this.palette.dangerStrong);
    } else if (item.read.kind === 'failed' || item.read.kind === 'unread') {
      if (item.read.old != null) {
        Text(this.amount(item, item.read.old)).fontFamily(usageNumberFont()).fontSize(25).opacity(0.45)
          .minFontSize(12).maxFontSize(25).maxLines(1).fontColor(this.palette.ink);
      }
      Text(item.read.kind === 'failed' ? this.t('Could not read', '没读到') : this.t('Not read yet', '尚未读取'))
        .fontColor(item.read.kind === 'failed' ? this.palette.dangerStrong : this.palette.ink2).fontSize(this.font(14));
      if (item.read.at && item.read.old != null) {
        Text(usageLimitsDuration(this.now - item.read.at, this.language) + this.t(' ago', '前的数'))
          .fontColor(this.palette.ink2).fontSize(this.font(12));
      }
    } else {
      this.Label(this.amount(item, item.read.amount), 27, this.out(item));
      if (item.toppedUp !== undefined) {
        this.Part(this.t('Top-up', '充值'), this.amount(item, item.toppedUp));
      }
      if (item.granted !== undefined) {
        this.Part(this.t('Granted', '赠送'), this.amount(item, item.granted));
      }
      if (item.granted === undefined && item.toppedUp === undefined && !this.out(item)) {
        Text(this.t('Left in account', '账户里还剩')).fontSize(this.font(13)).fontColor(this.palette.ink2);
      }
    }
  }

  @Builder
  private Action(item: ProviderRow) {
    if (this.out(item)) {
      Text(this.t('Messages will fail', '发消息会失败')).fontSize(this.font(13)).fontColor(this.palette.dangerStrong);
      if (item.online) {
        Text(this.t('Top up', '去充值')).fontColor(usageStyle(this.dark).blue).padding(5)
          .onClick((): void => this.onWebsite(item));
      }
    } else if (item.online && item.read.kind === 'key') {
      Text(this.t('Replace key', '更换密钥')).fontColor(usageStyle(this.dark).blue).padding(6)
        .onClick((): void => this.onEdit(item));
    } else if (item.online && (item.read.kind === 'failed' || item.read.kind === 'unread')) {
      Text(item.read.kind === 'failed' ? this.t('Retry', '重试') : this.t('Read balance', '读取余额'))
        .fontColor(usageStyle(this.dark).blue).padding(6).enabled(!this.reading).onClick((): void => this.onRead(item));
    } else if (item.agents.length) {
      Row({ space: 3 }) {
        Text(this.t(item.agents.length === 1 ? '1 agent' : item.agents.length + ' agents', item.agents.length + ' 个智能体在用'))
          .fontSize(this.font(12)).fontColor(this.palette.ink2).flexShrink(1);
        ForEach(item.agents.slice(0, 3), (id: string) => {
          AgentMark({ agentId: id, agentName: '', markSize: 14, ink: this.palette.ink, isDark: this.dark });
        });
      }.width('100%');
    }
  }

  build() {
    Column({ space: 10 }) {
      if (!this.mixed && this.board.heading) {
        Text(this.board.heading).fontFamily(usageNumberFont()).letterSpacing(usageTracking(26))
          .fontWeight(FontWeight.Medium).fontSize(this.font(26)).maxFontSize(this.font(26)).minFontSize(13)
          .maxLines(1).fontColor(this.palette.ink);
        if (this.board.note) {
          Text(this.board.note).fontColor(this.palette.ink2).fontSize(this.font(13));
        }
        if (this.board.page.title.kind === 'metered') {
          Row({ space: 8 }) {
            Column({ space: 5 }) {
              Text(this.board.month ? this.t('Estimated spend in 30 days', '最近 30 天约花了') :
                this.t('Usage statistics', '用量统计')).fontSize(this.font(14)).fontColor(this.palette.ink2);
              if (this.board.month) {
                this.Label(this.board.month, 27, false);
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            YuyuIcon({ icon: 'chevron-right', iconSize: 17, tint: this.palette.ink2 });
          }.padding(16).width('100%').borderRadius(18).backgroundColor(usageStyle(this.dark).card)
            .onClick(this.onStats);
        }
      }
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(10) } }) {
        ForEach(this.board.cards, (item: ProviderRow) => {
          Column({ space: 6 }) {
            Row({ space: 6 }) { this.Mark(item); }.width('100%');
            this.Value(item);
            this.Action(item);
          }.alignItems(HorizontalAlign.Start).padding(14).width(this.cardWidth()).constraintSize({ minHeight: 158 })
            .backgroundColor(usageStyle(this.dark).card).borderRadius(18)
            .border({ width: 0.5, color: usageStyle(this.dark).border })
            .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 });
        }, (item: ProviderRow): string => JSON.stringify(item));
      }.width('100%');
      if (this.board.none.length) {
        Text(this.t('Balance unavailable', '查不到余额')).fontSize(this.font(16)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Column() {
          ForEach(this.board.none, (item: ProviderRow) => {
            Row({ space: 6 }) {
              this.Mark(item);
              if (item.online && item.preset) {
                Text(this.t('Visit website', '去官网看')).fontSize(this.font(14)).fontColor(usageStyle(this.dark).blue)
                  .onClick((): void => this.onWebsite(item));
              }
            }.width('100%').padding(14);
          }, (item: ProviderRow): string => JSON.stringify(item));
        }.width('100%').backgroundColor(usageStyle(this.dark).card).borderRadius(18);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
