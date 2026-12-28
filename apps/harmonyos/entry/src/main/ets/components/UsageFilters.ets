import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { usageFilterStrings, usagePresetName } from '../theme/UsageFilterStrings';
import { UsageCalendar } from '../state/UsageCalendar';
import type { UsageRange, UsageScope, UsageMetric } from '../state/UsageTypes';
import {
  UsageFilterOption, UsageRangePreset, sameUsageRange, usageCalendarDays, usageDateBounds,
  usageFilterCount, usageRangePresets,
} from './UsageFilterState';
import { AgentBubble } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { UsageRangeBar, isUsageRangeBarPreset } from './UsageRangeBar';

@Component
export struct UsageFilters {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop range: UsageRange = { kind: 'days', days: 1 };
  @Prop scope: UsageScope = 'computer';
  @Prop metric: UsageMetric = 'tokens';
  @Prop agentId: string = '';
  @Prop hostId: string = '';
  @Prop hosts: UsageFilterOption[] = [];
  @Prop agents: UsageFilterOption[] = [];
  @Prop allHostsValue: string = '—';
  @Prop allAgentsValue: string = '—';
  @Prop fromComputer: boolean = false;
  @Prop firstUsage: number | null = null;
  @Prop usedDays: number[] = [];
  @Prop firstWeekday: number = 0;
  @Prop syncLabel: string = '';
  @Prop syncFailed: boolean = false;
  onRangeChange: (range: UsageRange) => void = () => {};
  onScopeChange: (scope: UsageScope) => void = () => {};
  onMetricChange: (metric: UsageMetric) => void = () => {};
  onAgentChange: (id: string) => void = () => {};
  onHostChange: (id: string) => void = () => {};
  onReset: () => void = () => {};
  onOpenFilters: () => void = () => {};
  @State private choosingRange: boolean = false;
  @State private filtering: boolean = false;

  private otherRange(): boolean {
    return !isUsageRangeBarPreset(this.range);
  }

  private count(): number {
    return usageFilterCount(this.scope, this.metric, this.agentId, this.fromComputer);
  }

  private summary(): string {
    const words = usageFilterStrings(this.language);
    const agent = this.agents.find((item: UsageFilterOption): boolean => item.id === this.agentId);
    const parts: string[] = [this.agentId.length > 0 ? agent?.name ?? this.agentId : words.allAgents];
    if (this.fromComputer) {
      parts.push(this.scope === 'computer' ? words.thisComputer : words.onlyKettu);
    }
    parts.push(this.metric === 'tokens' ? words.tokens : this.metric === 'cost' ? words.cost :
      this.scope === 'kettu' ? words.turns : words.requests);
    return parts.join(' · ');
  }

  @Builder
  private RangeSheet() {
    UsageRangeSheet({
      palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
      range: this.range, firstUsage: this.firstUsage, usedDays: this.usedDays, firstWeekday: this.firstWeekday,
      onChange: (range: UsageRange): void => { this.onRangeChange(range); this.choosingRange = false; },
      onClose: (): void => { this.choosingRange = false; },
    });
  }

