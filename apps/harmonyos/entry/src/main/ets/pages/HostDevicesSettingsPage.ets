// Host Settings -> Mobile Devices (`devices.allowed`, `devices.forget`, `devices.environment`).

import type { MobileDeviceEnvironment, MobileDeviceInfo } from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { deviceProblemLines } from '../state/MobileDeviceProblems';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { classifyHostLoadFailure, hostLoadFailureReason, hostSettingsLoadFailedTitle } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';

let hostDevicesSettingsWatchSeq: number = 0;

@Component
export struct HostDevicesSettingsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private loadFailure: HostLoadFailure | null = null;
  @State private allowedIds: string[] = [];
  @State private devices: MobileDeviceInfo[] = [];
  @State private env: MobileDeviceEnvironment | null = null;
  @State private busyId: string = '';
  private loadSeq: number = 0;
  private deviceListWatchToken: string = '';
  private watchedHostId: string = '';
  private isOnScreen: boolean = false;
  private unsub: HostEventUnsubscribe | null = null;
  onBack: () => void = () => {};

  aboutToAppear(): void {
    hostDevicesSettingsWatchSeq += 1;
    this.deviceListWatchToken = `host-devices-settings-${hostDevicesSettingsWatchSeq}`;
    this.isOnScreen = true;
    this.syncDeviceListWatch();
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      const dEv = parseMobileDeviceWireEvent(ev.type, ev.raw);
      if (dEv === null) return;
      if (dEv.kind === 'devices.changed' && dEv.devices !== undefined) {
        this.devices = dEv.devices;
      } else if (dEv.kind === 'devices.restarted') {
        void this.refreshDevicesList();
      }
    });
    void this.reload();
  }

  aboutToDisappear(): void {
    this.isOnScreen = false;
    this.releaseDeviceListWatch();
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  onHostChanged(): void {
    if (!this.isOnScreen) return;
    this.allowedIds = [];
    this.devices = [];
    this.env = null;
    this.loadFailure = null;
    this.syncDeviceListWatch();
    void this.reload();
  }

  private releaseDeviceListWatch(): void {
    if (this.watchedHostId.length > 0 && this.deviceListWatchToken.length > 0) {
      this.store.releaseDeviceListWatch(this.watchedHostId, this.deviceListWatchToken);
      this.watchedHostId = '';
    }
  }

  private syncDeviceListWatch(): void {
    if (!this.isOnScreen || this.hostId.length === 0) {
      this.releaseDeviceListWatch();
      return;
    }
    if (this.watchedHostId.length > 0 && this.watchedHostId !== this.hostId) {
      this.releaseDeviceListWatch();
    }
    if (this.watchedHostId !== this.hostId) {
      this.watchedHostId = this.hostId;
      this.store.retainDeviceListWatch(this.hostId, this.deviceListWatchToken);
    }
  }

  private async refreshDevicesList(): Promise<void> {
    const targetHostId = this.hostId;
    if (targetHostId.length === 0) return;
    try {
      const list = await this.store.listMobileDevicesFull(targetHostId);
      if (this.isOnScreen && this.hostId === targetHostId) {
        this.devices = list;
      }
    } catch {
      // Ignore transient refresh failures; subsequent live events will resync.
    }
  }

  private copy() {
    return terminalDevicesCopy(this.language);
  }

  async reload(): Promise<void> {
    const seq = ++this.loadSeq;
    const targetHostId = this.hostId;
    this.loading = true;
    this.loadFailure = null;
    const devicesPromise = this.store.listMobileDevicesFull(targetHostId)
      .catch((): MobileDeviceInfo[] | undefined => undefined);
    const envPromise = this.store.fetchDevicesEnvironment(targetHostId)
      .catch((): MobileDeviceEnvironment | undefined => undefined);
    try {
      const allowed = await this.store.listAllowedDevices(targetHostId);
      const devices = await devicesPromise;
      const env = await envPromise;
      if (seq === this.loadSeq && this.hostId === targetHostId) {
        this.allowedIds = allowed;
        if (devices !== undefined) this.devices = devices;
        if (env !== undefined) this.env = env;
      }
    } catch (err) {
      if (seq === this.loadSeq && this.hostId === targetHostId) {
        this.loadFailure = classifyHostLoadFailure(err);
      }
    } finally {
      if (seq === this.loadSeq && this.hostId === targetHostId) {
        this.loading = false;
      }
    }
  }

  private displayNameFor(deviceId: string): string {
    const match = this.devices.find((d: MobileDeviceInfo): boolean => d.id === deviceId);
    return match !== undefined ? match.name : deviceId;
  }

  private async forget(deviceId: string): Promise<void> {
    if (this.busyId.length > 0) return;
    this.busyId = deviceId;
    try {
      await this.store.forgetAllowedDevice(this.hostId, deviceId);
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busyId = '';
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Row() { BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() }); }
          .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center).onClick((): void => this.onBack());
        Text(this.copy().allowedDevices)
          .fontSize(scaledFont(17, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
      }.width('100%').padding({ left: 14, right: 14, top: 14, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      if (this.loading && this.allowedIds.length === 0) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 10 }) {
            if (this.loadFailure !== null) {
              if (this.loadFailure.kind === 'older') {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 });
                  Text(hostAdminStrings(this.language).olderHostNotice)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
                }
                .width('100%').padding(14).borderRadius(14).backgroundColor(this.palette.subtle)
                .border({ width: 0.5, color: this.palette.line });
              } else {
                Column({ space: 8 }) {
                  Row({ space: 8 }) {
                    YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong });
                    Text(hostSettingsLoadFailedTitle('allowedDevices', this.language))
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor(this.palette.dangerStrong).layoutWeight(1);
                  }.width('100%');
                  Text(hostLoadFailureReason(this.loadFailure, this.language, undefined, this.store.hostById(this.hostId)?.name))
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
                  Row() {
                    Button(hostAdminStrings(this.language).retry)
                      .height(34).padding({ left: 14, right: 14 })
                      .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink).backgroundColor(this.palette.card)
                      .border({ width: 0.5, color: this.palette.line })
                      .borderRadius(10)
                      .enabled(!this.loading)
                      .onClick((): void => { void this.reload(); });
                  }.width('100%');
                }
                .alignItems(HorizontalAlign.Start).width('100%').padding(14).borderRadius(14)
                .backgroundColor(this.palette.dangerTint)
                .border({ width: 0.5, color: this.palette.dangerBorder });
              }
            }
            if (this.env !== null && this.env.problems.length > 0) {
              Column({ space: 4 }) {
                Text(this.copy().beforeUsingDevice).fontSize(12.5).fontWeight(600).fontColor(this.palette.warning);
                ForEach(deviceProblemLines(this.env.problems, this.language), (line: string) => {
                  Text(line).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
                }, (line: string): string => line);
              }.width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.warningTint).alignItems(HorizontalAlign.Start);
            }
            if (this.allowedIds.length === 0) {
              if (this.loadFailure === null) {
                Text(this.copy().noAllowedDevices).fontSize(14).fontColor(this.palette.ink3).padding(24).width('100%').textAlign(TextAlign.Center);
              }
            } else {
              ForEach(this.allowedIds, (id: string) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'phone', iconSize: 18, tint: this.palette.control });
                  Column({ space: 2 }) {
                    Text(this.displayNameFor(id)).fontSize(14.5).fontWeight(600).fontColor(this.palette.ink);
                    Text(id).fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  Button(this.copy().forgetDevice)
                    .height(30).fontSize(12.5).fontColor(this.palette.danger)
                    .backgroundColor(this.palette.dangerTint).borderRadius(10)
                    .enabled(this.busyId.length === 0)
                    .onClick((): void => { void this.forget(id); });
                }
                .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.subtle);
              }, (id: string): string => id);
            }
          }.padding({ left: 16, right: 16, top: 16, bottom: 16 + this.bottomInset });
        }.align(Alignment.Top).layoutWeight(1).width('100%');
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.app);
  }
}
