// Host Problem Report Page (1:1 port of Kettu/Hosts/ReportPage.swift, iOS PR #90):
// - Carries optional RecordedSpan from "Stop and report"
// - Time range selector (Last hour / Today / Last 2 days / Recorded span)
// - Extras checkboxes (titles / messages / verbose / dumps)
// - Builds bundle via host.report, previews file list & size
// - Honors host.cloudEnabled: submits via host.submitReport when cloud is enabled,
//   or keeps local bundle only when cloud is disabled.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { formatDiskBytes } from '@yuyu/kit';
import type {
  DeviceReport,
  DeviceReportFile,
  HostSummary,
  RecordedSpan,
  ReportExtra,
  ReportRange,
  ReportRangeKind,
  SubmittedReport,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { attachmentName, pickAttachments } from '../state/AttachmentPicker';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { formatReportSubmitError } from '../yuyu/YuyuReportText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct HostReportPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop recordedFrom: number = 0;
  @Prop recordedTo: number = 0;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State description: string = '';
  @State rangeKind: ReportRangeKind = 'hour';
  @State extraTitles: boolean = true;
  @State extraMessages: boolean = false;
  @State extraVerbose: boolean = true;
  @State extraDumps: boolean = true;
  @State building: boolean = false;
  @State sending: boolean = false;
  @State builtReport: DeviceReport | null = null;
  @State submitted: SubmittedReport | null = null;
  @State errorText: string = '';
  @State selectedHostId: string = '';
  @State screenshotUris: string[] = [];

  aboutToAppear(): void {
    if (this.hasRecordedSpan()) {
      this.rangeKind = 'span';
    }
    if (this.hostId.length > 0) {
      this.selectedHostId = this.hostId;
    } else if (this.store.hosts.length > 0) {
      for (let i = 0; i < this.store.hosts.length; i++) {
        if (this.store.isHostConnected(this.store.hosts[i].id)) {
          this.selectedHostId = this.store.hosts[i].id;
          break;
        }
      }
      if (this.selectedHostId.length === 0) {
        this.selectedHostId = this.store.hosts[0].id;
      }
    }
  }

  private effectiveHostId(): string {
    return this.hostId.length > 0 ? this.hostId : this.selectedHostId;
  }

  private async pickScreenshots(): Promise<void> {
    const remaining = 4 - this.screenshotUris.length;
    if (remaining <= 0) return;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const picked = await pickAttachments('photos', remaining, ctx);
      if (picked.length === 0) return;
      const next = this.screenshotUris.slice();
      for (let i = 0; i < picked.length && next.length < 4; i++) {
        if (!next.includes(picked[i])) next.push(picked[i]);
      }
      this.screenshotUris = next;
    } catch {
      // Ignore user cancel or picker error.
    }
  }

  private removeScreenshot(uri: string): void {
    this.screenshotUris = this.screenshotUris.filter((u: string): boolean => u !== uri);
  }

  private copyDiagnosticSummary(): void {
    const host = this.effectiveHostId().length > 0 ? this.store.hostById(this.effectiveHostId()) : undefined;
    const lines: string[] = [
      'Yuyu Code HarmonyOS Problem Report',
      `Description: ${this.description.trim()}`,
      `Range: ${this.rangeKind}`,
      `Screenshots attached: ${this.screenshotUris.length}`,
      host !== undefined ? `Computer: ${host.name} (${host.platform} v${host.version})` : 'Computer: none',
    ];
    this.copyText(lines.join('\n'));
  }

  private hasRecordedSpan(): boolean {
    return this.recordedFrom > 0 && this.recordedTo > this.recordedFrom;
  }

  private cloudEnabled(): boolean {
    const id = this.effectiveHostId();
    if (id.length === 0) return false;
    return this.store.cloudEnabledByHost[id] !== false;
  }

  private selectedRange(): ReportRange {
    if (this.rangeKind === 'span' && this.hasRecordedSpan()) {
      const span: RecordedSpan = { from: this.recordedFrom, to: this.recordedTo };
      return { kind: 'span', from: span.from, to: span.to };
    }
    return { kind: this.rangeKind === 'twoDays' ? 'twoDays' : this.rangeKind === 'today' ? 'today' : 'hour' };
  }

  private selectedExtras(): ReportExtra {
    return {
      titles: this.extraTitles,
      messages: this.extraMessages,
      verbose: this.extraVerbose,
      dumps: this.extraDumps,
    };
  }

  private async buildBundle(): Promise<void> {
    if (this.building || this.description.trim().length === 0) return;
    const targetId = this.effectiveHostId();
    if (targetId.length === 0) {
      this.copyDiagnosticSummary();
      return;
    }
    this.building = true;
    this.errorText = '';
    this.builtReport = null;
    try {
      const noteWithShots = this.screenshotUris.length > 0
        ? `${this.description.trim()}\n\n[Screenshots attached on phone: ${this.screenshotUris.map((u: string): string => attachmentName(u)).join(', ')}]`
        : this.description.trim();
      this.builtReport = await this.store.buildHostProblemReport(
        targetId,
        noteWithShots,
        this.selectedRange(),
        this.selectedExtras(),
      );
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).reportBuildFailed);
    } finally {
      this.building = false;
    }
  }

  private async submitBundle(): Promise<void> {
    if (this.sending || this.builtReport === null || this.builtReport.ref === undefined) return;
    if (!this.cloudEnabled()) return;
    this.sending = true;
    this.errorText = '';
    try {
      this.submitted = await this.store.submitHostProblemReport(this.effectiveHostId(), this.builtReport.ref);
    } catch (err) {
      this.errorText = formatReportSubmitError(err, this.strings.language, yuyuUiCopy(this.strings.language).reportSendFailed);
    } finally {
      this.sending = false;
    }
  }

  private copyText(val: string): void {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, val);
      void board.setData(data).then((): void => {
        showAppToast(hostAdminStrings(this.strings.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  @Builder
  private RangePill(kind: ReportRangeKind, label: string) {
    Button(label)
      .height(30)
      .padding({ left: 10, right: 10 })
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(this.rangeKind === kind ? 600 : FontWeight.Normal)
      .fontColor(this.rangeKind === kind ? '#FFFFFF' : this.palette.ink2)
      .backgroundColor(this.rangeKind === kind ? this.palette.control : this.palette.subtle)
      .borderRadius(15)
      .onClick((): void => {
        this.rangeKind = kind;
        this.builtReport = null;
      });
  }

  @Builder
  private ExtraToggle(label: string, value: boolean, onChange: (next: boolean) => void) {
    Row() {
      Text(label)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Toggle({ type: ToggleType.Switch, isOn: value })
        .selectedColor(this.palette.switchOn)
        .onChange((isOn: boolean): void => {
          onChange(isOn);
          this.builtReport = null;
        });
    }
    .padding({ left: 14, right: 14, top: 8, bottom: 8 })
    .width('100%');
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).reportTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.submitted !== null) {
            // Submitted confirmation card
            Column({ space: 12 }) {
              YuyuIcon({ icon: 'check-circle', iconSize: 36, tint: this.palette.success });
              Text(hostAdminStrings(this.strings.language).reportSentTitle)
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink);
              Row({ space: 8 }) {
                Text(`${hostAdminStrings(this.strings.language).reportSentIdLabel}: ${this.submitted.id}`)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.control });
              }
              .padding({ left: 12, right: 12, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => this.copyText(this.submitted!.id));

              Button(hostAdminStrings(this.strings.language).done)
                .width('100%').height(44).borderRadius(14)
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
                .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                .onClick((): void => this.onBack());
            }
            .padding(20)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .alignItems(HorizontalAlign.Center)
            .width('100%');
          } else {
            if (!this.cloudEnabled()) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
                Text(hostAdminStrings(this.strings.language).reportCloudDisabledNotice)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.warningTint)
              .width('100%');
            }

            // Optional computer selector when opened from phone Help › Report a problem
            if (this.hostId.length === 0 && this.store.hosts.length > 0) {
              Column({ space: 6 }) {
                Text(this.strings.navHosts)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                Scroll() {
                  Row({ space: 8 }) {
                    ForEach(this.store.hosts, (h: HostSummary) => {
                      Row({ space: 6 }) {
                        HostIcon({
                          platform: h.platform,
                          iconSize: 14,
                          tint: this.selectedHostId === h.id ? '#FFFFFF' : this.palette.ink2,
                        });
                        Text(h.name)
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontColor(this.selectedHostId === h.id ? '#FFFFFF' : this.palette.ink);
                      }
                      .height(32)
                      .padding({ left: 10, right: 12 })
                      .borderRadius(16)
                      .backgroundColor(this.selectedHostId === h.id ? this.palette.control : this.palette.card)
                      .border({ width: 0.5, color: this.palette.line })
                      .onClick((): void => {
                        this.selectedHostId = h.id;
                        this.builtReport = null;
                      });
                    }, (h: HostSummary): string => h.id);
                  }
                }
                .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%');
            }

            // Description input
            Column({ space: 6 }) {
              Text(hostAdminStrings(this.strings.language).reportDescriptionLabel)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              TextArea({
                text: this.description,
                placeholder: hostAdminStrings(this.strings.language).reportDescriptionPlaceholder,
              })
                .height(110)
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .padding(12)
                .onChange((val: string): void => {
                  this.description = val;
                  this.builtReport = null;
                });
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');

            // Screenshots (up to 4)
            Column({ space: 8 }) {
              Row() {
                Text(providersThemesStrings(this.strings.language).reportScreenshotsSection)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                Blank();
                Text(providersThemesStrings(this.strings.language).reportScreenshotLimit
                  .replace('{n}', `${this.screenshotUris.length}`))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%');

              Row({ space: 10 }) {
                ForEach(this.screenshotUris, (uri: string) => {
                  Stack({ alignContent: Alignment.TopEnd }) {
                    Image(uri)
                      .width(68)
                      .height(68)
                      .objectFit(ImageFit.Cover)
                      .borderRadius(12)
                      .border({ width: 0.5, color: this.palette.line });
                    Button({ type: ButtonType.Circle }) {
                      YuyuIcon({ icon: 'close', iconSize: 10, tint: '#FFFFFF' });
                    }
                    .width(20)
                    .height(20)
                    .backgroundColor('#B3000000')
                    .margin({ top: 4, right: 4 })
                    .onClick((): void => this.removeScreenshot(uri));
                  }
                  .width(68)
                  .height(68);
                }, (uri: string): string => uri);

                if (this.screenshotUris.length < 4) {
                  Column({ space: 4 }) {
                    YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette.control });
                    Text(providersThemesStrings(this.strings.language).add)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.palette.control);
                  }
                  .width(68)
                  .height(68)
                  .justifyContent(FlexAlign.Center)
                  .alignItems(HorizontalAlign.Center)
                  .borderRadius(12)
                  .backgroundColor(this.palette.card)
                  .border({ width: 1, style: BorderStyle.Dashed, color: this.palette.lineStrong })
                  .onClick((): void => { void this.pickScreenshots(); });
                }
              }
              .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');

            // Log time range
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).reportTimeRangeLabel)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Scroll() {
                Row({ space: 8 }) {
                  if (this.hasRecordedSpan()) {
                    this.RangePill('span', hostAdminStrings(this.strings.language).reportRangeRecorded);
                  }
                  this.RangePill('hour', hostAdminStrings(this.strings.language).reportRangeHour);
                  this.RangePill('today', hostAdminStrings(this.strings.language).reportRangeToday);
                  this.RangePill('twoDays', hostAdminStrings(this.strings.language).reportRangeTwoDays);
                }
              }
              .scrollable(ScrollDirection.Horizontal)
              .scrollBar(BarState.Off)
              .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');

            // Extras
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).reportExtrasLabel)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column() {
                this.ExtraToggle(hostAdminStrings(this.strings.language).reportExtraTitles, this.extraTitles,
                  (v: boolean): void => { this.extraTitles = v; });
                Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                this.ExtraToggle(hostAdminStrings(this.strings.language).reportExtraMessages, this.extraMessages,
                  (v: boolean): void => { this.extraMessages = v; });
                Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                this.ExtraToggle(hostAdminStrings(this.strings.language).reportExtraVerbose, this.extraVerbose,
                  (v: boolean): void => { this.extraVerbose = v; });
                Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                this.ExtraToggle(hostAdminStrings(this.strings.language).reportExtraDumps, this.extraDumps,
                  (v: boolean): void => { this.extraDumps = v; });
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');

            if (this.errorText.length > 0) {
              Text(this.errorText)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }

            if (this.builtReport === null) {
              Button(this.building ? hostAdminStrings(this.strings.language).loading
                : (this.effectiveHostId().length === 0
                  ? providersThemesStrings(this.strings.language).reportShareSummary
                  : this.cloudEnabled() ? hostAdminStrings(this.strings.language).reportBuildAction
                    : hostAdminStrings(this.strings.language).reportSaveLocalAction))
                .width('100%').height(46).borderRadius(14)
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
                .fontColor('#FFFFFF')
                .backgroundColor(this.description.trim().length > 0 ? this.palette.control : this.palette.disabled)
                .enabled(this.description.trim().length > 0 && !this.building)
                .onClick((): void => { void this.buildBundle(); });
            } else {
              // Bundle preview card
              Column({ space: 10 }) {
                Row() {
                  Text(hostAdminStrings(this.strings.language).reportBundleSummary)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink);
                  Blank();
                  Text(formatDiskBytes(this.builtReport.size))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                .width('100%');

                ForEach(this.builtReport.files.slice(0, 12), (file: DeviceReportFile) => {
                  Row() {
                    Text(file.name)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink2)
                      .layoutWeight(1)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(formatDiskBytes(file.size))
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%');
                }, (file: DeviceReportFile): string => file.name);

                if (this.cloudEnabled()) {
                  Button(this.sending ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).reportSendAction)
                    .width('100%').height(44).borderRadius(12)
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                    .enabled(!this.sending)
                    .onClick((): void => { void this.submitBundle(); });
                } else {
                  Text(hostAdminStrings(this.strings.language).reportSavedLocalNotice)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                  if (this.builtReport.ref !== undefined) {
                    Row({ space: 6 }) {
                      Text(this.builtReport.ref)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.control);
                      YuyuIcon({ icon: 'copy', iconSize: 14, tint: this.palette.control });
                    }
                    .onClick((): void => this.copyText(this.builtReport!.ref!));
                  }
                }
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }

            if (this.building || this.sending) {
              Row() {
                TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 18 });
              }
              .justifyContent(FlexAlign.Center)
              .width('100%');
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
