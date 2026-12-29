// A paired device of a computer: the name it has there, and what it did in the last 30 days.

import { normalizedDeviceName } from '@yuyu/kit';
import type { DeviceActivityEntry } from '@yuyu/kit';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import type { ThemePalette } from '../theme/Palette';
import { formatRoutineDateTime } from '../theme/RoutineStrings';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { deviceActivityNote, deviceActivityText } from './YuyuRemoteAccess';
import { rpcFailureWords } from './YuyuServerCopy';
import { yuyuUiCopy } from './YuyuUiCopy';

const ACTIVITY_PAGE = 30;

@Component
export struct YuyuPairedDeviceSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop deviceId: string = '';
  @Prop deviceName: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  onClose: () => void = () => {};

  @State nameDraft: string = '';
  @State saving: boolean = false;
  @State nameError: string = '';
  @State loading: boolean = false;
  @State activity: DeviceActivityEntry[] = [];
  @State activityError: string = '';
  @State shown: number = ACTIVITY_PAGE;

  aboutToAppear(): void {
    this.nameDraft = this.deviceName;
    void this.loadActivity();
  }

  private canSave(): boolean {
    const name = normalizedDeviceName(this.nameDraft);
    return !this.saving && name !== null && name !== this.deviceName;
  }

  private async saveName(): Promise<void> {
    const name = normalizedDeviceName(this.nameDraft);
    if (name === null || !this.canSave()) return;
    this.saving = true;
    this.nameError = '';
    try {
      await this.store.renameHostPairedDevice(this.hostId, this.deviceId, name);
      showAppToast(name, '', undefined, 'check-circle');
      this.onClose();
    } catch (err) {
      this.nameError = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed);
    } finally {
      this.saving = false;
    }
  }

  private async loadActivity(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.activityError = '';
    try {
      this.activity = await this.store.fetchHostDeviceActivity(this.hostId, this.deviceId);
    } catch (err) {
      this.activityError = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).requestFailed);
    } finally {
      this.loading = false;
    }
  }

  private entryText(entry: DeviceActivityEntry): string {
    const project = this.store.projectNameFor(this.hostId, entry.projectPath ?? '');
    return deviceActivityText(entry, project, this.strings.language);
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text(this.deviceName)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Button(hostAdminStrings(this.strings.language).close)
          .height(32)
          .padding({ left: 12, right: 12 })
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .backgroundColor(this.palette.subtle)
          .borderRadius(16)
          .onClick((): void => this.onClose());
      }
      .width('100%');

      Row({ space: 8 }) {
        TextInput({ text: this.nameDraft })
          .height(44)
          .layoutWeight(1)
          .maxLength(64)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.line })
          .borderRadius(12)
          .enabled(!this.saving)
          .onChange((val: string): void => { this.nameDraft = val; });
        Button(this.saving
          ? hostAdminStrings(this.strings.language).loading
          : hostAdminStrings(this.strings.language).remoteRenameDevice)
          .height(44)
          .padding({ left: 14, right: 14 })
          .borderRadius(12)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.canSave() ? this.palette.onFill : '#FFFFFF')
          .backgroundColor(this.canSave() ? this.palette.control : this.palette.disabled)
          .enabled(this.canSave())
          .onClick((): void => { void this.saveName(); });
      }
      .width('100%');

      if (this.nameError.length > 0) {
        Text(this.nameError)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Text(hostAdminStrings(this.strings.language).remoteActivityLogTitle)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 })
        .width('100%');

      Scroll() {
        Column({ space: 10 }) {
          Column() {
            if (this.loading) {
              Row() {
                TurnDots({
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding(14);
            } else if (this.activityError.length > 0) {
              Row({ space: 10 }) {
                Text(this.activityError)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .layoutWeight(1);
                Button(hostAdminStrings(this.strings.language).retry)
                  .height(32)
                  .padding({ left: 12, right: 12 })
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(16)
                  .onClick((): void => { void this.loadActivity(); });
              }
              .width('100%')
              .padding(14);
            } else if (this.activity.length === 0) {
              Text(hostAdminStrings(this.strings.language).remoteActivityEmpty)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding(14);
            } else {
              ForEach(this.activity.slice(0, this.shown), (entry: DeviceActivityEntry, idx: number) => {
                if (idx > 0) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                }
                Row({ space: 10 }) {
                  Text(this.entryText(entry))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(formatRoutineDateTime(entry.at, this.strings.language))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 });
              }, (entry: DeviceActivityEntry, idx: number): string => `${idx}:${entry.at}:${entry.kind}`);
              if (this.activity.length > this.shown) {
                Button(hostAdminStrings(this.strings.language).memoryLoadMore)
                  .height(32)
                  .padding({ left: 12, right: 12 })
                  .margin(10)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(16)
                  .onClick((): void => { this.shown += ACTIVITY_PAGE; });
              }
            }
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });

          Text(deviceActivityNote(this.strings.language))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 4, right: 4 })
            .width('100%');
        }
        .width('100%');
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .padding(16)
    .backgroundColor(this.palette.desk);
  }
}
