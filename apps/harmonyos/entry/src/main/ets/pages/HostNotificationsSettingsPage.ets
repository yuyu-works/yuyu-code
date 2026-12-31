// Per-host Notification Choices Page (1:1 port of HostNotificationChoices.swift):
// - Dynamically renders all offeredNotificationKinds (permission, turnEnded, errors, routines,
//   tasks, planLimits, subscriptionExpiry, updates, device)
// - Delivery switches: onlyAway & details
// - Muted sessions list with unmute action

import {
  isNotificationKindEnabled,
  offeredNotificationKinds,
  setNotificationKind,
} from '@yuyu/kit';
import type {
  HostNotificationChoices,
  HostNotificationsPatch,
  HostSummary,
  HostNotificationsState,
  NotificationKindKey,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { SUBSCRIPTION_DATES } from '../state/UsageSubscriptions';
import { subscriptionExpiryTitle } from '../yuyu/YuyuSoundText';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { tabComputers } from '../yuyu/parity/YuyuComputersModel';
import { classifyHostLoadFailure, hostLoadFailureReason, hostSettingsLoadFailedTitle } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';

@Component
export struct HostNotificationsSettingsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('load') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State loading: boolean = true;
  @State loadFailure: HostLoadFailure | null = null;
  private loadSeq: number = 0;
  private stop: () => void = () => {};

  aboutToDisappear(): void {
    this.stop();
    this.loadSeq++;
  }


  aboutToAppear(): void {
    this.stop = this.store.onHostConnectionChange((id: string): void => {
      if (id === '' || id === this.hostId) void this.load();
    });
    void this.load();
  }

  private visibleHost(): boolean {
    return tabComputers(this.store.hosts).some((host: HostSummary): boolean => host.id === this.hostId);
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailure = null;
    try {
      if (this.visibleHost()) await this.store.refreshHostNotificationState(this.hostId);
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

  private settingsKinds(choices: HostNotificationChoices): NotificationKindKey[] {
    const version = this.store.hostById(this.hostId)?.version?.trim() || this.store.hostDetailsByHost[this.hostId]?.version;
    return offeredNotificationKinds(choices, SUBSCRIPTION_DATES, version);
  }

  private notifState(): HostNotificationsState | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    if (!this.visibleHost()) return undefined;
    const state = this.store.hostNotificationsByHost[this.hostId];
    return state && this.settingsKinds(state.choices).length > 0 ? state : undefined;
  }

  private kindLabel(kind: NotificationKindKey): string {
    const s = hostAdminStrings(this.strings.language);
    switch (kind) {
      case 'permission': return s.notifPermission;
      case 'turnEnded': return s.notifTurnEnded;
      case 'errors': return s.notifErrors;
      case 'routines': return s.notifRoutines;
      case 'tasks': return s.notifTasks;
      case 'planLimits': return s.notifPlanLimits;
      case 'subscriptionExpiry': return subscriptionExpiryTitle(this.strings.language);
      case 'updates': return s.notifUpdates;
      case 'device': return s.notifDevice;
      default: return kind;
    }
  }

  private async toggleKind(kind: NotificationKindKey, value: boolean): Promise<void> {
    const patch: HostNotificationsPatch = {};
    const choices = this.notifState()?.choices;
    if (!choices || !this.settingsKinds(choices).includes(kind) ||
      isNotificationKindEnabled(choices, kind) === value) return;
    setNotificationKind(patch, kind, value);
    await this.store.updateHostNotifications(this.hostId, patch);
  }

  private unmuteSession(sessionId: string): void {
    const cur = this.notifState()?.choices.muted;
    if (!cur || !cur.includes(sessionId)) return;
    const next = cur.filter((id: string): boolean => id !== sessionId);
    // Like the session menu, only replace the list we read when the user tapped.
    const valid = (): boolean => this.notifState()?.choices.muted === cur;
    this.store.updateHostNotifications(this.hostId, { muted: next }, valid).catch((error: Error): void => {
      this.store.showToast(
        formatAppActionFailure('host_notifications', error as BotActionError, this.strings.language),
        '', undefined, 'alert', 4.5,
      );
    });
  }

  private sessionTitle(rawId: string): string {
    const qualified = `${this.hostId}/${rawId}`;
    for (let i = 0; i < this.store.sessions.length; i++) {
      if (this.store.sessions[i].id === qualified) {
        return this.store.sessions[i].title || rawId;
      }
    }
    return rawId;
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).notificationsTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.visibleHost() && this.store.hostById(this.hostId) !== undefined) {
            Row({ space: 8 }) {
              HostIcon({ platform: this.store.hostById(this.hostId)!.platform, iconSize: 16, tint: this.palette.ink2 });
              Text(this.store.hostById(this.hostId)!.name)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');
          }

          if (this.visibleHost() && this.loadFailure !== null && this.store.hostSwitchStatus(this.hostId, 'notifications') === '') {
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
                  Text(hostSettingsLoadFailedTitle('notifications', this.strings.language))
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.palette.dangerStrong).layoutWeight(1);
                }.width('100%');
                Text(hostLoadFailureReason(this.loadFailure, this.strings.language, undefined, this.store.hostById(this.hostId)?.name))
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

          if (!this.visibleHost()) {
            Text(this.strings.nsNoComputer).fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink2).width('100%');
          } else if (this.store.hostSwitchStatus(this.hostId, 'notifications') !== '') {
            Text(this.store.hostSwitchStatus(this.hostId, 'notifications'))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%')
              .onClick((): void => { if (!this.loading && this.store.hostOnline(this.hostId)) void this.load(); });
          } else if (this.loading && this.notifState() === undefined) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }.padding({ top: 32 }).justifyContent(FlexAlign.Center).width('100%');
          } else if (this.notifState() === undefined) {
            if (this.loadFailure === null) {
              Text(hostAdminStrings(this.strings.language).olderHostNotice)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
            }
          } else {
            if (!this.notifState()!.signedIn) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
                Text(hostAdminStrings(this.strings.language).notificationsSignedOutNotice)
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
              }
              .padding(12).borderRadius(12).backgroundColor(this.palette.warningTint).width('100%');
            }

            // Events toggles
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).notificationsEventsSection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              Column() {
                ForEach(this.settingsKinds(this.notifState()!.choices),
                  (kind: NotificationKindKey, idx: number) => {
                  Column() {
                    if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                    Row() {
                      Text(this.kindLabel(kind))
                        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                      HostSwitch({
                        label: this.kindLabel(kind),
                        usable: !this.loading && this.loadFailure === null && this.store.hostOnline(this.hostId),
                        on: isNotificationKindEnabled(this.notifState()!.choices, kind),
                        palette: this.palette,
                        language: this.strings.language,
                        current: (): boolean => {
                          const state = this.notifState();
                          return state !== undefined && isNotificationKindEnabled(state.choices, kind);
                        },
                        change: (isOn: boolean): Promise<void> => this.toggleKind(kind, isOn),
                      });
                    }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                  }
                }, (kind: NotificationKindKey): string => this.hostId + '/' + this.strings.language + '/' + kind);
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }.alignItems(HorizontalAlign.Start).width('100%');

            // Delivery switches
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).notificationsDeliverySection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              Column() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(hostAdminStrings(this.strings.language).notifOnlyAway)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(hostAdminStrings(this.strings.language).notifOnlyAwayHint)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  HostSwitch({
                    usable: !this.loading && this.loadFailure === null && this.store.hostOnline(this.hostId),
                    on: this.notifState()!.choices.onlyAway,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.notifState()?.choices.onlyAway === true,
                    change: async (isOn: boolean): Promise<void> => {
                      if (this.notifState()) await this.store.updateHostNotifications(this.hostId, { onlyAway: isOn });
                    },
                  });
                }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');

                Divider().color(this.palette.lineSubtle).margin({ left: 14 });

                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(hostAdminStrings(this.strings.language).notifDetails)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(hostAdminStrings(this.strings.language).notifDetailsHint)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  HostSwitch({
                    usable: !this.loading && this.loadFailure === null && this.store.hostOnline(this.hostId),
                    on: this.notifState()!.choices.details,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.notifState()?.choices.details === true,
                    change: async (isOn: boolean): Promise<void> => {
                      if (this.notifState()) await this.store.updateHostNotifications(this.hostId, { details: isOn });
                    },
                  });
                }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }.alignItems(HorizontalAlign.Start).width('100%');

            // Muted sessions
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).notificationsMutedSection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              Column() {
                if (this.notifState()!.choices.muted.length === 0) {
                  Text(hostAdminStrings(this.strings.language).notifNoMuted)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding(14);
                } else {
                  ForEach(this.notifState()!.choices.muted, (sid: string, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Row({ space: 8 }) {
                        Text(this.sessionTitle(sid))
                          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
                          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                        Button(providersThemesStrings(this.strings.language).unmuteBtn)
                          .height(30).padding({ left: 12, right: 12 }).borderRadius(15)
                          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control).backgroundColor(this.palette.primaryBg)
                          .onClick((): void => this.unmuteSession(sid));
                      }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                    }
                  }, (sid: string): string => sid);
                }
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }.alignItems(HorizontalAlign.Start).width('100%');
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
