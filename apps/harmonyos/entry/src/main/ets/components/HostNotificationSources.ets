import type { HostSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  emptyNotificationSnapshot, NOTIFICATION_STATE_KEY, notificationController, NotificationSnapshot,
} from '../state/NotificationController';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { tabComputers } from '../yuyu/parity/YuyuComputersModel';
import { classifyHostLoadFailure } from '../yuyu/YuyuServerCopy';
import { HostIcon } from './HostIcon';
import { HostSwitch } from './HostSwitch';
import { YuyuIcon } from './YuyuIcon';

type ReadState = 'loading' | 'ready' | 'unsupported' | 'failed';

@Component
struct NotificationSource {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  openDetails: (hostId: string) => void = () => {};
  @State reading: ReadState = 'loading';
  @State saving: boolean = false;
  private generation: number = 0;
  private stop: () => void = () => {};

  aboutToAppear(): void {
    this.stop = this.store.onHostConnectionChange((id: string): void => {
      if (id === '' || id === this.hostId) void this.load();
    });
    void this.load();
  }

  aboutToDisappear(): void {
    this.generation++;
    this.stop();
  }

  private visibleHost(): boolean {
    return tabComputers(this.store.hosts).some((host: HostSummary): boolean => host.id === this.hostId);
  }

  private async load(): Promise<void> {
    const seq = ++this.generation;
    this.reading = 'loading';
    if (!this.visibleHost() || !this.store.hostOnline(this.hostId)) return;
    try {
      await this.store.refreshHostNotificationState(this.hostId);
      if (seq === this.generation) {
        this.reading = this.store.hostNotificationsEnabled(this.hostId) === undefined ? 'unsupported' : 'ready';
      }
    } catch (err) {
      if (seq !== this.generation) return;
      const failure = classifyHostLoadFailure(err);
      this.reading = failure.kind === 'older' || failure.code === 'unavailable' ? 'unsupported' : 'failed';
    }
  }

  private status(): string {
    const checking = this.store.hostSwitchStatus(this.hostId, 'notifications');
    if (checking !== '') return checking;
    if (!this.store.hostOnline(this.hostId)) return this.strings.connectionOffline;
    const zh = this.strings.language === 'zh-CN';
    if (this.reading === 'loading') return zh ? '读取中' : 'Loading';
    if (this.reading === 'unsupported') return zh ? '不支持' : 'Unsupported';
    return zh ? '读取失败，点按重试' : 'Could not load. Retry';
  }

  private async change(on: boolean): Promise<void> {
    if (!this.visibleHost() || this.saving || this.reading !== 'ready' || this.store.hostSwitchStatus(this.hostId, 'notifications') !== '') return;
    this.saving = true;
    try {
      await this.store.setHostNotificationsEnabled(this.hostId, on);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Row({ space: 12 }) {
      Row({ space: 12 }) {
        if (this.store.hostById(this.hostId) !== undefined) {
          HostIcon({
            platform: this.store.hostById(this.hostId)!.platform,
            iconSize: 20,
            tint: this.store.hostOnline(this.hostId) ? this.palette.ink : this.palette.ink3,
          });
        }
        Text(this.store.hostById(this.hostId)?.name ?? '')
          .fontSize(scaledFont(16, this.store.textSizeIndex)).fontColor(this.palette.ink)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
      }.layoutWeight(1).constraintSize({ minHeight: 44 })
      .onClick((): void => { if (this.visibleHost()) this.openDetails(this.hostId); });

      if (this.store.hostSwitchStatus(this.hostId, 'notifications') === '' &&
        this.reading === 'ready' && this.store.hostOnline(this.hostId) &&
        this.store.hostNotificationsEnabled(this.hostId) !== undefined) {
        HostSwitch({
          label: this.store.hostById(this.hostId)?.name ?? '',
          on: this.store.hostNotificationsEnabled(this.hostId) === true,
          usable: !this.saving,
          palette: this.palette, language: this.strings.language,
          current: (): boolean => this.store.hostNotificationsEnabled(this.hostId) === true,
          change: (on: boolean): Promise<void> => this.change(on),
        });
      } else {
        Text(this.status()).fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3).constraintSize({ maxWidth: '45%' })
          .onClick((): void => {
            if (this.reading !== 'loading' && this.store.hostOnline(this.hostId) &&
              (this.reading === 'failed' || this.store.hostSwitchStatus(this.hostId, 'notifications') !== '')) {
              void this.load();
            }
          });
      }
    }.width('100%').padding({ left: 14, right: 14, top: 4, bottom: 4 });
  }
}

@Component
export struct HostNotificationSources {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @StorageLink(NOTIFICATION_STATE_KEY) permission: NotificationSnapshot = emptyNotificationSnapshot();
  openDetails: (hostId: string) => void = () => {};

  aboutToAppear(): void {
    void notificationController.refreshPermission();
  }

  build() {
    Column() {
      if (this.permission.loaded && !this.permission.enabled) {
        Text(this.strings.language === 'zh-CN' ?
          '系统通知已关闭。你仍可选择通知类型，在系统设置中允许通知后才能收到。' :
          'System notifications are off. You can choose types here, but delivery requires permission in system settings.')
          .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.warning).padding(14).width('100%');
      }
      if (tabComputers(this.store.hosts).length === 0) {
        Text(this.strings.language === 'zh-CN' ? '还没有已配对的电脑' : 'No paired computers yet')
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding(14).width('100%');
      } else {
        ForEach(tabComputers(this.store.hosts), (host: HostSummary, idx: number) => {
          if (idx > 0) {
            Divider().color(this.palette.lineSubtle).margin({ left: 14 });
          }
          NotificationSource({
            store: this.store, hostId: host.id, strings: this.strings, palette: this.palette,
            openDetails: this.openDetails,
          });
        }, (host: HostSummary): string => host.id);
      }
    }.width('100%');
  }
}
