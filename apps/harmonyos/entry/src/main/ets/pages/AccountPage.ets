// Account detail screen ported 1:1 from Kettu for iOS AccountView.swift:
// hero profile + "Change on kettu.sh", Plan limits card, Signed-in devices list with swipe-to-sign-out,
// and Delete account link.

import { showAppAlert } from '../state/AppAlert';
import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import {
  accountDisplayName, accountHasDistinctName, AccountLimitSummary, AccountProfile, AccountViewState,
  computeAccountLimits, displayHostOfOrigin, formatCertificateDate, formatClientKettuLine, formatClientLastSeen,
  initialAccountState, isComputerClient, isTabletClient, ListedClient,
} from '@yuyu/kit';
import { AccountAvatar, AccountLimitBar, AccountPill, SignInEndsSoonLine } from '../components/AccountParts';
import { HostIcon } from '../components/HostIcon';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { ACCOUNT_STATE_KEY, accountMessage, accountSession, openAccountManage, refreshAccount, signInAccount } from '../state/AccountState';
import { getAppVersionName } from '../state/AppVersion';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { backToMyComputers } from '../state/TeamState';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import {
  CompanyAccountPageView,
  formatInstanceTemplate,
  resolveCompanyAccountPageState,
  yuyuInstanceCopy,
} from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { minTouchRegion } from '../theme/TouchRegion';

/** Where the user stands with the company server in use, in the same words on every page. */
export function companyAccountView(
  state: InstanceViewSnapshot,
  account: AccountViewState,
  language: string,
): CompanyAccountPageView {
  const active = state.activeInstance;
  return resolveCompanyAccountPageState({
    serverName: active.name,
    loginHost: displayHostOfOrigin(active.oidcIssuer.length > 0 ? active.oidcIssuer : active.origin),
    hasCertAlert: state.certAlert !== null && state.certAlert.recordId === active.id,
    clientUpgradeRequired: state.policy.clientUpgradeRequired,
    policyBlocked: state.policy.policyBlocked,
    accountStatus: account.status,
    accountError: account.error,
    hasProfile: (account.reading?.account ?? null) !== null,
    minimumVersion: state.policy.minimumClientVersion,
    currentVersion: getAppVersionName(),
    accessTrouble: account.accessTrouble,
    sessionEndsAtMs: account.sessionEndsAt,
    lastConnectedAtMs: active.lastCheckedAtMs,
    nowMs: Date.now(),
    personalAllowed: state.personalAllowed,
  }, language);
}

/** What came of signing in again while the sign-in before still stands, or ''. */
export function companySignInAgainProblem(account: AccountViewState, zh: boolean): string {
  return account.status === 'signedIn' && account.error.length > 0 ? accountMessage(account, zh) : '';
}

@Component
export struct AccountPage {
  @StorageLink(ACCOUNT_STATE_KEY) @Watch('onAccountChange') account: AccountViewState = initialAccountState();
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onDismiss: () => void = () => {};
  onOpenVerifyCert: (origin: string, isReverify: boolean) => void = () => {};

  @State private clients: ListedClient[] | null = null;
  @State private failed: boolean = false;
  @State private refreshing: boolean = false;
  @State private nowMs: number = Date.now();
  @State private signingOutClientId: string = '';
  private alive: boolean = true;

  aboutToAppear(): void {
    this.alive = true;
    void this.refreshAll();
  }

  aboutToDisappear(): void {
    this.alive = false;
  }

  private isZh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private onAccountChange(): void {
    if (!this.isSelfHosted() && this.account.status !== 'signedIn') {
      this.onDismiss();
    }
  }

  private isSelfHosted(): boolean {
    return this.account.mode === 'self-hosted' || this.instanceState.policy.isPrivateInstance;
  }

