// Confirmation sheet before rewinding a session to an earlier user prompt,
// ported 1:1 from Kettu for iOS EditFromHereSheet.swift.

import type { EditFromFacts, SessionPromptCache } from '@yuyu/kit';
import { cachePhase, resolveCacheExpiry } from '../state/PromptCacheModel';
import { UsageFormat } from './UsageFormat';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuButton } from './YuyuControls';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct EditFromHereSheet {
  @Prop facts: EditFromFacts;
  @Prop agentId: string = '';
  @Prop modelName: string = '';
  @Prop cache: SessionPromptCache | undefined = undefined;
  @Prop busy: boolean = false;
  @Prop errorText: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop clockOffset: number = 0;
  onConfirm: () => void = () => {};
  onCancel: () => void = () => {};

  private turnsText(): string {
    const copy = sessionStrings(this.language);
    return this.facts.turns === 1
      ? copy.editFromHereTurnsOne
      : copy.editFromHereTurnsMany.replace('{count}', String(this.facts.turns));
  }

  private filesText(): string {
    const copy = sessionStrings(this.language);
    const n: number = this.facts.files;
    if (this.facts.filesBack) {
      return n === 1
        ? copy.editFromHereFilesRevertOne
        : copy.editFromHereFilesRevertMany.replace('{count}', String(n));
    }
    return n === 1
      ? copy.editFromHereFilesStayOne
      : copy.editFromHereFilesStayMany.replace('{count}', String(n));
  }

  private tasksText(): string {
    const copy = sessionStrings(this.language);
    const n: number = this.facts.tasks;
    return n === 1
      ? copy.editFromHereStopsTasksOne
      : copy.editFromHereStopsTasksMany.replace('{count}', String(n));
  }

  private cacheImpactLine(): string {
    const copy = sessionStrings(this.language);
    const kept = this.facts.keptTokens;
    if (this.cache === undefined || kept === null || kept <= 0) return '';
    const expiry = resolveCacheExpiry(this.agentId, this.cache, this.modelName.length > 0 ? this.modelName : null, null);
    if (expiry === null) return '';
    const phase = cachePhase(expiry, Date.now() - this.clockOffset);
    if (phase === null) return '';
    if (phase === 'warm' || phase === 'ending') return copy.editFromHereCacheWarm;
    return copy.editFromHereCacheExpired.replace('{tokens}', UsageFormat.count(kept, this.language));
  }

  @Builder
  private FactRow(icon: string, text: string, tint: string) {
    Row({ space: 10 }) {
      YuyuIcon({ icon: icon, iconSize: 16, tint: tint });
      Text(text)
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .lineHeight(scaledFont(19, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Column({ space: 14 }) {
      Text(sessionStrings(this.language).editFromHereTitle)
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .width('100%');

      Text(this.turnsText())
        .fontSize(scaledFont(14, this.textSizeIndex))
        .lineHeight(scaledFont(20, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .width('100%');

      Column({ space: 9 }) {
        if (this.facts.running) {
          this.FactRow('stop', sessionStrings(this.language).editFromHereStopsTurn, this.palette.att);
        }
        if (this.facts.tasks > 0) {
          this.FactRow('activity', this.tasksText(), this.palette.att);
        }
        if (this.facts.files > 0) {
          this.FactRow(
            'file-edit',
            this.filesText(),
            this.facts.filesBack ? this.palette.att : this.palette.ink3,
          );
        }
        if (this.facts.commands) {
          this.FactRow('terminal', sessionStrings(this.language).editFromHereCommandsStay, this.palette.ink3);
        }
        if (this.cacheImpactLine().length > 0) {
          this.FactRow('timer', this.cacheImpactLine(), this.palette.ink3);
        }
      }
      .width('100%')
      .padding(12)
      .borderRadius(12)
      .backgroundColor(this.palette.subtle);

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      if (this.busy) {
        Row({ space: 10 }) {
          TurnDots({ color: this.palette.control, dotGridSize: 16, phase: 'edit' });
          Text(sessionStrings(this.language).editFromHereConfirm)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .height(42);
      } else {
        Column({ space: 8 }) {
          YuyuButton({
            text: sessionStrings(this.language).editFromHereConfirm,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onTap: (): void => this.onConfirm(),
          });
          YuyuButton({
            text: sessionStrings(this.language).cancelButton,
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onTap: (): void => this.onCancel(),
          });
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 14, bottom: 26 })
    .backgroundColor(this.palette.card);
  }
}
