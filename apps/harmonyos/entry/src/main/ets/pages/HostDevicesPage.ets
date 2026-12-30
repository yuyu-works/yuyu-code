import type { MobileDeviceEnvironment, MobileDeviceInfo, SessionSummary } from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { deviceOpenMatches, parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { devicePreviewText } from '../yuyu/YuyuDeviceText';
import { BackArrow } from '../components/BackStep';
import { TurnDots } from '../components/TurnDots';
import { YuyuIcon } from '../components/YuyuIcon';
import { APP_INACTIVE_PRIVACY_KEY, BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';

let hostDeviceWatchSeq: number = 0;

@Component
export struct HostDevicesPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) inactive: boolean = false;
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onBack: () => void = () => {};
  onOpen: (fullId: string, deviceId: string) => void = () => {};
  @State private devices: MobileDeviceInfo[] = [];
  @State private environment: MobileDeviceEnvironment | null = null;
  @State private choice: string = '';
  @State private failed: boolean = false;
  @State private loading: boolean = false;
  @State private busy: boolean = false;
  private watched: string = '';
  private token: string = '';
  private epoch: number = 0;
  private revision: number = 0;
  private unsub?: HostEventUnsubscribe;

  aboutToAppear(): void {
    this.token = 'host-devices-' + (++hostDeviceWatchSeq);
    this.unsub = this.store.onHostEvent((host: string, ev: HostWireEvent): void => {
      if (host !== this.watched) return;
      const event = parseMobileDeviceWireEvent(ev.type, ev.raw);
      if (event?.kind === 'devices.changed' && event.devices) {
        this.revision++;
        this.devices = event.devices;
        this.failed = false;
        this.loading = false;
        if (this.choice && !this.busy && !this.devices.some((d: MobileDeviceInfo): boolean =>
          d.id === this.choice && !d.sessionId && d.state !== 'unavailable')) {
          this.cancelChoice();
          this.store.showToast(devicePreviewText(this.language).refreshOwner);
        }
      } else if (event?.kind === 'devices.restarted') {
        this.cancelChoice();
        void this.refreshDevicesList();
      }
    });
    this.onHostChanged();
  }

  aboutToDisappear(): void {
    this.epoch++;
    this.unsub?.();
    this.unsub = undefined;
    if (this.watched) this.store.releaseDeviceListWatch(this.watched, this.token);
    this.watched = '';
  }

  onHostChanged(): void {
    if (!this.unsub) return;
    this.epoch++;
    if (this.watched) this.store.releaseDeviceListWatch(this.watched, this.token);
    this.devices = [];
    this.environment = null;
    this.busy = false;
    this.choice = '';
    this.watched = this.hostId;
    if (!this.watched) return;
    this.store.retainDeviceListWatch(this.watched, this.token);
    void this.refreshDevicesList();
  }

  private async refreshDevicesList(): Promise<void> {
    const epoch = this.epoch;
    const revision = ++this.revision;
    this.loading = true;
    this.failed = false;
    try {
      const results = await Promise.all([
        this.store.listMobileDevicesFull(this.hostId),
        this.store.fetchDevicesEnvironment(this.hostId).catch((): null => null),
      ]);
      if (epoch !== this.epoch) return;
      this.environment = results[1];
      if (revision === this.revision) this.devices = results[0];
    } catch {
      if (epoch === this.epoch && revision === this.revision) this.failed = true;
    } finally {
      if (epoch === this.epoch && revision === this.revision) this.loading = false;
    }
  }

  private sessions(): SessionSummary[] {
    return this.store.sessions.filter((s: SessionSummary): boolean =>
      s.hostId === this.hostId && s.id.startsWith(this.hostId + '/') && !s.archivedAt);
  }

  private owner(device: MobileDeviceInfo): SessionSummary | undefined {
    return this.sessions().find((s: SessionSummary): boolean => s.id === this.hostId + '/' + device.sessionId);
  }

  private selectDevice(device: MobileDeviceInfo): void {
    if (this.busy || this.loading || !this.watched || this.watched !== this.hostId ||
      !this.foreground || this.inactive || !this.store.deviceActionGuard(this.hostId)()) return;
    const current = this.devices.find((d: MobileDeviceInfo): boolean => d.id === device.id);
    if (!current || current.sessionId !== device.sessionId) {
      this.store.showToast(devicePreviewText(this.language).refreshOwner);
    } else if (current.sessionId) {
      const owner = this.owner(current);
      if (owner) this.onOpen(owner.id, current.id);
      else this.store.showToast(devicePreviewText(this.language).refreshOwner);
    } else if (current.state !== 'unavailable') {
      this.choice = current.id;
    }
  }

  private cancelChoice(): void {
    this.choice = '';
  }

  private async chooseSession(session: SessionSummary): Promise<void> {
    const id = this.choice;
    const host = this.watched;
    const available = (): boolean => this.sessions().some((s: SessionSummary): boolean => s.id === session.id);
    if (!id || !host || this.busy || session.hostId !== host || !available()) return;
    const raw = session.id.slice(host.length + 1);
    if (!raw) return;
    const epoch = this.epoch;
    const revision = this.revision;
    const allowed = this.store.deviceActionGuard(host);
    const current = (): boolean => epoch === this.epoch && this.choice === id && host === this.hostId &&
      this.foreground && !this.inactive && allowed();
    if (!current()) return;
    this.busy = true;
    try {
      const list = await this.store.listMobileDevicesFull(host);
      if (!current()) return;
      if (revision === this.revision) this.devices = list;
      const device = this.devices.find((d: MobileDeviceInfo): boolean => d.id === id);
      const canOpen = (): boolean => current() && available() && this.devices.some((d: MobileDeviceInfo): boolean =>
        d.id === id && !d.sessionId && d.state !== 'unavailable');
      if (!device || !canOpen()) {
        this.store.showToast(devicePreviewText(this.language).refreshOwner);
        return;
      }
      const before = this.devices;
      const opened = await this.store.deviceOpen(host, id, raw, canOpen);
      if (!current()) return;
      if (opened && deviceOpenMatches(device, opened, raw, this.devices, before !== this.devices) && available()) {
        this.onOpen(session.id, opened.id);
      } else this.store.showToast(devicePreviewText(this.language).refreshOwner);
    } catch (err) {
      if (current() && available()) this.store.showToast((err as Error).message);
    } finally {
      if (epoch === this.epoch) {
        this.choice = '';
        this.busy = false;
      }
    }
  }

  private detail(device: MobileDeviceInfo): string {
    const copy = terminalDevicesCopy(this.language);
    const text = devicePreviewText(this.language);
    const kind = device.kind === 'simulator' ? text.simulator : device.kind === 'emulator' ? text.emulator : text.physical;
    const platform = device.platform === 'android' ? 'Android' :
      (device.model ?? device.name).toLowerCase().includes('ipad') ? 'iPadOS' : 'iOS';
    const facts: string[] = [kind, device.osVersion ? platform + ' ' + device.osVersion : platform];
    if (device.state === 'unavailable') facts.push(copy.deviceUnavailable);
    else if (device.state === 'shutdown') facts.push(copy.deviceShutdown);
    else if (device.connection === 'usb') facts.push(text.usb);
    else if (device.connection === 'network') facts.push(text.network);
    if (device.sessionId) {
      const title = this.owner(device)?.title;
      facts.push(title ? text.usedBy.split('{session}').join(title) : text.refreshOwner);
    }
    return facts.join(' · ');
  }

  private group(held: boolean): MobileDeviceInfo[] {
    return this.devices.filter((d: MobileDeviceInfo): boolean => !!d.sessionId === held);
  }

  @Builder
  private DeviceGroup(held: boolean) {
    if (this.group(held).length > 0) {
      Text(held ? devicePreviewText(this.language).inUse : devicePreviewText(this.language).free)
        .fontSize(13).fontColor(this.palette.ink2).width('100%').margin({ top: 10 });
      ForEach(this.group(held), (device: MobileDeviceInfo) => {
        Row({ space: 12 }) {
          YuyuIcon({ icon: 'phone', iconSize: 18, tint: this.palette.ink2 });
          Column({ space: 4 }) {
            Text(device.name).fontSize(15).fontColor(this.palette.ink).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.detail(device)).fontSize(13).fontColor(this.palette.ink2);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(14)
          .enabled(!this.busy && (held || device.state !== 'unavailable'))
          .onClick((): void => this.selectDevice(device));
      }, (device: MobileDeviceInfo): string => JSON.stringify([device.id, device.name, device.sessionId ?? '', this.detail(device)]));
    }
  }

  build() {
    Column() {
      Row({ space: 6 }) {
        Stack({ alignContent: Alignment.Center }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(48).height(48).borderRadius(24)
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(stringsFor(this.language).back)
        .onClick((): void => this.onBack());
        Text(devicePreviewText(this.language).devices).fontSize(17).fontWeight(600)
          .fontColor(this.palette.ink).layoutWeight(1);
        Stack({ alignContent: Alignment.Center }) {
          Row() { YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 }); }
            .width(36).height(36).borderRadius(18).justifyContent(FlexAlign.Center)
            .backgroundColor(this.palette.subtle);
        }
        .width(48).height(48).enabled(!this.loading && !this.busy)
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(hostAdminStrings(this.language).refresh)
        .onClick((): void => { void this.refreshDevicesList(); });
      }.width('100%').padding({ left: 8, right: 8, top: 6, bottom: 6 }).alignItems(VerticalAlign.Center);
      Scroll() {
        Column({ space: 10 }) {
          if (this.loading || this.busy) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
          } else if (this.failed) {
            Button(terminalDevicesCopy(this.language).tryAgain).onClick((): void => { void this.refreshDevicesList(); });
          } else if (this.choice.length > 0) {
            Text(this.sessions().length ? devicePreviewText(this.language).chooseSession :
              devicePreviewText(this.language).noSessions).fontSize(14).fontColor(this.palette.ink2);
            ForEach(this.sessions(), (session: SessionSummary) => {
              Text(session.title || session.projectName).width('100%').fontColor(this.palette.ink)
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .onClick((): void => { void this.chooseSession(session); });
            }, (session: SessionSummary): string => session.id + ':' + session.title);
            Button(terminalDevicesCopy(this.language).cancel).fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle).onClick((): void => this.cancelChoice());
          } else if (!this.devices.length) {
            Text(this.environment?.ios || this.environment?.android ? devicePreviewText(this.language).noDevices :
              devicePreviewText(this.language).noTools).fontSize(14).fontColor(this.palette.ink2);
          } else {
            this.DeviceGroup(true);
            this.DeviceGroup(false);
          }
        }.width('100%').padding({ left: 14, right: 14, bottom: this.bottomInset + 16 });
      }.layoutWeight(1).width('100%').align(Alignment.Top);
    }.width('100%').height('100%').backgroundColor(this.palette.app);
  }
}