  @Builder
  private FilterSheet() {
    UsageFilterSheet({
      palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex, isDark: this.isDark,
      scope: this.scope, metric: this.metric, agentId: this.agentId, hostId: this.hostId,
      hosts: this.hosts, agents: this.agents, allHostsValue: this.allHostsValue, allAgentsValue: this.allAgentsValue,
      fromComputer: this.fromComputer,
      onScopeChange: this.onScopeChange, onMetricChange: this.onMetricChange, onAgentChange: this.onAgentChange,
      onHostChange: this.onHostChange, onReset: this.onReset, onClose: (): void => { this.filtering = false; },
    });
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 6 }) {
        UsageRangeBar({
          palette: this.palette,
          language: this.language,
          textSizeIndex: this.textSizeIndex,
          range: this.range,
          onSelect: (next: UsageRange): void => this.onRangeChange(next),
        }).layoutWeight(1);

        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.calendar'))
            .fontSize(19).fontColor([this.otherRange() ? this.palette.primaryInk : this.palette.ink2]);
        }.width(40).height(40).borderRadius(12)
          .backgroundColor(this.otherRange() ? this.palette.primaryBg : this.palette.subtle)
          .accessibilityText(usageFilterStrings(this.language).timeRange)
          .accessibilitySelected(this.otherRange())
          .onClick((): void => { this.choosingRange = true; })
          .bindSheet($$this.choosingRange, this.RangeSheet, {
            height: SheetSize.LARGE, dragBar: false, showClose: false, backgroundColor: this.palette.desk,
          });

        Stack({ alignContent: Alignment.TopEnd }) {
          Button({ type: ButtonType.Normal }) {
            YuyuIcon({ icon: 'filter', iconSize: 18, tint: this.palette.ink2 });
          }.width(40).height(40).borderRadius(12).backgroundColor(this.palette.subtle)
            .accessibilityText(usageFilterStrings(this.language).filters + (this.count() > 0 ?
              ', ' + usageFilterStrings(this.language).filterCount.replace('{count}', String(this.count())) : ''))
            .onClick((): void => { this.onOpenFilters(); this.filtering = true; });
          if (this.count() > 0) {
            Text(String(this.count())).fontSize(scaledFont(11, this.textSizeIndex)).fontWeight(FontWeight.Bold)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
              .constraintSize({ minWidth: 18, minHeight: 18 }).padding({ left: 4, right: 4 })
              .textAlign(TextAlign.Center).translate({ x: 3, y: -3 }).hitTestBehavior(HitTestMode.None)
              .accessibilityLevel('no');
          }
        }.width(40).height(40)
          .bindSheet($$this.filtering, this.FilterSheet, {
            height: SheetSize.LARGE, dragBar: false, showClose: false, backgroundColor: this.palette.desk,
          });
      }.width('100%').alignItems(VerticalAlign.Center);
      Row({ space: 8 }) {
        Text(this.summary()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.fromComputer && this.scope === 'computer' && this.syncLabel.length > 0) {
          Text(this.syncLabel).fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.syncFailed ? this.palette.dangerStrong : this.palette.ink3)
            .constraintSize({ maxWidth: '45%' });
        }
      }.width('100%').padding({ left: 4, right: 4 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct UsageRangeSheet {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop range: UsageRange = { kind: 'days', days: 1 };
  @Prop firstUsage: number | null = null;
  @Prop usedDays: number[] = [];
  @Prop firstWeekday: number = 0;
  onChange: (range: UsageRange) => void = () => {};
  onClose: () => void = () => {};
  @State private today: number = 0;
  @State private month: number = 0;
  @State private start: number = -1;
  @State private end: number = -1;
  @State private pickingEnd: boolean = false;

  private calendar(): UsageCalendar { return new UsageCalendar(this.firstWeekday); }

  private firstMonth(): number {
    return this.calendar().monthStart(Math.min(this.firstUsage ?? this.today, this.today));
  }

  aboutToAppear(): void {
    const calendar = this.calendar();
    this.today = calendar.day(Date.now());
    const bounds = calendar.range(this.range, this.today, this.firstUsage);
    this.start = this.range.kind === 'custom' ? bounds.from : Math.max(bounds.from, this.firstMonth());
    this.end = calendar.add(-1, bounds.to);
    this.month = calendar.monthStart(this.end);
    this.pickingEnd = false;
  }

  private date(value: number): string {
    return new Date(value).toLocaleDateString(this.language, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  private monthTitle(): string {
    return new Date(this.month).toLocaleDateString(this.language, { year: 'numeric', month: 'long' });
  }

  private rangeLabel(): string {
    return this.start === this.end ? this.date(this.start) : this.date(this.start) + ' – ' + this.date(this.end);
  }

  private pick(day: number): void {
    if (this.pickingEnd && this.start >= 0) {
      const bounds = usageDateBounds(this.start, day);
      this.start = bounds.from;
      this.end = bounds.to;
    } else {
      this.start = day;
      this.end = day;
      this.pickingEnd = true;
    }
  }

  private dayLabel(day: number): string {
    const label = this.date(day);
    return this.usedDays.includes(day) ? label + ', ' + usageFilterStrings(this.language).hasUsage : label;
  }

  @Builder
  private DateField(end: boolean) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 3 }) {
        Text(end ? usageFilterStrings(this.language).end : usageFilterStrings(this.language).start)
          .fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3);
        Text((end ? this.end : this.start) < 0 ? '—' : this.date(end ? this.end : this.start))
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }.alignItems(HorizontalAlign.Start).width('100%').padding(12);
    }.layoutWeight(1).constraintSize({ minHeight: 56 }).backgroundColor(this.palette.card)
      .border({ width: this.pickingEnd === end ? 1.5 : 0.5,
        color: this.pickingEnd === end ? this.palette.control : this.palette.lineSubtle }).borderRadius(14)
      .accessibilitySelected(this.pickingEnd === end)
      .onClick((): void => {
        this.pickingEnd = end;
        const value = end ? this.end : this.start;
        if (value >= 0) { this.month = this.calendar().monthStart(value); }
      });
  }

  @Builder
  private MonthButton(next: boolean) {
    Button({ type: ButtonType.Normal }) {
      YuyuIcon({ icon: next ? 'chevron-right' : 'back', iconSize: 18, tint: this.palette.primaryInk });
    }.width(44).height(44).backgroundColor(Color.Transparent).borderRadius(10)
      .enabled(next ? this.month < this.calendar().monthStart(this.today) : this.month > this.firstMonth())
      .opacity((next ? this.month < this.calendar().monthStart(this.today) : this.month > this.firstMonth()) ? 1 : 0.35)
      .accessibilityText(next ? usageFilterStrings(this.language).nextMonth : usageFilterStrings(this.language).previousMonth)
      .onClick((): void => { this.month = this.calendar().monthStart(this.calendar().add(next ? 32 : -1, this.month)); });
  }

  @Builder
  private Day(day: number) {
    if (day < 0) {
      Blank().width('100%').height(44).accessibilityLevel('no');
    } else {
      Button({ type: ButtonType.Normal }) {
        Stack({ alignContent: Alignment.Center }) {
          if (this.start !== this.end && day >= this.start && day <= this.end) {
            Row() {
              Blank().layoutWeight(1).height(38)
                .backgroundColor(day === this.start ? Color.Transparent : this.palette.primaryBg);
              Blank().layoutWeight(1).height(38)
                .backgroundColor(day === this.end ? Color.Transparent : this.palette.primaryBg);
            }.width('100%');
          }
          Text(String(new Date(day).getDate()))
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(day === this.start || day === this.end || day === this.today ? 600 : FontWeight.Normal)
            .fontColor(day === this.start || day === this.end ? this.palette.onFill : day > this.today || day < this.firstMonth() ?
              this.palette.disabled : day === this.today ? this.palette.control : this.palette.ink)
            .width(38).height(38).textAlign(TextAlign.Center).borderRadius(19)
            .backgroundColor(day === this.start || day === this.end ? this.palette.control : Color.Transparent);
          if (this.usedDays.includes(day)) {
            Circle().width(4).height(4)
              .fill(day === this.start || day === this.end ? this.palette.onFill : this.palette.faint)
              .translate({ y: 16 });
          }
        }.width('100%').height(44);
      }.width('100%').height(44).padding(0).borderRadius(0).backgroundColor(Color.Transparent)
        .enabled(day <= this.today && day >= this.firstMonth())
        .accessibilityText(this.dayLabel(day)).accessibilitySelected(day === this.start || day === this.end)
        .onClick((): void => { this.pick(day); });
    }
  }

  @Builder
  private Calendar() {
    Column({ space: 0 }) {
      Row() {
        Text(this.monthTitle()).fontSize(scaledFont(16, this.textSizeIndex)).fontWeight(600)
          .fontColor(this.palette.ink).layoutWeight(1).padding({ left: 6 });
        this.MonthButton(false);
        this.MonthButton(true);
      }.width('100%');
      Row() {
        ForEach([0, 1, 2, 3, 4, 5, 6], (column: number) => {
          Text(new Date(this.calendar().add(column, this.calendar().weekStart(this.month)))
            .toLocaleDateString(this.language, { weekday: 'short' }))
            .fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3)
            .layoutWeight(1).height(24).textAlign(TextAlign.Center).accessibilityLevel('no');
        }, (column: number): string => String(column));
      }.width('100%');
      Grid() {
        ForEach(usageCalendarDays(this.calendar(), this.month), (day: number) => {
          GridItem() { this.Day(day); }
        }, (day: number, index: number): string => `${this.month}/${day}/${index}`);
      }.columnsTemplate('1fr 1fr 1fr 1fr 1fr 1fr 1fr').rowsGap(0).columnsGap(0)
        .height(usageCalendarDays(this.calendar(), this.month).length / 7 * 44).width('100%');
    }.padding({ left: 8, right: 8, top: 6, bottom: 10 }).width('100%')
      .backgroundColor(this.palette.card).borderRadius(16).border({ width: 0.5, color: this.palette.lineSubtle });
  }

  build() {
    Column({ space: 0 }) {
      Row() {
        Text(usageFilterStrings(this.language).timeRange).fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Button({ type: ButtonType.Normal }) {
          YuyuIcon({ icon: 'close', iconSize: 18, tint: this.palette.ink2 });
        }.width(44).height(44).borderRadius(12).backgroundColor(this.palette.subtle)
          .accessibilityText(usageFilterStrings(this.language).close).onClick(this.onClose);
      }.width('100%').padding({ left: 20, right: 12, top: 8, bottom: 10 });
      Scroll() {
        Column({ space: 12 }) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(usageRangePresets(this.calendar(), this.today), (preset: UsageRangePreset) => {
              Button(usagePresetName(preset.id, this.language), { type: ButtonType.Normal })
                .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(sameUsageRange(this.range, preset.range) ? this.palette.primaryInk : this.palette.ink2)
                .backgroundColor(sameUsageRange(this.range, preset.range) ? this.palette.primaryBg : this.palette.card)
                .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(12)
                .constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12 }).margin({ right: 8, bottom: 8 })
                .accessibilitySelected(sameUsageRange(this.range, preset.range))
                .onClick((): void => { this.onChange(preset.range); });
            }, (preset: UsageRangePreset): string => preset.id);
          }.width('100%');
          Row() {
            Text(usageFilterStrings(this.language).custom).fontWeight(FontWeight.Medium).layoutWeight(1)
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
            if (this.start >= 0) {
              Text(usageFilterStrings(this.language).dayCount.replace('{count}',
                String(this.calendar().days(this.start, this.end) + 1)))
                .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
            }
          }.width('100%').padding({ left: 6, right: 6 });
          Row({ space: 8 }) {
            this.DateField(false);
            this.DateField(true);
          }.width('100%');
          this.Calendar();
          Text(usageFilterStrings(this.language).calendarNote).fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3).width('100%').padding({ left: 6, right: 6 });
        }.width('100%').padding({ left: 16, right: 16, bottom: 16 });
      }.layoutWeight(1).width('100%').align(Alignment.Top);
      Row() {
        Button(this.start >= 0 ? usageFilterStrings(this.language).show.replace('{range}', this.rangeLabel()) :
          usageFilterStrings(this.language).pickStart, { type: ButtonType.Normal })
          .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control).borderRadius(14).constraintSize({ minHeight: 48 })
          .width('100%').enabled(this.start >= 0).onClick((): void => {
            this.onChange({ kind: 'custom', from: this.start, to: this.end });
          });
      }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 24 });
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}

