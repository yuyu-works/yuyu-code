// LimitReachedNotice ported 1:1 from Kettu for iOS LimitReachedNotice.swift.
// Displayed at the end of a session thread when the plan window holding back the active model is used up.

import type { SessionConfig, SessionSummary, SessionThread } from '@yuyu/kit';
import { isBooleanOption } from '@yuyu/kit';
import type {
  UsageLimitsAgent,
  UsageLimitsHost,
  UsageLimitsModelOption,
  UsageLimitsModelOptionChoice,
  UsageLimitsWindow,
} from '../state/UsageLimitsModel';
import { usageLimitsForAgent, usageLimitsHolding } from '../state/UsageLimitsModel';
import { usageLimitsResetTime, usageLimitsText } from '../state/UsageLimitsFormat';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

/** Returns the reached plan window holding back the active session's model, if any. */
export function reachedPlanLimitForSession(
  hosts: UsageLimitsHost[],
  summary: SessionSummary | undefined,
  thread: SessionThread | undefined,
  now: number = Date.now(),
): UsageLimitsWindow | null {
  if (summary === undefined) return null;
  const reading = usageLimitsForAgent(hosts, summary.hostId, summary.agentId);
  if (reading.limits.length === 0) return null;
  const config = thread?.config ?? [];
  const modelOpt = config.find((o: SessionConfig): boolean => o.category === 'model' && !isBooleanOption(o));
  let fallbackOpt: UsageLimitsModelOption | undefined = modelOpt;
  if (fallbackOpt === undefined && summary.model.length > 0) {
    const choice: UsageLimitsModelOptionChoice = { value: summary.model, name: summary.model };
    fallbackOpt = { value: summary.model, choices: [choice] };
  }
  const holding = usageLimitsHolding(reading.limits, fallbackOpt);
  let best: UsageLimitsWindow | null = null;
  for (const limit of holding) {
    const stale = limit.resetsAt !== undefined && limit.resetsAt !== null && limit.resetsAt <= now;
    const pct = limit.usedPercent !== undefined && limit.usedPercent !== null ? Math.round(limit.usedPercent) : 0;
    const isReached = !stale && (limit.state === 'reached' || pct >= 100);
    if (!isReached) continue;
    if (best === null || (limit.resetsAt ?? Number.POSITIVE_INFINITY) > (best.resetsAt ?? Number.POSITIVE_INFINITY)) {
      best = limit;
    }
  }
  return best;
}

@Component
export struct LimitReachedNotice {
  @Prop limit: UsageLimitsWindow;
  @Prop agentName: string = '';
  @Prop accountLabel: string = '';
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  onSwitchAgent: () => void = () => {};
  onViewUsage: () => void = () => {};

  private windowName(): string {
    switch (this.limit.window) {
      case 'five_hour': return usageLimitsText(this.language, '5-hour', '5 小时');
      case 'seven_day':
      case 'weekly': return usageLimitsText(this.language, 'weekly', '每周');
      case 'monthly': return usageLimitsText(this.language, 'monthly', '每月');
      default: return this.limit.label;
    }
  }

  private detailText(): string {
    const now = Date.now();
    const parts: string[] = [this.accountLabel.length > 0 ? this.accountLabel : this.agentName];
    if (this.limit.resetsAt !== undefined && this.limit.resetsAt !== null && this.limit.resetsAt > now) {
      const reset = usageLimitsResetTime(this.limit.resetsAt, now, this.language);
      parts.push(usageLimitsText(this.language, `resets ${reset}`, `${reset} 重置`));
    }
    return parts.filter((part: string): boolean => part.length > 0).join(' · ');
  }

  build() {
    Row({ space: 12 }) {
      Column()
        .width(30)
        .height(30)
        .borderRadius(15)
        .border({ width: 4, color: this.palette.limitBad });

      Column({ space: 0 }) {
        Text(usageLimitsText(
          this.language,
          `${this.windowName()} limit reached`,
          `${this.windowName()} 额度已用完`,
        ))
          .fontSize(scaledFont(15.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.threadInk);

        if (this.detailText().length > 0) {
          Text(this.detailText())
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .margin({ top: 2 });
        }

        Text(usageLimitsText(
          this.language,
          'Another agent can carry on in this session.',
          '可以切换其他智能体继续此会话。',
        ))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.threadText)
          .margin({ top: 7 });

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.ink });
              Text(usageLimitsText(this.language, 'Switch agent', '切换智能体'))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .height(34)
          .padding({ left: 11, right: 11 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onSwitchAgent());

          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'usage', iconSize: 14, tint: this.palette.ink });
              Text(usageLimitsText(this.language, 'View usage', '查看用量'))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .height(34)
          .padding({ left: 11, right: 11 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onViewUsage());
        }
        .margin({ top: 11 });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding(14)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });
  }
}

export function agentAccountLabel(hosts: UsageLimitsHost[], hostId: string, agentId: string): string {
  const reading = usageLimitsForAgent(hosts, hostId, agentId);
  const agent: UsageLimitsAgent | null = reading.agent;
  return agent?.account?.label ?? '';
}
