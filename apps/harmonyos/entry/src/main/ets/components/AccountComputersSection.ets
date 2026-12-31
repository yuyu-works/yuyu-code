// "On your account" device rows, shared by the Computers page and onboarding's pair step:
// computers the account knows, ranked by what this device can do with them, with the
// quick-connect button that starts the discovery pairing.

import type { AccountComputer, HostSignal } from '@yuyu/kit';
import { pairingText } from '../yuyu/YuyuPairingText';
import { AccountViewState, initialAccountState, isOwnRelayDiscoveredHost, isRelayHostId } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import {
  ACCOUNT_COMPUTERS_KEY,
  AccountComputersState,
  emptyAccountComputers,
  emptyOwnRelayComputers,
  OWN_RELAY_COMPUTERS_KEY,
  OwnRelayComputersState,
} from '../state/AccountComputers';
import {
  emptyOwnRelayDiscoverySummary,
  OWN_RELAY_DISCOVERY_SUMMARY_KEY,
  OwnRelayDiscoverySummary,
} from '../state/OwnRelayDiscoveryStore';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { relayComboStrings } from '../theme/RelayComboStrings';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ConnectionMark } from './ConnectionMark';
import { HostMarkTile, platformDisplayName } from './HostIcon';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct AccountComputersSection {
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(ACCOUNT_COMPUTERS_KEY) devices: AccountComputersState = emptyAccountComputers();
  @StorageLink(OWN_RELAY_DISCOVERY_SUMMARY_KEY) ownSummary: OwnRelayDiscoverySummary = emptyOwnRelayDiscoverySummary();
  @StorageLink(OWN_RELAY_COMPUTERS_KEY) ownDevices: OwnRelayComputersState = emptyOwnRelayComputers();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;

  @State private selecting: string = '';
  @State private selected: string[] = [];

  private choices(): AccountComputer[] {
    if (this.devices.status !== 'ready' || this.account.status !== 'signedIn' || !this.devices.owner ||
      this.devices.owner !== this.account.reading?.account.id) return [];
    return this.unaddedComputers().filter(row => row.state.kind === 'connect' &&
      !isOwnRelayDiscoveredHost(row.state.host) && isRelayHostId(row.state.host.relayId) &&
      row.state.host.relays.length > 0);
  }

  private rowKey(row: AccountComputer): string {
    return row.state.kind === 'connect' ? row.state.host.relayId + '/' + row.state.host.publicKey : row.id;
  }

  private picks(): AccountComputer[] {
    return this.choices().filter(row => this.selected.includes(this.rowKey(row)));
  }

  private toggle(row: AccountComputer): void {
    const key = this.rowKey(row);
    const valid = this.picks().map(item => this.rowKey(item));
    if (valid.includes(key)) this.selected = valid.filter(item => item !== key);
    else if (valid.length < 16) this.selected = valid.concat(key);
  }

  private platformRaw(computer: AccountComputer): string {
    if (computer.platform !== undefined && computer.platform.length > 0) {
      return computer.platform;
    }
    if (computer.client !== undefined && computer.client.os.length > 0) {
      return computer.client.os;
    }
    return '';
  }

  private unaddedComputers(): AccountComputer[] {
    return this.devices.computers.filter((row: AccountComputer): boolean => row.state.kind !== 'added');
  }

  private unaddedOwnComputers(): AccountComputer[] {
    return this.ownDevices.computers.filter((row: AccountComputer): boolean => row.state.kind !== 'added');
  }

  private signalOf(computer: AccountComputer): HostSignal {
    return computer.state.kind === 'connect' ? 'connected' : 'offline';
  }

  private statusLine(computer: AccountComputer): string {
    const os = platformDisplayName(this.platformRaw(computer));
    if (computer.state.kind === 'connect') {
      return os.length > 0 ? `${this.strings.acctOnlineRegionHint} · ${os}` : this.strings.acctOnlineRegionHint;
    }
    if (computer.state.kind === 'remoteOff') {
      return this.strings.acctRemoteOff;
    }
    return this.strings.acctOffline;
  }

  private ownStatusLine(computer: AccountComputer): string {
    const os = platformDisplayName(this.platformRaw(computer));
    return os.length > 0 ? `${this.strings.ownDiscOnlineHint} · ${os}` : this.strings.ownDiscOnlineHint;
  }

  private ownErrorMessage(): string {
    if (this.ownDevices.status === 'companyBlocked') return yuyuInstanceCopy(this.strings.language).ownRelayDenied;
    if (this.ownDevices.status === 'keyRefused') {
      return this.strings.ownDiscKeyRefused;
    }
    if (this.ownDevices.status === 'unsupported') {
      return this.strings.ownDiscUnsupported;
    }
    return this.strings.ownDiscUnreachable;
  }

  private isOwnError(): boolean {
    return this.ownDevices.status === 'companyBlocked' || this.ownDevices.status === 'keyRefused' ||
      this.ownDevices.status === 'unsupported' ||
      this.ownDevices.status === 'unreachable';
  }

  private showOfficialSection(): boolean {
    return this.account.status === 'signedIn' &&
      (this.devices.status === 'loading' || this.devices.status === 'unavailable' ||
        this.unaddedComputers().length > 0);
  }

  private ownHeaderLabel(): string {
    const count = this.ownSummary.count ?? 1;
    if (count > 1) {
      return relayComboStrings(this.strings.language).ownDiscMultipleRelaysHeader.replace('%d', String(count));
    }
    return this.ownSummary.label;
  }

  build() {
    Column({ space: 18 }) {
      if (this.showOfficialSection()) {
        Column({ space: 0 }) {
          Row({ space: 6 }) {
            Text(this.strings.acctDevicesTitle)
              .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            if (this.unaddedComputers().length > 0) {
              Text(`${this.unaddedComputers().length}`)
                .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Regular)
                .fontColor(this.palette.faint);
            }
            Blank();
            Row({ space: 5 }) {
              if (this.devices.status === 'loading') {
                TurnDots({
                  color: this.palette.control,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.control });
              }
              Text(this.strings.acctRefresh)
                .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.devices.status === 'loading' ? this.palette.disabled : this.palette.control);
            }
            .padding({ left: 8, right: 4, top: 2, bottom: 2 })
            .enabled(this.devices.status !== 'loading')
            .accessibilityGroup(true)
            .accessibilityText(this.strings.acctRefresh)
            .onClick(() => {
              if (this.devices.status !== 'loading') {
                void this.store.refreshDevices();
              }
            });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          .padding({ left: 14, right: 10, bottom: 7 });

          Column() {
            if (this.devices.status === 'loading') {
              Row({ space: 10 }) {
                TurnDots({
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
                Text(sessionStrings(this.strings.language).loading)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 14, bottom: 14 });
            } else if (this.devices.status === 'unavailable') {
              Row({ space: 12 }) {
                Text(this.strings.acctUnreachable)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
                Text(this.strings.retry)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(8)
                  .border({ width: 0.5, color: this.palette.line })
                  .onClick(() => {
                    void this.store.refreshDevices();
                  });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 });
            }

            if (this.choices().length > 1) {
              Row({ space: 8 }) {
                Button(this.selecting === this.devices.owner ? this.strings.actionCancel : pairingText(this.strings.language).select)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.subtle)
                  .onClick((): void => {
                    this.selected = [];
                    this.selecting = this.selecting === this.devices.owner ? '' : this.devices.owner ?? '';
                  });
                if (this.selecting === this.devices.owner) {
                  Button(pairingText(this.strings.language).connect.replace('%d', String(this.picks().length)))
                    .layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.primaryInk)
                    .backgroundColor(this.palette.primaryBg)
                    .enabled(this.picks().length > 0 && this.picks().length === this.selected.length)
                    .onClick((): void => {
                      const picks = this.picks();
                      if (picks.length !== this.selected.length || this.selecting !== this.devices.owner) return;
                      void this.store.pairWithComputers(picks, this.selecting);
                      this.selecting = '';
                      this.selected = [];
                    });
                }
              }
              .width('100%')
              .padding(12);
            }
            ForEach(this.unaddedComputers(), (computer: AccountComputer, index: number) => {
              if (index > 0 || this.devices.status === 'loading' || this.devices.status === 'unavailable') {
                Divider()
                  .color(this.palette.lineSubtle)
                  .strokeWidth(0.5)
                  .margin({ left: 66 });
              }
              Row({ space: 12 }) {
                HostMarkTile({
                  platform: this.platformRaw(computer),
                  palette: this.palette,
                  tileSize: 40,
                  tileRadius: 11,
                  iconSize: 20,
                  dimmed: computer.state.kind !== 'connect',
                });
                Column({ space: 3 }) {
                  Text(computer.name)
                    .fontSize(scaledFont(16, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(computer.state.kind === 'connect' ? this.palette.ink : this.palette.ink2)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Row({ space: 6 }) {
                    ConnectionMark({
                      signal: this.signalOf(computer),
                      palette: this.palette,
                      dotSize: 8,
                    });
                    Text(this.statusLine(computer))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(computer.state.kind === 'connect' ? this.palette.ink2 : this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (this.selecting === this.devices.owner && this.choices().length > 1 &&
                  this.choices().some(item => this.rowKey(item) === this.rowKey(computer))) {
                  Button(this.selected.includes(this.rowKey(computer)) ? pairingText(this.strings.language).selected :
                    pairingText(this.strings.language).choose)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.selected.includes(this.rowKey(computer)) ? this.palette.primaryInk : this.palette.control)
                    .backgroundColor(this.selected.includes(this.rowKey(computer)) ? this.palette.primaryBg : this.palette.subtle)
                    .enabled(this.selected.includes(this.rowKey(computer)) || this.picks().length < 16)
                    .onClick((): void => this.toggle(computer));
                } else if (computer.state.kind === 'connect') {
                  Button(this.strings.acctConnect)
                    .constraintSize({ minHeight: 36 })
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                    .responseRegion(minTouchRegion(36))
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(999)
                    .onClick(() => {
                      void this.store.pairWithComputer(computer);
                    });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 });
            }, (computer: AccountComputer) => `${this.rowKey(computer)}/${computer.state.kind}/${computer.name}/${this.selecting}/${this.selected.includes(this.rowKey(computer))}`);
          }
          .width('100%')
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      if (this.ownSummary.configured) {
        Column({ space: 0 }) {
          Row({ space: 6 }) {
            Text(this.strings.ownDiscSectionTitle)
              .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            if (this.unaddedOwnComputers().length > 0) {
              Text(`${this.unaddedOwnComputers().length}`)
                .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Regular)
                .fontColor(this.palette.faint);
            }
            Blank();
            Row({ space: 5 }) {
              if (this.ownDevices.status === 'loading') {
                TurnDots({
                  color: this.palette.control,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.control });
              }
              Text(this.strings.acctRefresh)
                .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.ownDevices.status === 'loading' ? this.palette.disabled : this.palette.control);
            }
            .padding({ left: 8, right: 4, top: 2, bottom: 2 })
            .enabled(this.ownDevices.status !== 'loading')
            .accessibilityGroup(true)
            .accessibilityText(this.strings.acctRefresh)
            .onClick(() => {
              if (this.ownDevices.status !== 'loading') {
                void this.store.refreshOwnRelayDevices();
              }
            });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          .padding({ left: 14, right: 10, bottom: 7 });

          Column() {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'relay', iconSize: 14, tint: this.palette.ink3 });
              Text(this.ownHeaderLabel())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontFamily((this.ownSummary.count ?? 1) > 1 ? '' : MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              if ((this.ownSummary.count ?? 1) <= 1 && this.ownSummary.pinned) {
                Text(this.strings.raOwnCertPinned)
                  .fontSize(scaledFont(11, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.success)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.successTint)
                  .borderRadius(999);
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 9 })
            .backgroundColor(this.palette.subtle);

            Divider()
              .color(this.palette.lineSubtle)
              .strokeWidth(0.5);

            if (this.ownDevices.status === 'loading') {
              Row({ space: 10 }) {
                TurnDots({
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
                Text(sessionStrings(this.strings.language).loading)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 14, bottom: 14 });
            } else if (this.isOwnError()) {
              Row({ space: 12 }) {
                YuyuIcon({
                  icon: 'alert',
                  iconSize: 17,
                  tint: this.ownDevices.status === 'keyRefused' ? this.palette.dangerStrong : this.palette.warning,
                });
                Text(this.ownErrorMessage())
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .lineHeight(scaledFont(19, this.store.textSizeIndex))
                  .fontColor(this.ownDevices.status === 'keyRefused' ? this.palette.danger : this.palette.ink2)
                  .layoutWeight(1);
                Text(this.strings.retry)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(8)
                  .border({ width: 0.5, color: this.palette.line })
                  .onClick(() => {
                    void this.store.refreshOwnRelayDevices();
                  });
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              .padding({ left: 14, right: 14, top: 13, bottom: 13 });
            } else if (this.unaddedOwnComputers().length === 0) {
              Text(this.strings.ownDiscEmpty)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 });
            }

            ForEach(this.unaddedOwnComputers(), (computer: AccountComputer, index: number) => {
              if (index > 0 || this.ownDevices.status === 'loading') {
                Divider()
                  .color(this.palette.lineSubtle)
                  .strokeWidth(0.5)
                  .margin({ left: 66 });
              }
              Row({ space: 12 }) {
                HostMarkTile({
                  platform: this.platformRaw(computer),
                  palette: this.palette,
                  tileSize: 40,
                  tileRadius: 11,
                  iconSize: 20,
                  dimmed: false,
                });
                Column({ space: 3 }) {
                  Text(computer.name)
                    .fontSize(scaledFont(16, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Row({ space: 6 }) {
                    ConnectionMark({
                      signal: 'connected',
                      palette: this.palette,
                      dotSize: 8,
                    });
                    Text(this.ownStatusLine(computer))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (computer.state.kind === 'connect') {
                  Button(this.strings.acctConnect)
                    .constraintSize({ minHeight: 36 })
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                    .responseRegion(minTouchRegion(36))
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(999)
                    .onClick(() => {
                      void this.store.pairWithComputer(computer);
                    });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 });
            }, (computer: AccountComputer) => `${computer.id}/${computer.state.kind}/${computer.name}`);
          }
          .width('100%')
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%');
  }
}
