import type { common } from '@kit.AbilityKit';
import { notificationManager } from '@kit.NotificationKit';
import { HOST_FOREGROUND_KEY } from '../../entryability/EntryAbility';
import { instanceStore } from '../../state/InstanceStore';
import {
  emptyNotificationSnapshot, NOTIFICATION_STATE_KEY, notificationController, NotificationSnapshot,
} from '../../state/NotificationController';
import { securityLock } from '../../state/SecurityLockStore';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { notificationAccessWords } from '../YuyuSoundText';
import type { NotificationAccessWords } from '../YuyuSoundText';

@Component
export struct YuyuNotificationAccess {
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop @Watch('changed') push: boolean = false;
  @StorageProp(NOTIFICATION_STATE_KEY) @Watch('changed') notifications: NotificationSnapshot = emptyNotificationSnapshot();
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('changed') foreground: boolean = true;
  guard: () => () => boolean = () => (): boolean => false;
  @State private status: 'loading' | 'off' | 'denied' | 'on' | 'failed' | 'manual' = 'loading';
  @State private busy: boolean = false;
  private revision: number = 0;
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.changed();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.revision++;
  }

  private changed(): void {
    // The app can return to the foreground before the settings call settles.
    void this.read();
  }

  private allowed(): boolean {
    return this.active && this.foreground && this.push && !securityLock.isLocked && instanceStore.activePolicy().allowVendorPush;
  }

  private async read(): Promise<void> {
    const revision = ++this.revision;
    if (!this.allowed()) return;
    if (!canIUse('SystemCapability.Notification.Notification')) {
      this.status = 'manual';
      return;
    }
    try {
      const enabled = await notificationManager.isNotificationEnabled();
      if (this.allowed() && revision === this.revision) {
        this.status = enabled ? 'on' : notificationController.snapshot().permissionRequested ? 'denied' : 'off';
      }
    } catch {
      if (this.allowed() && revision === this.revision) this.status = 'failed';
    }
  }

  private async act(openSettings: boolean = false): Promise<void> {
    if (!this.allowed() || this.busy) return;
    if (this.status === 'failed') return this.read();
    if (this.status !== 'off' && this.status !== 'denied') return;
    const current = this.guard();
    if (!current()) return;
    this.busy = true;
    const revision = ++this.revision;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      if (!openSettings && this.status === 'off') {
        await notificationController.requestPermission(context);
      } else if (canIUse('SystemCapability.Notification.NotificationSettings')) {
        await notificationManager.openNotificationSettings(context);
        if (this.allowed() && current()) await notificationController.refreshPermission();
      } else {
        this.status = 'manual';
        return;
      }
      if (this.allowed() && current()) await this.read();
    } catch {
      if (this.allowed() && current() && revision === this.revision) this.status = 'manual';
    } finally {
      this.busy = false;
    }
  }

  private words(): NotificationAccessWords {
    return notificationAccessWords(this.language);
  }

  build() {
    if (!this.push || (this.status !== 'on' && this.status !== 'loading')) {
      Column({ space: 10 }) {
        Text(!this.push ? this.words().unavailable : this.status === 'manual' ? this.words().manual :
          this.status === 'failed' ? this.words().failed : this.words().off)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink)
        if (this.push && this.status !== 'manual') {
          if (this.status === 'off' || this.status === 'failed') {
            Button(this.status === 'failed' ? this.words().retry : this.words().enable)
              .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint).constraintSize({ minHeight: 44 }).enabled(!this.busy)
              .onClick((): void => { void this.act(); })
          }
          if (this.status === 'denied' || (this.status === 'off' && canIUse('SystemCapability.Notification.NotificationSettings'))) {
            Button(this.words().settings)
              .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint).constraintSize({ minHeight: 44 }).enabled(!this.busy)
              .onClick((): void => { void this.act(true); })
          }
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(14).borderRadius(15).backgroundColor(this.palette.card)
    }
  }
}
