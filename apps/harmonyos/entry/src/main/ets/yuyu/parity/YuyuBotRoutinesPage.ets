import { i18n } from '@kit.LocalizationKit';
import { isRunActive, routineOwedWait } from '@yuyu/kit';
import type { Routine } from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { BarSize, HomeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import { routineCopy, routineRunStatusLabel } from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { performRoutineAction, routineAt, routineRevision } from './YuyuRoutineActions';
import { RoutineCardLine, RoutineCardSwitch, routineCadence, routineLargeText } from './YuyuRoutineCardParts';
import { RoutineCardSize, routineCardWords, routineFresh, routineWaitTitle } from './YuyuRoutineCards';
import { routineClock, routineUnread } from './YuyuRoutineCardsModel';
import { routinesWords } from './YuyuRoutinesText';

@Component
export struct YuyuBotRoutinesPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop previewOnly: boolean = false;
  @Prop botId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onAllRoutines: () => void = () => {};

  @State private busy: string[] = [];
  @State private retrying: boolean = false;
  private visit: number = 0;

  aboutToAppear(): void {
    if (!this.previewOnly && this.online() && !this.store.routinesLoadedByHost[this.hostId] &&
      !this.store.routinesUnsupportedByHost?.[this.hostId]) {
      void this.store.refreshRoutines(this.hostId);
    }
  }

  aboutToDisappear(): void {
    this.visit++;
    this.busy = [];
    this.retrying = false;
  }

  private name(): string {
    return this.store.botById(this.hostId, this.botId)?.name || this.botId;
  }

  private rows(): Routine[] {
    return this.store.routines.filter(r => !!this.botId && r.hostId === this.hostId && r.botId === this.botId);
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private stamp(): string {
    return JSON.stringify([this.visit, this.hostId, this.botId, accountScopeKey(), accountSession.sessionGeneration,
      this.store.workflowOwner(), this.store.hostConnectionGeneration(this.hostId)]);
  }

  private async toggle(row: Routine, value: boolean): Promise<void> {
    if (this.previewOnly) return;
    const current = routineAt(this.store, this.hostId, row.id);
    if (!current || current.hostId !== row.hostId || current.botId !== this.botId || current.state === 'done' ||
      routineRevision(current) !== routineRevision(row) || !this.online() || this.busy.includes(row.id)) return;
    const stamp = this.stamp();
    const active = (): boolean => stamp === this.stamp() && this.online() &&
      routineAt(this.store, row.hostId, row.id)?.botId === this.botId;
    const visit = this.visit;
    this.busy = this.busy.concat(row.id);
    try {
      await performRoutineAction(this.store, 'toggle', current, value, this.language, active, () => {});
    } catch (error) {
      if (active()) this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      if (visit === this.visit) this.busy = this.busy.filter(id => id !== row.id);
    }
  }

  private running(r: Routine): boolean {
    return !!r.activeRun && isRunActive(r.activeRun.status);
  }

  private subtitle(row: Routine): string {
    if (row.state === 'done') return routineCopy(this.language).done;
    const cadence = routineCadence(row, this.language);
    if (!row.enabled || row.state === 'off') return routineCardWords(this.language).off + ' · ' + cadence;
    const wait = routineOwedWait(row);
    if (wait !== undefined) return cadence + ' · ' + routineWaitTitle(wait, this.language);
    const at = row.state === 'paused' ? row.pause?.resetsAt : row.nextRunAt;
    const detail = row.state === 'paused' ? routineCardWords(this.language).resumes : cadence;
    if (at === undefined) return row.state === 'paused' ? routineCardWords(this.language).nearLimit : cadence;
    return routineClock(at, this.language, i18n.System.is24HourClock()) + ' · ' + detail;
  }

  private spoken(row: Routine): string {
    const state = row.activeRun ? routineRunStatusLabel(row.activeRun.status, this.language) : '';
    return [row.name, state, routineFresh(routineUnread(row), this.language), this.subtitle(row)]
      .filter(part => !!part).join(', ');
  }

  private note(): string {
    if (!this.online()) return projectStrings(this.language).computerOffline;
    if (this.store.routinesUnsupportedByHost?.[this.hostId]) return routinesWords(this.language).unsupported;
    if (this.retrying) return projectStrings(this.language).readingDots;
    if (this.store.routinesErrorByHost[this.hostId]) return routinesWords(this.language).failed;
    if (!this.store.routinesLoadedByHost[this.hostId] && !this.rows().length) return projectStrings(this.language).readingDots;
    return '';
  }

  private readFailed(): boolean {
    return this.online() && !this.retrying && !this.store.routinesUnsupportedByHost?.[this.hostId] &&
      !!this.store.routinesErrorByHost[this.hostId];
  }

  private async retry(): Promise<void> {
    if (this.previewOnly || this.retrying || !this.online() || this.store.routinesUnsupportedByHost?.[this.hostId]) return;
    const visit = this.visit;
    const stamp = this.stamp();
    const active = (): boolean => visit === this.visit && stamp === this.stamp() && this.online();
    this.retrying = true;
    try {
      await this.store.refreshRoutines(this.hostId, undefined, active);
    } finally {
      if (visit === this.visit) this.retrying = false;
    }
  }

  @Builder
  private Card(row: Routine) {
    Row({ space: 10 }) {
      Row({ space: 10 }) {
        Column({ space: 3 }) {
          Text(row.name || row.id).fontSize(scaledFont(RoutineCardSize.title, this.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.ink).maxLines(routineLargeText(this.textSizeIndex) ? 2 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          RoutineCardLine({ palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
            fresh: routineUnread(row), line: this.subtitle(row), warning: row.state === 'paused' || routineOwedWait(row) !== undefined });
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        if (this.running(row)) {
          TurnDots({ color: this.palette.fox, dotGridSize: 16, reduceMotion: this.reduceMotion });
        }
      }.layoutWeight(1).constraintSize({ minHeight: RoutineCardSize.row }).padding({ top: 10, bottom: 10 })
      .accessibilityGroup(true).accessibilityText(this.spoken(row)).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.onOpenRoutine(row.hostId, row.id));
      if (row.state !== 'done') {
        RoutineCardSwitch({ palette: this.palette, on: row.enabled, label: row.name,
          usable: this.online() && !this.busy.includes(row.id),
          onToggle: (value: boolean): void => { void this.toggle(row, value); } });
      }
    }.width('100%').padding({ left: 14, right: 16 }).borderRadius(RoutineCardSize.radius)
    .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
    .opacity(this.online() ? 1 : HomeSize.dimmed);
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.Start }) {
        GlassButton({ icon: 'back', buttonSize: 44, label: stringsFor(this.language).back, palette: this.palette,
          isDark: this.isDark, onTap: this.onLeave });
        Column() {
          Text(routineCopy(this.language).routinesTitle).fontWeight(600).fontSize(scaledFont(17, this.textSizeIndex))
            .fontColor(this.palette.ink);
          Text(this.name()).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }.width('100%').padding({ left: 50, right: 50 }).hitTestBehavior(HitTestMode.None);
      }.width('100%').constraintSize({ minHeight: BarSize.top, maxWidth: RoutineCardSize.width })
      .padding({ left: BarSize.edge, right: BarSize.edge });
      Scroll() {
        Column({ space: 8 }) {
          if (this.readFailed()) {
            Column({ space: 10 }) {
              Text(routinesWords(this.language).failed).fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink2);
              Button(stringsFor(this.language).retry).width('100%').constraintSize({ minHeight: 44 })
                .backgroundColor(this.palette.control).fontColor(this.palette.onFill)
                .onClick((): void => { void this.retry(); });
            }.width('100%').padding(14).borderRadius(RoutineCardSize.radius)
            .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
            .alignItems(HorizontalAlign.Start);
          } else if (this.note()) {
            Text(this.note()).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2).padding(8);
          }
          ForEach(this.rows(), (row: Routine) => {
            this.Card(row);
          }, (r: Routine): string => JSON.stringify([routineRevision(r), this.spoken(r), this.online(), this.busy.includes(r.id)]));
          Text(routineCardWords(this.language).botNote + routineCardWords(this.language).botScope.replace('{bot}', this.name()))
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
            .padding({ left: 8, right: 8, bottom: 12 });
          Row({ space: 12 }) {
            YuyuIcon({ icon: 'routines', iconSize: 20, tint: this.palette.ink2 });
            Text(routineCardWords(this.language).allRoutines).fontSize(scaledFont(16, this.textSizeIndex))
              .fontColor(this.palette.ink).layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 16, right: 16 })
          .borderRadius(RoutineCardSize.radius).backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line }).accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onAllRoutines);
        }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width }).alignItems(HorizontalAlign.Start)
        .padding({ top: 12, left: RoutineCardSize.edge, right: RoutineCardSize.edge, bottom: this.bottomInset + 24 });
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off);
    }.width('100%').height('100%').padding({ top: this.topInset }).backgroundColor(this.palette.desk);
  }
}