@Component
export struct UsageFilterSheet {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop scope: UsageScope = 'computer';
  @Prop metric: UsageMetric = 'tokens';
  @Prop agentId: string = '';
  @Prop hostId: string = '';
  @Prop hosts: UsageFilterOption[] = [];
  @Prop agents: UsageFilterOption[] = [];
  @Prop allHostsValue: string = '—';
  @Prop allAgentsValue: string = '—';
  @Prop fromComputer: boolean = false;
  onScopeChange: (scope: UsageScope) => void = () => {};
  onMetricChange: (metric: UsageMetric) => void = () => {};
  onAgentChange: (id: string) => void = () => {};
  onHostChange: (id: string) => void = () => {};
  onReset: () => void = () => {};
  onClose: () => void = () => {};

  private option(id: string, agent: boolean): UsageFilterOption {
    if (id.length === 0) {
      return {
        id: '', name: agent ? usageFilterStrings(this.language).allAgents : usageFilterStrings(this.language).allComputers,
        value: agent ? this.allAgentsValue : this.allHostsValue,
      };
    }
    const options = agent ? this.agents : this.hosts;
    return options.find((item: UsageFilterOption): boolean => item.id === id) ?? { id: id, name: id, value: '—' };
  }

  private optionLabel(id: string, agent: boolean): string {
    const option = this.option(id, agent);
    return option.name + ', ' + option.value + (option.online === undefined ? '' :
      ', ' + (option.online ? usageFilterStrings(this.language).online : usageFilterStrings(this.language).offline));
  }

