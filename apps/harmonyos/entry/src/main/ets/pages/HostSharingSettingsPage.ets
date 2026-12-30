// Host Sharing & Publishing Settings Page (1:1 port of SharingSettingsPage.swift):
// - Honors host.cloudEnabled
// - Kettu account & storage bar + Refresh + Auto-publish toggle
// - Cloudflare Workers connect (with multi-account picker) & disconnect
// - Published artifacts list with Copy private link (`sharing.openLink`) & Unpublish (`sharing.unpublish`)

import { pasteboard } from '@kit.BasicServicesKit';
import {
  formatDiskBytes,
  isCloudflareToken,
  publishedArtifactShortUrl,
} from '@yuyu/kit';
import type {
  CloudflareAccountChoice,
  CloudflareConnectionResult,
  PublishedArtifact,
  SharingStatus,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { classifyHostLoadFailure, formatSharingFailure, hostSettingsLoadFailedTitle, sharingErrorWords, sharingLoadFailureReason } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct HostSharingSettingsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State loading: boolean = true;
  @State loadFailure: HostLoadFailure | null = null;
  @State cfToken: string = '';
  @State cfChoices: CloudflareAccountChoice[] = [];
  @State busy: boolean = false;
  @State errorText: string = '';
  private loadSeq: number = 0;

  aboutToAppear(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailure = null;
    this.errorText = '';
    try {
      await this.store.loadHostSharingStatus(this.hostId);
    } catch (err) {
      if (seq === this.loadSeq) {
        this.loadFailure = classifyHostLoadFailure(err);
      }
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
      }
    }
  }

  private sharing(): SharingStatus | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSharingByHost[this.hostId];
  }

  private cloudEnabled(): boolean {
    return this.store.cloudEnabledByHost[this.hostId] !== false;
  }

  private async connectCf(accountId?: string): Promise<void> {
    const token = this.cfToken.trim();
    if (!isCloudflareToken(token) || this.busy) return;
    this.busy = true;
    this.errorText = '';
    try {
      const res: CloudflareConnectionResult = await this.store.connectHostCloudflare(this.hostId, token, accountId);
      if (res.choices !== undefined && res.choices.length > 0) {
        this.cfChoices = res.choices;
      } else if (res.connected !== undefined) {
        this.clearLoadFailure();
        this.cfToken = '';
        this.cfChoices = [];
        showAppToast(hostAdminStrings(this.strings.language).sharingCloudflareConnected, '', undefined, 'check-circle');
      } else {
        this.errorText = formatSharingFailure(
          res.failedReason,
          res.failedMessage,
          this.strings.language,
          yuyuUiCopy(this.strings.language).connectionFailed,
        );
      }
    } catch (err) {
      this.errorText = sharingErrorWords(
        err,
        this.strings.language,
        yuyuUiCopy(this.strings.language).connectionFailed,
      );
    } finally {
      this.busy = false;
    }
  }

  private clearLoadFailure(): void {
    this.loadSeq++;
    this.loading = false;
    this.loadFailure = null;
  }

  /** The request, failing with the words for why sharing refused it. */
  private async worded(request: Promise<SharingStatus | undefined>): Promise<void> {
    try {
      await request;
      this.clearLoadFailure();
    } catch (err) {
      throw new Error(sharingErrorWords(err, this.strings.language));
    }
  }

  private toastSharing(request: Promise<SharingStatus | undefined>): void {
    toastFailure(this.worded(request), this.strings.language);
  }

  private async copySharedLink(artifactId: string): Promise<void> {
    try {
      const url = await this.store.openHostSharedLink(this.hostId, artifactId);
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      await board.setData(data);
      showAppToast(hostAdminStrings(this.strings.language).copied, '', undefined, 'copy');
    } catch (error) {
      showAppToast(
        formatAppActionFailure('host_copy_shared_link', error as BotActionError, this.strings.language),
        '',
        undefined,
        'alert',
        4.5,
      );
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).sharingTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (!this.cloudEnabled()) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
              Text(hostAdminStrings(this.strings.language).sharingCloudDisabledNotice)
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
            }
            .padding(12).borderRadius(12).backgroundColor(this.palette.warningTint).width('100%');
          }

          if (this.loadFailure !== null) {
            if (this.loadFailure.kind === 'older') {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 });
                Text(hostAdminStrings(this.strings.language).olderHostNotice)
                  .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            } else {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong });
                  Text(hostSettingsLoadFailedTitle('sharing', this.strings.language))
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.palette.dangerStrong).layoutWeight(1);
                }.width('100%');
                Text(sharingLoadFailureReason(this.loadFailure, this.strings.language, undefined, this.store.hostById(this.hostId)?.name))
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
                Row() {
                  Button(hostAdminStrings(this.strings.language).retry)
                    .height(34).padding({ left: 14, right: 14 })
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .borderRadius(10)
                    .enabled(!this.loading)
                    .onClick((): void => { void this.load(); });
                }.width('100%');
              }
              .alignItems(HorizontalAlign.Start).padding(14).borderRadius(14)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder }).width('100%');
            }
          }

          if (this.loading && this.sharing() === undefined) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }.padding({ top: 32 }).justifyContent(FlexAlign.Center).width('100%');
          } else if (this.sharing() !== undefined) {
            // Kettu account & auto-publish card
            Column({ space: 12 }) {
              Row() {
                Column({ space: 2 }) {
                  Text(hostAdminStrings(this.strings.language).sharingKettuAccount)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  Text(this.sharing()!.kettu.accountEmail ?? hostAdminStrings(this.strings.language).sharingSignedOut)
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                Button(hostAdminStrings(this.strings.language).refresh)
                  .height(30).padding({ left: 10, right: 10 }).borderRadius(15)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .onClick((): void => this.toastSharing(this.store.refreshHostSharing(this.hostId)));
              }.width('100%');

              if (this.sharing()!.kettu.storage !== undefined && this.sharing()!.kettu.storage!.limit > 0) {
                Column({ space: 4 }) {
                  Row() {
                    Text(hostAdminStrings(this.strings.language).sharingStorage)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                    Blank();
                    Text(`${formatDiskBytes(this.sharing()!.kettu.storage!.used)} / ${formatDiskBytes(this.sharing()!.kettu.storage!.limit)}`)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
                  }.width('100%');
                  Stack({ alignContent: Alignment.Start }) {
                    Row().width('100%').height(6).borderRadius(3).backgroundColor(this.palette.subtle);
                    Row()
                      .width(`${Math.min(100, Math.round((this.sharing()!.kettu.storage!.used / this.sharing()!.kettu.storage!.limit) * 100))}%`)
                      .height(6).borderRadius(3).backgroundColor(this.palette.control);
                  }.width('100%');
                }.width('100%');
              }

              if (this.sharing()!.auto !== undefined && this.cloudEnabled()) {
                Divider().color(this.palette.lineSubtle);
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(hostAdminStrings(this.strings.language).sharingAutoPublish)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(hostAdminStrings(this.strings.language).sharingAutoPublishHint)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  HostSwitch({
                    on: this.sharing()!.auto!.enabled,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.sharing()!.auto!.enabled,
                    change: (isOn: boolean): Promise<void> =>
                      this.worded(this.store.setHostAutoPublish(this.hostId, isOn)),
                  });
                }.width('100%');
              }
            }
            .padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line }).width('100%');

            // Cloudflare Workers section
            Column({ space: 10 }) {
              Text(hostAdminStrings(this.strings.language).sharingCloudflareTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });

              Column({ space: 10 }) {
                if (this.sharing()!.cloudflare !== undefined) {
                  Row() {
                    Column({ space: 2 }) {
                      Text(hostAdminStrings(this.strings.language).sharingCloudflareConnected)
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.success);
                      Text(`${this.sharing()!.cloudflare!.subdomain}.workers.dev`)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                    Button(hostAdminStrings(this.strings.language).sharingCloudflareDisconnect)
                      .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                      .onClick((): void => this.toastSharing(this.store.removeHostCloudflare(this.hostId)));
                  }.width('100%');
                } else {
                  TextInput({
                    text: this.cfToken,
                    placeholder: hostAdminStrings(this.strings.language).sharingCloudflareTokenPlaceholder,
                  })
                    .placeholderColor(this.palette.faint)
                    .type(InputType.Password)
                    .height(42).borderRadius(10).backgroundColor(this.palette.subtle)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
                    .onChange((v: string): void => { this.cfToken = v; });

                  if (this.cfChoices.length > 0) {
                    Text(hostAdminStrings(this.strings.language).sharingCloudflareChooseAccount)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                    ForEach(this.cfChoices, (choice: CloudflareAccountChoice) => {
                      Button(choice.subdomain ? `${choice.name} (${choice.subdomain})` : choice.name)
                        .width('100%').height(38).borderRadius(10)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                        .onClick((): void => { void this.connectCf(choice.id); });
                    }, (choice: CloudflareAccountChoice): string => choice.id);
                  } else {
                    Button(this.busy ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).sharingCloudflareConnect)
                      .width('100%').height(40).borderRadius(12)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor(isCloudflareToken(this.cfToken.trim()) ? this.palette.onFill : '#FFFFFF')
                      .backgroundColor(isCloudflareToken(this.cfToken.trim()) ? this.palette.control : this.palette.disabled)
                      .enabled(isCloudflareToken(this.cfToken.trim()) && !this.busy)
                      .onClick((): void => { void this.connectCf(); });
                  }
                }
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }
            .alignItems(HorizontalAlign.Start).width('100%');

            if (this.errorText.length > 0) {
              Text(this.errorText).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong).width('100%');
            }

            // Published artifacts
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).sharingPublishedTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });

              Column() {
                if (this.sharing()!.published.length === 0) {
                  Text(hostAdminStrings(this.strings.language).sharingNoPublished)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding(14);
                } else {
                  ForEach(this.sharing()!.published, (page: PublishedArtifact, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Column({ space: 6 }) {
                        Row({ space: 8 }) {
                          Text(publishedArtifactShortUrl(page.url))
                            .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                          Text(`v${page.version}`)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                        }.width('100%');
                        Row({ space: 8 }) {
                          Button(hostAdminStrings(this.strings.language).sharingOpenLink)
                            .height(28).padding({ left: 10, right: 10 }).borderRadius(12)
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                            .onClick((): void => { void this.copySharedLink(page.id); });
                          Button(hostAdminStrings(this.strings.language).sharingUnpublish)
                            .height(28).padding({ left: 10, right: 10 }).borderRadius(12)
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                            .onClick((): void => this.toastSharing(this.store.unpublishHostArtifact(this.hostId, page.id)));
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .padding({ left: 14, right: 14, top: 11, bottom: 11 }).width('100%');
                    }
                  }, (page: PublishedArtifact): string => `${page.id}:${page.version}`);
                }
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }
            .alignItems(HorizontalAlign.Start).width('100%');
          } else if (this.errorText.length > 0) {
            Text(this.errorText).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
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
