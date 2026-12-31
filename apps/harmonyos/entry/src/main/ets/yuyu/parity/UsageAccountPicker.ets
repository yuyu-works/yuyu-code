import { AgentMark } from '../../components/AgentMark';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { usageWords } from './YuyuUsageText';
import { UsageRows } from './UsageRows';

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
  read: () => AccountOption[] = () => [];
  onPick: (key: string) => void = () => {};
  onClose: () => void = () => {};
  @State private query: string = '';
  @State private group: string = '';
  @State private count: number = 0;
  private rows: UsageRows<AccountOption> = new UsageRows();

  aboutToAppear(): void { this.update(); }

  private update(): void {
    const options = this.read();
    const query = this.query.toLowerCase().trim();
    this.count = options.length;
    const rows: AccountOption[] = [];
    if (this.group || query || options.length < 17) {
      for (const option of options) {
        if (this.group && option.group !== this.group) continue;
        if ((option.name + ' ' + option.group + ' ' + option.note).toLowerCase().includes(query)) rows.push(option);
      }
    } else {
      const counts = new Map<string, number>();
      for (const option of options) counts.set(option.group, (counts.get(option.group) ?? 0) + 1);
      counts.forEach((n, group) => {
        rows.push({ key: '', group, name: group, id: options.find(o => o.group === group)!.id, note: String(n) + ' ›' });
      });
      rows.sort((a, b) => counts.get(b.group)! - counts.get(a.group)!);
    }
    this.rows.set(rows, rows.map(row => JSON.stringify(row)));
  }

  build() {
    Column({ space: 10 }) {
      Row() {
        Text(this.group || usageWords(this.language).account()).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).fontSize(scaledFont(17, this.step)).layoutWeight(1);
        Text(usageWords(this.language).close).fontColor(this.palette.control).padding(8).onClick((): void => {
          if (!this.group) this.onClose();
          else { this.group = ''; this.update(); }
        });
      }.width('100%');
      Search({ value: this.query, placeholder: usageWords(this.language).search(this.count) })
        .height(38).fontColor(this.palette.ink).placeholderColor(this.palette.ink3).onChange((value: string): void => { this.query = value; this.update(); });
      List() {
        ListItem() {
          Text(usageWords(this.language).allAccounts()).fontColor(this.palette.ink)
            .width('100%').padding(12).onClick((): void => this.onPick(''));
        }
        LazyForEach(this.rows, (row: AccountOption) => {
          ListItem() {
            Row({ space: 10 }) {
              AgentMark({ agentId: row.id, agentName: row.group, markSize: 24, isDark: this.dark });
              Text(row.name).fontColor(this.palette.ink).layoutWeight(1);
              Text(row.note).fontColor(this.palette.ink2).fontSize(scaledFont(13, this.step));
            }.width('100%').padding(12).onClick((): void => {
              if (row.key) this.onPick(row.key);
              else { this.group = row.group; this.update(); }
            });
          }
        }, (row: AccountOption): string => JSON.stringify(row));
      }.layoutWeight(1).width('100%');
    }.width('100%').height('100%').padding(16);
  }
}
