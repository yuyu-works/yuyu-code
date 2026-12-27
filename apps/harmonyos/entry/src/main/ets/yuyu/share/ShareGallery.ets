import BuildProfile from 'BuildProfile';
import type { ShareAccess } from '@yuyu/kit';
import { DEMO_LAUNCH_KEY, DemoLaunchConfig } from '../../entryability/EntryAbility';
import type { ThemePalette } from '../../theme/Palette';
import type { Destination, ShareAction } from './SharePage';
import { preview, previewResult, shareExample } from './ShareExamples';
import { SharePageView } from './SharePageView';
import type { ShareSnapshot } from './ShareSession';

@Component
export struct ShareGallery {
  @StorageProp(DEMO_LAUNCH_KEY) @Watch('launch') demo: string = '';
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop zh: boolean = false;
  @Prop step: number = 2;
  @Prop still: boolean = false;
  @State private visible: boolean = false;
  @State private snapshot: ShareSnapshot = preview(shareExample('loading', 0), 0);
  private timer: number = -1;

  aboutToAppear(): void { this.launch(); }

  aboutToDisappear(): void {
    if (this.timer >= 0) clearTimeout(this.timer);
  }

  private launch(): void {
    if (!BuildProfile.DEBUG || !this.demo) return;
    const config = JSON.parse(this.demo) as DemoLaunchConfig;
    if (!config.enabled || !config.shareExample || config.route !== 'artifacts') return;
    if (this.timer >= 0) clearTimeout(this.timer);
    this.snapshot = preview(shareExample(config.shareExample, Date.now()), this.snapshot.serial + 1);
    this.timer = setTimeout((): void => { this.visible = true; }, 100);
  }

  private pick(serial: number, choice: ShareAccess | Destination): void {
    if (serial !== this.snapshot.serial) return;
    const data = this.snapshot.data;
    if (choice === 'cloudflare' || choice === 'kettu') data.target = choice;
    else data.choice = choice;
    data.failed = undefined;
    this.snapshot = preview(data, serial + 1);
  }

  private act(serial: number, action: ShareAction): void {
    if (serial !== this.snapshot.serial || this.snapshot.data.doing) return;
    const data = this.snapshot.data;
    data.doing = action;
    this.snapshot = preview(data, serial + 1);
    this.timer = setTimeout((): void => {
      this.snapshot = preview(previewResult(data, action, Date.now()), serial + 2);
    }, 600);
  }

  @Builder
  private Example() {
    SharePageView({
      snapshot: this.snapshot, palette: this.palette, dark: this.dark, zh: this.zh, step: this.step, still: this.still,
      computer: 'MacBook Pro', now: Date.now(), title: this.zh ? 'iPhone 首页会话列表 新稿' : 'iPhone Home session list',
      onClose: (): void => { this.visible = false; }, onSettings: (): void => { this.visible = false; },
      onChoose: (serial: number, choice: ShareAccess | Destination): void => this.pick(serial, choice),
      onAct: (serial: number, action: ShareAction): void => this.act(serial, action),
      onItem: async (): Promise<boolean> => true
    });
  }

  build() {
    Column().width(0).height(0).bindSheet($$this.visible, this.Example,
      { height: SheetSize.FIT_CONTENT, showClose: false, dragBar: false, backgroundColor: this.palette.card });
  }
}
