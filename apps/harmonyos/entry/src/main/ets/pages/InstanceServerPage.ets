// Server switcher & management page for multi-instance servers.
// Uses the protected built-in palette. Switching never shows an ephemeral toast; status lives on
// each server's second line instead of badge clutter. Removal confirmation states clear impact.

import { showAppAlert } from '../state/AppAlert';
import {
  AccountViewState,
  formatCertificateDate,
  initialAccountState,
  OFFICIAL_INSTANCE_ID,
  SavedInstanceRecord,
  TeamDeskState,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY, HOST_NETWORK_KEY } from '../entryability/EntryAbility';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import {
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  instanceStore,
  InstanceViewSnapshot,
  managedServerName,
} from '../state/InstanceStore';
import { showComputers, TEAM_STATE_KEY } from '../state/TeamState';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import {
  CompanyServerStatusDisplay,
  formatInstanceTemplate,
  resolveCompanyServerStatus,
  yuyuInstanceCopy,
} from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { teamCountOn } from '../yuyu/YuyuTeamViewText';

@Component
export struct InstanceServerPage {
  private closed: boolean = false;
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_NETWORK_KEY) hostNetwork: string = '';
  @ObjectLink store: AppStore;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onOpenAddServer: () => void = () => {};
  onOpenVerifyCert: (origin: string, isReverify: boolean) => void = () => {};
  onSwitched: () => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  private palette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  private copy(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.strings.language);
  }

  private ts(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private companyInstances(): SavedInstanceRecord[] {
    const out: SavedInstanceRecord[] = [];
    for (let i = 0; i < this.instanceState.instances.length; i++) {
      if (this.instanceState.instances[i].id !== OFFICIAL_INSTANCE_ID) {
        out.push(this.instanceState.instances[i]);
      }
    }
    return out;
  }

  private hasCertAlertFor(record: SavedInstanceRecord): boolean {
    const alert = this.instanceState.certAlert;
    return alert !== null && alert.recordId === record.id;
  }

  private statusFor(record: SavedInstanceRecord): CompanyServerStatusDisplay {
    const policy = instanceStore.policyForInstance(record);
    return resolveCompanyServerStatus({
      hasCertAlert: this.hasCertAlertFor(record),
      clientUpgradeRequired: policy.clientUpgradeRequired,
      policyBlocked: policy.policyBlocked,
      deviceOffline: this.hostNetwork.length === 0,
      serverReachability: record.id === this.instanceState.activeId ? this.instanceState.serverReachability : 'unknown',
      isActive: record.id === this.instanceState.activeId,
      accountStatus: this.account.status,
      accountError: this.account.error,
      accessTrouble: this.account.accessTrouble,
      lastConnectedAtMs: record.lastCheckedAtMs,
      nowMs: Date.now(),
      teamCount: teamCountOn(this.teamState, record.id),
      teamsAnswer: this.teamState?.answer,
    }, this.strings.language);
  }

  private handleSelect(record: SavedInstanceRecord): void {
    if (this.hasCertAlertFor(record)) {
      this.onOpenVerifyCert(record.origin, true);
      return;
    }
    if (record.id === this.instanceState.activeId) {
      return;
    }
    const result = instanceStore.switchInstance(record.id);
    if (!result.ok) {
      return;
    }
    // No ephemeral "Switched" toast; header and list selection show the active server.
    this.onSwitched();
  }

  private confirmRemove(record: SavedInstanceRecord): void {
    const c = this.copy();
    try {
      const id = record.id;
      const current = (): SavedInstanceRecord | undefined => this.companyInstances().find((item: SavedInstanceRecord): boolean => item.id === id);
      showAppAlert(this.getUIContext(), {
        title: formatInstanceTemplate(c.serverRemoveDialogTitle, 'server', record.name),
        message: c.serverRemoveDialogMessage,
        autoCancel: true,
        primaryButton: {
          value: c.serverCancel,
          action: (): void => {},
        },
        secondaryButton: {
          value: c.serverRemoveConfirm,
          fontColor: this.palette().danger,
          action: (): void => {
            void instanceStore.removeCompanyServer(id);
          },
        },
      }, (): boolean => !this.closed && !this.instanceState.managedLocked && current() !== undefined,
        (): void => {
          const next = current();
          if (next !== undefined) this.confirmRemove(next);
        });
    } catch {
      // Never remove a server if the confirmation dialog could not be presented.
    }
  }

  @Builder
  private OfficialCard() {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'globe', iconSize: 19, tint: this.palette().control });
      }
      .width(40)
      .height(40)
      .borderRadius(11)
      .backgroundColor(this.palette().controlTint)
      .accessibilityLevel('no');

      Column({ space: 2 }) {
        Text(this.copy().serverOfficialName)
          .fontSize(this.ts(16))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(
          this.instanceState.personalAllowed
            ? this.copy().serverOfficialSubtitle
            : formatInstanceTemplate(
              this.copy().serverManagedOnlyHint, 'server', managedServerName(this.instanceState),
            ),
        )
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink3)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.instanceState.activeId === OFFICIAL_INSTANCE_ID) {
        YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette().control });
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(
      this.instanceState.activeId === OFFICIAL_INSTANCE_ID ? this.palette().selected : this.palette().card,
    )
    .border({
      width: this.instanceState.activeId === OFFICIAL_INSTANCE_ID ? 1 : 0.5,
      color: this.instanceState.activeId === OFFICIAL_INSTANCE_ID ? this.palette().control : this.palette().line,
    })
    .opacity(this.instanceState.personalAllowed ? 1 : 0.5)
    .accessibilityGroup(true)
    .onClick((): void => {
      if (!this.instanceState.personalAllowed) {
        return;
      }
      const official = this.instanceState.instances.find(
        (item: SavedInstanceRecord): boolean => item.id === OFFICIAL_INSTANCE_ID,
      );
      if (official !== undefined) {
        showComputers();
        this.handleSelect(official);
      }
    });
  }

  @Builder
  private CompanyCard(record: SavedInstanceRecord) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.statusFor(record).icon,
            iconSize: 19,
            tint: this.statusFor(record).isAlert ? this.palette().danger : this.palette().ink,
          });
        }
        .width(40)
        .height(40)
        .borderRadius(11)
        .backgroundColor(this.statusFor(record).isAlert ? this.palette().dangerTint : this.palette().subtle)
        .accessibilityLevel('no');

        Column({ space: 2 }) {
          Text(record.name)
            .fontSize(this.ts(16))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          Text(this.statusFor(record).text)
            .fontSize(this.ts(13))
            .fontColor(this.statusFor(record).isAlert ? this.palette().danger : this.palette().ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          if (record.certificate !== null) {
            Text(
              formatInstanceTemplate(
                this.copy().serverCertCheckedPrefix,
                'date',
                formatCertificateDate(record.certificate.trustedAtMs, this.strings.language === 'zh-CN'),
              ),
            )
              .fontSize(this.ts(12))
              .fontColor(this.palette().ink3);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (record.id === this.instanceState.activeId) {
          YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette().control });
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .onClick((): void => {
        this.handleSelect(record);
      });

      Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

      // Two lines rather than a clipped label where the text is large or the screen narrow.
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'shield', iconSize: 13.5, tint: this.palette().ink2 });
            Text(this.copy().serverVerifyCertAction)
              .fontSize(this.ts(13))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().ink);
          }
        }
        .height(36)
        .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
        .padding({ left: 10, right: 10 })
        .borderRadius(9)
        .backgroundColor(this.palette().subtle)
        .onClick((): void => {
          this.onOpenVerifyCert(record.origin, true);
        });

        if (record.id === this.instanceState.leavingId) {
          TurnDots({
            phase: 'fetch',
            color: this.palette().ink3,
            dotGridSize: 16,
            reduceMotion: this.store.reduceMotion,
          })
            .margin({ left: 10, right: 10 });
        } else if (!this.instanceState.managedLocked) {
          Button({ type: ButtonType.Normal }) {
            Text(this.copy().serverRemoveAction)
              .fontSize(this.ts(13))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().danger);
          }
          .height(36)
          .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
          .padding({ left: 10, right: 10 })
          .borderRadius(9)
          .backgroundColor(Color.Transparent)
          .onClick((): void => {
            this.confirmRemove(record);
          });
        }
      }
      .width('100%');
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(
      record.id === this.instanceState.activeId ? this.palette().selected : this.palette().card,
    )
    .border({
      width: this.hasCertAlertFor(record) ? 1.5 : (record.id === this.instanceState.activeId ? 1 : 0.5),
      color: this.hasCertAlertFor(record)
        ? this.palette().dangerBorder
        : (record.id === this.instanceState.activeId ? this.palette().control : this.palette().line),
    });
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        if (this.instanceState.managedLocked) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'lock', iconSize: 16, tint: this.palette().control });
            Text(this.copy().errorManagedLock)
              .fontSize(this.ts(13))
              .lineHeight(this.ts(18.5))
              .fontColor(this.palette().ink)
              .layoutWeight(1);
          }
          .width('100%')
          .padding(12)
          .borderRadius(12)
          .backgroundColor(this.palette().controlTint)
          .border({ width: 0.5, color: this.palette().control });
        }

        this.OfficialCard();

        Column({ space: 8 }) {
          Text(this.copy().teamsGroupTitle)
            .fontSize(this.ts(13))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().ink3)
            .width('100%')
            .padding({ left: 4, right: 4 });

          if (this.companyInstances().length === 0) {
            Column({ space: 10 }) {
              Text(this.copy().serverEmptyCompanyTitle)
                .fontSize(this.ts(15.5))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette().ink)
                .textAlign(TextAlign.Center);

              Text(this.copy().serverEmptyCompanyBody)
                .fontSize(this.ts(13.5))
                .lineHeight(this.ts(19.5))
                .fontColor(this.palette().ink3)
                .textAlign(TextAlign.Center);

              YuyuButton({
                text: this.copy().serverAddCompanyAction,
                icon: 'plus',
                buttonStyle: 'primary',
                palette: this.palette(),
                textSizeIndex: this.store.textSizeIndex,
                enabledState: !this.instanceState.managedLocked,
                onTap: (): void => this.onOpenAddServer(),
              })
                .margin({ top: 4 });
            }
            .width('100%')
            .padding(18)
            .borderRadius(16)
            .backgroundColor(this.palette().card)
            .border({ width: 0.5, color: this.palette().line })
            .alignItems(HorizontalAlign.Center);
          } else {
            Column({ space: 10 }) {
              ForEach(this.companyInstances(), (record: SavedInstanceRecord) => {
                this.CompanyCard(record);
              }, (record: SavedInstanceRecord): string =>
                `${record.id}:${record.name}:${record.lastCheckedAtMs}:${this.instanceState.activeId}:${this.instanceState.rev}`);
            }
            .width('100%');

            YuyuButton({
              text: this.copy().serverAddCompanyAction,
              icon: 'plus',
              buttonStyle: 'primary',
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              enabledState: !this.instanceState.managedLocked,
              onTap: (): void => this.onOpenAddServer(),
            })
              .margin({ top: 4 });
          }

          if (this.instanceState.managedLocked) {
            Text(
              formatInstanceTemplate(this.copy().serverManagedAddHint, 'server', managedServerName(this.instanceState)),
            )
              .fontSize(this.ts(12.5))
              .lineHeight(this.ts(18))
              .fontColor(this.palette().ink3)
              .textAlign(TextAlign.Center)
              .width('100%');
          }
        }
        .width('100%');
      }
      .width('100%')
      .constraintSize({ maxWidth: 620 })
      .padding({ left: 16, right: 16, top: 14, bottom: 36 + this.bottomInset })
      .enabled(this.instanceState.leavingId.length === 0);
    }
    .layoutWeight(1)
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }
}