  private instanceCopy(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.strings.language);
  }

  private companyAccountView(): CompanyAccountPageView {
    return companyAccountView(this.instanceState, this.account, this.strings.language);
  }

  private signInAtCompany(): void {
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    void signInAccount(ctx, this.isZh() ? 'zh-CN' : 'en', this.store.chosenDeviceName);
  }

  /** The page is trying again, as it was asked to. */
  private isRetrying(): boolean {
    return this.companyAccountView().primaryActionKind === 'retry' && this.account.busy;
  }

  private companyAccountDisplayName(): string {
    const profile = this.profile();
    const rawName = (profile?.name ?? '').trim();
    if (rawName.length > 0) {
      return rawName;
    }
    return this.instanceCopy().accountCompanyFallbackName;
  }

  private async refreshAll(): Promise<void> {
    if (this.isSelfHosted()) {
      this.nowMs = Date.now();
      await refreshAccount(this.isZh() ? 'zh-CN' : 'en');
      return;
    }
    await Promise.all([
      refreshAccount(this.isZh() ? 'zh-CN' : 'en'),
      this.loadClients(),
    ]);
  }

  private async loadClients(): Promise<void> {
    const result = await accountSession.clients();
    if (!this.alive) {
      return;
    }
    this.nowMs = Date.now();
    if (result !== null) {
      this.clients = result;
      this.failed = false;
    } else if (this.clients === null) {
      this.failed = true;
    }
  }

  private async signOutRemoteClient(client: ListedClient): Promise<void> {
    if (this.signingOutClientId.length > 0) return;
    this.signingOutClientId = client.id;
    if (this.clients !== null) {
      this.clients = this.clients.filter((item: ListedClient): boolean => item.id !== client.id);
    }
    const ok = await accountSession.signOutClient(client.id);
    this.signingOutClientId = '';
    if (!this.alive) {
      return;
    }
    if (!ok) {
      this.showSignOutDeviceError();
    }
    await this.loadClients();
    await refreshAccount(this.isZh() ? 'zh-CN' : 'en');
  }

  private confirmSignOutDevice(client: ListedClient): void {
    const copy = providersThemesStrings(this.strings.language);
    try {
      const accountId = this.profile()?.id;
      const instanceId = this.instanceState.activeId;
      const clientId = client.id;
      const current = (): ListedClient | undefined => this.clients?.find((item: ListedClient): boolean => item.id === clientId);
      showAppAlert(this.getUIContext(), {
        title: copy.accountSignOutDevice,
        message: copy.accountSignOutDeviceConfirm.replace('{name}', client.name),
        autoCancel: true,
        primaryButton: {
          value: copy.cancel,
          action: (): void => {},
        },
        secondaryButton: {
          value: copy.accountSignOutDevice,
          fontColor: this.palette.dangerStrong,
          action: (): void => {
            void this.signOutRemoteClient(client);
          },
        },
      }, (): boolean => this.alive && this.profile()?.id === accountId && this.instanceState.activeId === instanceId &&
        current() !== undefined,
        (): void => {
          const next = current();
          if (next !== undefined) this.confirmSignOutDevice(next);
        });
    } catch {
      // The device stays signed in until the dialog is confirmed.
    }
  }

  private confirmSwitchAccount(): void {
    const copy = providersThemesStrings(this.strings.language);
    const email = this.profile()?.email ?? '';
    try {
      const accountId = this.profile()?.id;
      const instanceId = this.instanceState.activeId;
      showAppAlert(this.getUIContext(), {
        title: copy.accountSwitchConfirmTitle,
        message: copy.accountSwitchConfirmBody.replace('{email}', email.length > 0 ? email : this.strings.accountTitle),
        autoCancel: true,
        primaryButton: {
          value: copy.cancel,
          action: (): void => {},
        },
        secondaryButton: {
          value: copy.accountSwitchAccount,
          fontColor: this.palette.control,
          action: (): void => {
            const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
            void accountSession.signOut().then((): Promise<void> => {
              return signInAccount(ctx, this.isZh() ? 'zh-CN' : 'en', this.store.chosenDeviceName);
            });
          },
        },
      }, (): boolean => this.alive && this.profile()?.id === accountId && this.instanceState.activeId === instanceId &&
        (this.profile()?.email ?? '') === email,
        (): void => this.confirmSwitchAccount());
    } catch {
      // Dialog unavailable.
    }
  }

  private showSignOutDeviceError(): void {
    try {
      this.getUIContext().showAlertDialog({
        title: this.strings.accountDeviceSignOutFailed,
        message: this.strings.accountDeviceSignOutFailedBody,
        autoCancel: true,
        confirm: {
          value: this.strings.actionDone,
          action: (): void => {},
        },
      });
    } catch {
      // Dialog unavailable; reload still restores accurate device list.
    }
  }

  private openManagePage(): void {
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    void openAccountManage(ctx, this.isZh()).catch((): void => {
      try {
        this.getUIContext().getPromptAction().showToast({
          message: this.isZh() ? '无法打开账号网页' : 'Could not open the account page',
        });
      } catch {
        // Ignore toast errors.
      }
    });
  }

  private thisDeviceBadge(): string {
    const rawType = (deviceInfo.deviceType ?? '').toLowerCase();
    if (rawType === 'tablet') {
      return this.strings.accountThisTablet;
    }
    if (rawType === 'phone') {
      return this.strings.accountThisPhone;
    }
    if (rawType === '2in1') {
      return this.strings.accountThisComputer;
    }
    return this.strings.accountThisDevice;
  }

  private limits(): AccountLimitSummary | null {
    return computeAccountLimits(this.account.reading?.plan, this.account.reading?.usage, this.isZh());
  }

  private profile(): AccountProfile | null {
    return this.account.reading?.account ?? null;
  }

  private clientSubtitle(client: ListedClient): string {
    const base = formatClientKettuLine(client, this.isZh());
    if (client.current) return base;
    const seen = formatClientLastSeen(client.lastUsedAt, this.nowMs, this.isZh());
    if (seen.length === 0) return base;
    return base.length > 0 ? `${base} · ${seen}` : seen;
  }

  @Builder
  private DeviceRowContent(client: ListedClient) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (isComputerClient(client)) {
          HostIcon({ platform: client.os, iconSize: 19, tint: this.palette.iconInk });
        } else if (client.kind === 'web') {
          YuyuIcon({ icon: 'globe', iconSize: 19, tint: this.palette.iconInk });
        } else if (isTabletClient(client)) {
          YuyuIcon({ icon: 'tablet', iconSize: 19, tint: this.palette.iconInk });
        } else {
          YuyuIcon({ icon: 'phone', iconSize: 19, tint: this.palette.iconInk });
        }
      }
      .width(24)
      .height(24);

      Column({ space: 2 }) {
        Text(client.name)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.clientSubtitle(client))
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (client.current) {
        AccountPill({
          label: this.thisDeviceBadge(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      } else {
        Button(providersThemesStrings(this.strings.language).accountSignOutDevice)
          .constraintSize({ minHeight: 36 })
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .responseRegion(minTouchRegion(36))
          .borderRadius(999)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .backgroundColor(this.palette.dangerTint)
          .enabled(this.signingOutClientId.length === 0)
          .onClick((): void => {
            this.confirmSignOutDevice(client);
          });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .backgroundColor(this.palette.card)
    .alignItems(VerticalAlign.Center);
  }

  build() {
    if (this.isSelfHosted()) {
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll() {
          Column({ space: 16 }) {
            if (this.companyAccountView().isSignedIn && this.profile() !== null) {
              Column({ space: 8 }) {
                AccountAvatar({
                  accountId: this.profile()?.id ?? '',
                  name: this.companyAccountDisplayName(),
                  url: '',
                  avatarSize: 72,
                });
                Text(this.companyAccountDisplayName())
                  .fontSize(scaledFont(20, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(
                  formatInstanceTemplate(
                    this.instanceCopy().accountCompanyHeaderSubtitle,
                    'server',
                    this.instanceState.activeInstance.name,
                  ),
                )
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .textAlign(TextAlign.Center)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                // On a line of its own, where no name is long enough to push it off the screen.
                if (this.profile()?.instanceAdmin === true) {
                  AccountPill({
                    label: this.instanceCopy().accountCompanyAdminBadge,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Center)
              .padding({ top: 10, bottom: 4 });
            } else {
              Column({ space: 10 }) {
                if (this.companyAccountView().tone === 'progress') {
                  TurnDots({
                    phase: 'fetch',
                    color: this.palette.ink3,
                    dotGridSize: 22,
                    reduceMotion: this.store.reduceMotion,
                  });
                } else {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({
                      icon: this.companyAccountView().tone === 'normal' ? 'shield-check' : 'alert',
                      iconSize: 22,
                      tint: this.companyAccountView().tone === 'danger'
                        ? this.palette.danger
                        : (this.companyAccountView().tone === 'warning' ? this.palette.warning : this.palette.ink2),
                    });
                  }
                  .width(46)
                  .height(46)
                  .borderRadius(14)
                  .backgroundColor(
                    this.companyAccountView().tone === 'danger'
                      ? this.palette.dangerTint
                      : (this.companyAccountView().tone === 'warning' ? this.palette.warningTint : this.palette.subtle),
                  );
                }

                Text(this.companyAccountView().title)
                  .fontSize(scaledFont(17.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink)
                  .textAlign(TextAlign.Center);

                Text(this.companyAccountView().body)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .lineHeight(scaledFont(20, this.store.textSizeIndex))
                  .fontColor(this.companyAccountView().tone === 'danger' ? this.palette.danger : this.palette.ink2)
                  .textAlign(TextAlign.Center);
              }
              .width('100%')
              .padding(18)
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .alignItems(HorizontalAlign.Center);
            }

            Column({ space: 0 }) {
              Row({ space: 10 }) {
                Text(this.instanceCopy().addressFieldLabel)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Text(displayHostOfOrigin(this.instanceState.activeInstance.origin))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .textAlign(TextAlign.End)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 });

              if (this.instanceState.activeInstance.certificate !== null) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
                Row({ space: 10 }) {
                  Text(
                    formatInstanceTemplate(
                      this.instanceCopy().serverCertCheckedPrefix,
                      'date',
                      formatCertificateDate(this.instanceState.activeInstance.certificate.trustedAtMs, this.isZh()),
                    ),
                  )
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 });
              }
            }
            .width('100%')
            .borderRadius(15)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });

            if (companySignInAgainProblem(this.account, this.isZh()).length > 0) {
              Text(companySignInAgainProblem(this.account, this.isZh()))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .textAlign(TextAlign.Center)
                .width('100%');
            }

            if ((this.companyAccountView().endsSoonText ?? '').length > 0) {
              SignInEndsSoonLine({
                text: this.companyAccountView().endsSoonText ?? '',
                action: this.instanceCopy().actionSignInNow,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onSignIn: (): void => this.signInAtCompany(),
              });
            }

            if (this.companyAccountView().primaryActionKind !== 'none') {
              YuyuButton({
                text: this.isRetrying()
                  ? this.instanceCopy().actionConnecting
                  : this.companyAccountView().primaryActionLabel,
                buttonStyle: this.companyAccountView().primaryActionKind === 'cancelSignIn' ? 'subtle' : 'primary',
                enabledState: !this.isRetrying(),
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  const kind = this.companyAccountView().primaryActionKind;
                  if (kind === 'cancelSignIn') {
                    accountSession.cancel();
                  } else if (kind === 'verifyCert') {
                    this.onOpenVerifyCert(this.instanceState.activeInstance.origin, true);
                  } else if (kind === 'signIn') {
                    this.signInAtCompany();
                  } else if (kind === 'retry') {
                    void this.refreshAll();
                  } else if (kind === 'leave') {
                    backToMyComputers();
                  }
                },
              });
            }

            if ((this.companyAccountView().signInAgainLabel ?? '').length > 0) {
              YuyuButton({
                text: this.companyAccountView().signInAgainLabel ?? '',
                buttonStyle: 'subtle',
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.signInAtCompany(),
              });
            }

            if (this.companyAccountView().showSignOutButton) {
              YuyuButton({
                text: this.instanceCopy().accountCompanySignOutAction,
                buttonStyle: 'danger',
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  void accountSession.confirmSignOut(async (): Promise<boolean> => true).catch((): void => {});
                },
              });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 6, bottom: 36 + this.bottomInset });
        }
        .width('100%')
        .height('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .layoutWeight(1)
      .width('100%')
      .onRefreshing((): void => {
        void this.refreshAll().finally((): void => {
          this.refreshing = false;
        });
      });
    } else {
    Refresh({ refreshing: $$this.refreshing }) {
      Column() {
      List() {
        // 1. Hero profile section (avatar, display name, email, Change on kettu.sh pill, footnote).
        if (this.profile() !== null) {
          ListItem() {
            Column({ space: 0 }) {
              AccountAvatar({
                accountId: this.profile()?.id ?? '',
                name: accountDisplayName(this.profile()),
                url: this.profile()?.avatarUrl ?? '',
                avatarSize: 76,
              });
              Text(accountDisplayName(this.profile()))
                .fontSize(scaledFont(21, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .margin({ top: 10 });
              if (accountHasDistinctName(this.profile())) {
                Text(this.profile()?.email ?? '')
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .margin({ top: 2 });
              }
              Row({ space: 5 }) {
                Text(this.strings.accountChangeOnWeb)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                YuyuIcon({ icon: 'external', iconSize: 13, tint: this.palette.ink2 });
              }
              .padding({ left: 14, right: 14, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .shadow({ radius: 6, color: this.isDark ? '#24000000' : '#0E000000', offsetY: 1 })
              .margin({ top: 12 })
              .responseRegion(minTouchRegion(36))
              .stateStyles({
                pressed: {
                  .backgroundColor(this.palette.hover)
                },
                normal: {
                  .backgroundColor(this.palette.card)
                },
              })
              .onClick((): void => {
                this.openManagePage();
              });
              Text(this.strings.accountProfileFootnote)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(18, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center)
                .padding({ left: 12, right: 12 })
                .margin({ top: 10 });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Center)
            .padding({ top: 10, bottom: 4 });
          }
        }

        if (this.account.reading?.plan !== null && this.account.reading?.plan !== undefined) {
          ListItem() {
            Column({ space: 0 }) {
              Row({ space: 8 }) {
                Text(this.isZh() ? '账号额度' : 'Account limits')
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Blank();
                AccountPill({
                  label: this.account.reading?.plan?.name ?? '',
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }
              .width('100%')
              .padding({ left: 6, right: 2, bottom: 8 })
              .alignItems(VerticalAlign.Center);

              if (this.limits() !== null) {
                Column({ space: 14 }) {
                  AccountLimitBar({
                    title: this.strings.accountDevicesLimit,
                    value: this.limits()!.devicesCount,
                    fraction: this.limits()!.devicesFraction,
                    tone: this.limits()!.devicesTone,
                    large: true,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                  AccountLimitBar({
                    title: this.strings.accountCloudStorageLimit,
                    value: this.limits()!.storageText,
                    fraction: this.limits()!.storageFraction,
                    tone: this.limits()!.storageTone,
                    large: true,
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
                .width('100%')
                .padding(14)
                .borderRadius(15)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
              }

              Text(this.strings.accountPlanFooter)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(18, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 6, right: 6, top: 8 });
            }
            .width('100%')
            .margin({ top: 20 });
          }
        }

        ListItem() {
          Text(this.strings.accountSignedInOn)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .padding({ left: 6, right: 6, bottom: 8 })
            .margin({ top: 22 });
        }

        ListItemGroup() {
          if (this.clients !== null) {
            ForEach(this.clients, (client: ListedClient) => {
              ListItem() {
                this.DeviceRowContent(client);
              }
            }, (client: ListedClient): string => `${client.id}:${client.current}:${client.lastUsedAt ?? 0}:${client.name}`);
          } else if (this.failed) {
            ListItem() {
              Row({ space: 12 }) {
                Text(this.strings.accountDevicesLoadFailed)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
                Text(this.strings.accountTryAgain)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .padding({ left: 8, right: 4, top: 4, bottom: 4 })
                  .onClick((): void => {
                    this.failed = false;
                    void this.loadClients();
                  });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 14, bottom: 14 })
              .backgroundColor(this.palette.card);
            }
          } else {
            ListItem() {
              Row() {
                TurnDots({
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  phase: 'fetch',
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .height(56)
              .justifyContent(FlexAlign.Center)
              .backgroundColor(this.palette.card);
            }
          }
        }
        .divider({
          strokeWidth: 0.5,
          color: this.palette.lineSubtle,
          startMargin: 50,
        })
        .borderRadius(15)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .clip(true);

        ListItem() {
          Text(this.strings.accountDevicesFooter)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(18, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .padding({ left: 6, right: 6, top: 8 });
        }

        // 4. Switch account + Delete account actions.
        ListItem() {
          Column({ space: 0 }) {
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'swap', iconSize: 19, tint: this.palette.control });
              }
              .width(24)
              .height(24);
              Text(providersThemesStrings(this.strings.language).accountSwitchAccount)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.control)
                .layoutWeight(1)
                .maxLines(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .borderRadius(15)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ bottom: 12 })
            .onClick((): void => {
              this.confirmSwitchAccount();
            });

            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'trash', iconSize: 19, tint: this.palette.dangerStrong });
              }
              .width(24)
              .height(24);
              Text(this.strings.accountDeleteAction)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .layoutWeight(1)
                .maxLines(1);
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .borderRadius(15)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .stateStyles({
              pressed: {
                .backgroundColor(this.palette.hover)
              },
              normal: {
                .backgroundColor(this.palette.card)
              },
            })
            .onClick((): void => {
              this.openManagePage();
            });

            Text(this.strings.accountDeleteFooter)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(18, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .padding({ left: 6, right: 6, top: 8 });
          }
          .width('100%')
          .margin({ top: 22 });
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 760 })
      .height('100%')
      .padding({ left: 16, right: 16, top: 6 })
      .contentEndOffset(36 + this.bottomInset)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Center)
      .backgroundColor(this.palette.desk);
    }
    .layoutWeight(1)
    .width('100%')
    .onRefreshing((): void => {
      void this.refreshAll().finally((): void => {
        this.refreshing = false;
      });
    });
    }
  }
}
