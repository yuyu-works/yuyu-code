import { AgentMark } from '../../components/AgentMark';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { usageWords } from './YuyuUsageText';
import { UsageRows } from './UsageRows';
import { usageStyle } from './UsageStyle';

export interface AccountOption {
  key: string;
  id: string;
  name: string;
  group: string;
  note: string;
}

@Component
export struct UsageAccountPicker {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop step: number = 2;
  @Prop dark: boolean = false;
  @Prop @Watch('update') revision: number = 0;
  @Prop @Watch('update') recent: string[] = [];
  @Prop selected: string = '';
  read: () => AccountOption[] = () => [];
  onPick: (key: string) => void = () => {};
  onClose: () => void = () => {};
  @State private query: string = '';
  @State private group: string = '';
  @State private count: number = 0;
  @State private viewed: AccountOption[] = [];
  private rows: UsageRows<AccountOption> = new UsageRows();
  private list: Scroller = new Scroller();

  aboutToAppear(): void { this.update(); }

  private update(): void {
    const options = this.read();
    const query = this.query.toLowerCase().trim();
    this.count = options.length;
    const rows: AccountOption[] = [];
    const viewed: AccountOption[] = [];
    if (this.group || query || options.length < 17) {
      for (const option of options) {
        if (this.group && option.group !== this.group) continue;
        if ((option.name + ' ' + option.group + ' ' + option.note).toLowerCase().includes(query)) rows.push(option);
      }
    } else {
      const counts = new Map<string, number>();
      const first = new Map<string, string>();
      for (const option of options) {
        if (!counts.has(option.group)) first.set(option.group, option.id);
        counts.set(option.group, (counts.get(option.group) ?? 0) + 1);
      }
      counts.forEach((n, group) => {
        rows.push({ key: '', group, name: group, id: first.get(group)!, note: String(n) });
      });
      rows.sort((a, b) => counts.get(b.group)! - counts.get(a.group)!);
      for (const key of this.recent) {
        const option = options.find(item => item.key === key);
        if (option) viewed.push(option);
      }
    }
    this.viewed = viewed;
    this.rows.set(rows, rows.map(row => JSON.stringify(row)));
  }

  private filter(query: string, group: string): void {
    this.query = query;
    this.group = group;
    this.update();
    this.list.scrollEdge(Edge.Top);
  }

  @Builder
  private Entry(row: AccountOption) {
    Row({ space: 11 }) {
      AgentMark({ agentId: row.id.split('~')[0] === 'gemini-cli' ? 'gemini' : row.id,
        agentName: row.group, markSize: 26, isDark: this.dark, ink: this.palette.ink });
      Column({ space: 2 }) {
        Text(row.name).fontColor(this.palette.ink).fontWeight(600).fontSize(scaledFont(15.5, this.step));
        if (row.key && row.note) {
          Text(row.note).fontColor(this.palette.ink3).fontSize(scaledFont(12.5, this.step));
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      if (!row.key) {
        Text(row.note).fontColor(this.palette.ink3).fontSize(scaledFont(14.5, this.step));
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
      } else if (row.key === this.selected) {
        YuyuIcon({ icon: 'check', iconSize: 16, tint: usageStyle(this.dark).blue });
      }
    }.width('100%').constraintSize({ minHeight: 54 }).padding({ top: 6, bottom: 6 })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilitySelected(!!row.key && row.key === this.selected)
      .onClick((): void => {
        if (row.key) this.onPick(row.key);
        else this.filter('', row.group);
      });
  }

  @Builder
  private Heading() {
    Row() {
      if (this.group) {
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'chevron-left', iconSize: 20, tint: this.palette.ink });
        }.width(40).height(40).backgroundColor(Color.Transparent)
          .accessibilityText(usageWords(this.language).allAccounts()).onClick((): void => this.filter('', ''));
      } else {
        Row().width(40).height(40);
      }
      Text(this.group || usageWords(this.language).account()).fontWeight(600).textAlign(TextAlign.Center)
        .fontColor(this.palette.ink).fontSize(scaledFont(17, this.step)).layoutWeight(1);
      Button({ type: ButtonType.Circle }) {
        YuyuIcon({ icon: 'close', iconSize: 18, tint: this.palette.ink2 });
      }.width(40).height(40).backgroundColor(usageStyle(this.dark).rail)
        .accessibilityText(usageWords(this.language).close).onClick(this.onClose);
    }.width('100%').constraintSize({ minHeight: 52 });
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'search', iconSize: 18, tint: this.palette.ink2 });
      TextInput({ text: this.query, placeholder: usageWords(this.language).search(this.count) })
        .layoutWeight(1).height(Math.max(38, scaledFont(28, this.step))).padding(0)
        .fontSize(scaledFont(15.5, this.step)).backgroundColor(Color.Transparent)
        .fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
        .cancelButton({ style: CancelButtonStyle.INPUT })
        .onChange((value: string): void => this.filter(value, this.group));
    }.width('100%').borderRadius(12).backgroundColor(usageStyle(this.dark).rail)
      .padding({ left: 12, right: 12 }).margin({ top: 10, bottom: 12 });
  }

  build() {
    Column() {
      this.Heading();
      List({ scroller: this.list }) {
        if (!this.group && !this.query.trim()) {
          ListItem() {
            Row({ space: 11 }) {
              YuyuIcon({ icon: 'user', iconSize: 16, tint: this.palette.ink2 }).margin({ left: 5, right: 5 });
              Text(usageWords(this.language).allAccounts()).layoutWeight(1).fontColor(this.palette.ink)
                .fontWeight(600).fontSize(scaledFont(15.5, this.step));
              Text(String(this.count)).fontColor(this.palette.ink3).fontSize(scaledFont(14.5, this.step));
              if (!this.selected) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: usageStyle(this.dark).blue });
              }
            }.width('100%').constraintSize({ minHeight: 54 }).accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilitySelected(!this.selected)
              .onClick((): void => this.onPick(''));
          }
        }
        LazyForEach(this.rows, (row: AccountOption) => {
          ListItem() { this.Entry(row); }
        }, (row: AccountOption): string => JSON.stringify(row));
        if (this.viewed.length) {
          ListItem() {
            Text(usageWords(this.language).recentlyViewed()).fontSize(scaledFont(13, this.step))
              .fontColor(this.palette.ink3).fontWeight(FontWeight.Medium).padding({ top: 14, bottom: 2 });
          }
          ForEach(this.viewed, (row: AccountOption) => {
            ListItem() { this.Entry(row); }
          }, (row: AccountOption): string => 'recent/' + JSON.stringify(row));
        }
      }.layoutWeight(1).width('100%').padding({ left: 4, right: 4 })
        .divider({ strokeWidth: 0.5, color: usageStyle(this.dark).line });
    }.width('100%').height('100%').padding({ left: 16, right: 16, bottom: 16 })
      .backgroundColor(usageStyle(this.dark).raised);
  }
}