  private segmentTitle(value: UsageScope | UsageMetric): string {
    const words = usageFilterStrings(this.language);
    switch (value) {
      case 'computer': return words.thisComputer;
      case 'kettu': return words.onlyKettu;
      case 'tokens': return words.tokens;
      case 'requests': return this.scope === 'kettu' ? words.turns : words.requests;
      case 'cost': return words.cost;
    }
  }

  private sectionTitle(section: string): string {
    const words = usageFilterStrings(this.language);
    switch (section) {
      case 'computer': return words.computer;
      case 'agent': return words.agent;
      case 'source': return words.source;
      default: return words.metric;
    }
  }

  @Builder
  private Title(section: string, today: boolean = false) {
    Row() {
      Text(this.sectionTitle(section)).fontWeight(FontWeight.Medium).layoutWeight(1)
        .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
      if (today) {
        Text(usageFilterStrings(this.language).today).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
      }
    }.width('100%')
      .padding({ left: 6, right: 6, top: 14, bottom: 6 });
  }

  @Builder
  private Option(id: string, agent: boolean) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        if (agent && id.length > 0) {
          AgentBubble({ agentId: id, agentName: this.option(id, agent).name, bubbleSize: 24,
            isDark: this.isDark, bubbleColor: '#00000000', ink: this.palette.ink });
        } else {
          YuyuIcon({ icon: agent ? 'bot' : id.length > 0 ? 'computer' : 'layers',
            iconSize: 20, tint: this.palette.ink2 });
        }
        Text(this.option(id, agent).name).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.Start);
        if (!agent && this.option(id, agent).online === false) {
          Text(this.language === 'zh-CN' ? '离线' : 'Offline')
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(999)
            .maxLines(1);
        }
        Text(this.option(id, agent).value).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.primaryInk })
          .opacity((agent ? this.agentId : this.hostId) === id ? 1 : 0);
      }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .opacity(this.option(id, agent).online === false ? 0.55 : 1);
    }.width('100%').constraintSize({ minHeight: 48 }).borderRadius(0).backgroundColor(Color.Transparent)
      .accessibilitySelected((agent ? this.agentId : this.hostId) === id)
      .accessibilityText(this.optionLabel(id, agent))
      .onClick((): void => {
        if (agent) { this.onAgentChange(id); } else { this.onHostChange(id); }
      });
  }

  @Builder
  private Segment(value: UsageScope | UsageMetric) {
    Button(this.segmentTitle(value), { type: ButtonType.Normal }).layoutWeight(1)
      .constraintSize({ minHeight: 44 }).padding({ left: 6, right: 6 })
      .fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(FontWeight.Medium)
      .fontColor(this.scope === value || this.metric === value ? this.palette.primaryInk : this.palette.ink2)
      .backgroundColor(this.scope === value || this.metric === value ? this.palette.card : Color.Transparent).borderRadius(10)
      .accessibilitySelected(this.scope === value || this.metric === value).onClick((): void => {
        if (value === 'computer' || value === 'kettu') { this.onScopeChange(value); }
        else { this.onMetricChange(value); }
      });
  }

  @Builder
  private Note(source: boolean) {
    Text(source ? usageFilterStrings(this.language).sourceNote : usageFilterStrings(this.language).costNote)
      .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
      .width('100%').padding({ left: 6, right: 6, top: 8 });
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(usageFilterStrings(this.language).filters).fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Button(usageFilterStrings(this.language).reset, { type: ButtonType.Normal })
          .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.primaryInk)
          .backgroundColor(Color.Transparent).constraintSize({ minWidth: 44, minHeight: 44 })
          .enabled(usageFilterCount(this.scope, this.metric, this.agentId, this.fromComputer) > 0 || this.hostId.length > 0)
          .onClick(this.onReset);
        Button({ type: ButtonType.Normal }) {
          YuyuIcon({ icon: 'close', iconSize: 18, tint: this.palette.ink2 });
        }.width(44).height(44).borderRadius(12).backgroundColor(this.palette.subtle)
          .accessibilityText(usageFilterStrings(this.language).close).onClick(this.onClose);
      }.width('100%').padding({ left: 20, right: 12, top: 8, bottom: 6 });
      Scroll() {
        Column({ space: 0 }) {
          this.Title('computer', true);
          Column({ space: 0 }) {
            this.Option('', false);
            ForEach(this.hosts, (host: UsageFilterOption) => {
              Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 44 });
              this.Option(host.id, false);
            }, (host: UsageFilterOption): string => host.id);
          }.width('100%').backgroundColor(this.palette.card).borderRadius(16).clip(true)
            .border({ width: 0.5, color: this.palette.lineSubtle });
          if (this.agents.length > 1 || this.agentId.length > 0) {
            this.Title('agent');
            Column({ space: 0 }) {
              this.Option('', true);
              ForEach(this.agents, (agent: UsageFilterOption) => {
                Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 44 });
                this.Option(agent.id, true);
              }, (agent: UsageFilterOption): string => agent.id);
            }.width('100%').backgroundColor(this.palette.card).borderRadius(16).clip(true)
              .border({ width: 0.5, color: this.palette.lineSubtle });
          }
          if (this.fromComputer) {
            this.Title('source');
            Row({ space: 2 }) {
              this.Segment('computer');
              this.Segment('kettu');
            }.width('100%').padding(3).borderRadius(12).backgroundColor(this.palette.subtle);
            this.Note(true);
          }
          this.Title('metric');
          Row({ space: 2 }) {
            this.Segment('tokens');
            this.Segment('requests');
            this.Segment('cost');
          }.width('100%').padding(3).borderRadius(12).backgroundColor(this.palette.subtle);
          this.Note(false);
        }.width('100%').padding({ left: 16, right: 16, bottom: 28 });
      }.layoutWeight(1).width('100%').align(Alignment.Top);
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
