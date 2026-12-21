import { elapsed, workKind } from '@yuyu/kit';
import type { SessionStatus, ThreadEntry } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings, workVerb } from '../theme/SessionStrings';
import { requestStrings } from '../theme/RequestStrings';
import { scaledFont } from '../theme/Typography';
import { dotMatrixPhaseForTool, TurnDots } from './TurnDots';
import type { DotMatrixPhase } from './TurnDots';

@Component
export struct RunStatusLine {
  @Prop status: SessionStatus = 'ready';
  @Prop entries: ThreadEntry[] = [];
  @Prop startedAt: number = 0;
  @Prop tokens: number = 0;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @State now: number = Date.now();
  private clock: number = -1;

  aboutToAppear(): void { this.clock = setInterval((): void => { this.now = Date.now(); }, 1000); }
  aboutToDisappear(): void { clearInterval(this.clock); }

  private phase(): DotMatrixPhase {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.kind === 'plan') continue;
      if (entry.kind === 'thought') return 'think';
      if (entry.kind === 'assistant' && entry.streaming === true) return 'write';
      if (entry.kind === 'compaction' && entry.streaming === true) return 'compact';
      if (entry.tool?.status === 'running') return dotMatrixPhaseForTool(workKind(entry));
      break;
    }
    return 'think';
  }

  private label(): string {
    const copy = sessionStrings(this.language);
    const reqCopy = requestStrings(this.language);
    if (this.status === 'awaiting_permission') {
      for (let index = this.entries.length - 1; index >= 0; index--) {
        const entry = this.entries[index];
        if (entry.kind === 'control_ask' && entry.controlAsk !== undefined && entry.controlAsk.outcome === undefined) {
          if (entry.controlAsk.step === 'sign_in') return reqCopy.waitingSignIn;
          if (entry.controlAsk.step === 'code') return reqCopy.waitingCode;
          if (entry.controlAsk.step === 'check') return reqCopy.waitingCheck;
          return reqCopy.waitingStep;
        }
        if (entry.kind === 'question' && entry.question !== undefined && !entry.question.submitted) {
          return copy.ask;
        }
        if (entry.kind === 'permission' && entry.permission?.plan !== undefined && entry.permission.resolvedOptionId === undefined) {
          return reqCopy.planReady;
        }
      }
      return copy.approve;
    }
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.kind === 'plan') continue;
      if (entry.kind === 'thought') return copy.thinking;
      if (entry.kind === 'assistant' && entry.streaming === true) return copy.writing;
      if (entry.kind === 'compaction' && entry.streaming === true) return copy.compacting;
      if (entry.tool?.status === 'running') return workVerb(workKind(entry), true, this.language);
      break;
    }
    return copy.thinking;
  }

  build() {
    Row({ space: 8 }) {
      if (this.status === 'awaiting_permission') {
        Column().width(7).height(7).borderRadius(4).backgroundColor(this.palette.attDot).margin({ left: 3, right: 4 });
      } else {
        TurnDots({
          phase: this.phase(),
          color: this.palette.fox,
          dotGridSize: 15,
          reduceMotion: this.reduceMotion,
        });
      }
      Text(this.label()).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.threadMuted);
      if (this.startedAt > 0 && this.status === 'running') {
        Text(`· ${elapsed(this.now - this.startedAt, this.language === 'zh-CN')}`)
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.threadMuted).maxLines(1);
      }
      if (this.tokens > 0) {
        Text(`· ${sessionStrings(this.language).tokensSuffix.replace('{count}', this.tokens >= 1000 ? `${(this.tokens / 1000).toFixed(1)}k` : String(this.tokens))}`)
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.threadMuted).maxLines(1);
      }
    }.width('100%').constraintSize({ minHeight: 24 }).padding({ top: 3, bottom: 3 });
  }
}
