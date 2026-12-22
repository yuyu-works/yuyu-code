// Takes the app's place while no server may be used: the saved servers could not be read, or the company's settings
// for this device ask for its own server, ran out, or need something this version does not have.

import { displayHostOfOrigin, OFFICIAL_INSTANCE_ID, SavedInstanceRecord } from '@yuyu/kit';
import { showAppToast } from '../components/ToastOverlay';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import type { AppStore } from '../state/AppStore';
import { getAppVersionName } from '../state/AppVersion';
import {
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  InstanceGate,
  instanceStore,
  InstanceViewSnapshot,
  managedServerName,
} from '../state/InstanceStore';
import { readManagedDevicePolicy } from '../state/ManagedPolicySource';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

@Component
export struct InstanceGatePage {
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @ObjectLink store: AppStore;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  /** Opens the page that checks a server. Without an address, the user enters one there. */
  onOpenServer: (origin: string) => void = () => {};

  aboutToAppear(): void {
    if (this.hasCompanyAddress()) {
      // The page above is still being built, and must not be told to change meanwhile.
      setTimeout((): void => this.onOpenServer(this.instanceState.managedOrigin), 0);
    }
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

  /** The company named the server, so there is nothing to pick or to type. */
  private hasCompanyAddress(): boolean {
    return this.instanceState.gate === 'managed_server' && this.instanceState.managedOrigin.length > 0;
  }

  private picksServer(): boolean {
    return this.instanceState.gate === 'recovery' ||
      (this.instanceState.gate === 'managed_server' && !this.hasCompanyAddress());
  }

  private title(): string {
    const c = this.copy();
    switch (this.instanceState.gate) {
      case 'recovery':
        return c.gateChooseTitle;
      case 'managed_server':
        return c.gateCompanyTitle;
      case 'managed_expired':
        return c.gateExpiredTitle;
      case 'managed_capability':
        return c.problemMissingFeatureTitle;
      case 'managed_version':
        return c.problemUpgradeTitle;
      default:
        return c.gateUnreadableTitle;
    }
  }

  private body(): string {
    const c = this.copy();
    switch (this.instanceState.gate) {
      case 'recovery':
        return c.gateChooseBody;
      case 'managed_server':
        return this.hasCompanyAddress() ? c.gateCompanyFilledIn : c.gateCompanyAddBody;
      case 'managed_expired':
        return c.gateExpiredBody;
      case 'managed_capability':
        return c.problemUpgradeCompanyManaged;
      case 'managed_version': {
        const text = formatInstanceTemplate(
          c.gateVersionBody, 'minimum', this.instanceState.policy.minimumClientVersion,
        );
        return `${formatInstanceTemplate(text, 'current', getAppVersionName())}\n${c.problemUpgradeCompanyManaged}`;
      }
      default:
        return c.gateUnreadableBody;
    }
  }

  private savedServers(): SavedInstanceRecord[] {
    return this.instanceState.instances.filter((record: SavedInstanceRecord): boolean =>
      record.id === OFFICIAL_INSTANCE_ID ? this.instanceState.personalAllowed : true);
  }

  private checkAgain(): void {
    const before: InstanceGate = this.instanceState.gate;
    instanceStore.recheckManagedPolicy(readManagedDevicePolicy());
    if (instanceStore.gate() === before) {
      showAppToast(this.title());
    }
  }

  @Builder
  private ServerRow(icon: string, name: string, note: string, onTap: () => void) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: icon, iconSize: 19, tint: this.palette().control });
      }
      .width(40)
      .height(40)
      .borderRadius(11)
      .backgroundColor(this.palette().controlTint)
      .accessibilityLevel('no');

      Column({ space: 2 }) {
        Text(name)
          .fontSize(this.ts(16))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (note.length > 0) {
          Text(note)
            .fontSize(this.ts(13))
            .fontColor(this.palette().ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette().ink3 });
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line })
    .accessibilityGroup(true)
    .onClick((): void => onTap());
  }

  @Builder
  private ServerChoice() {
    Column({ space: 10 }) {
      ForEach(this.savedServers(), (record: SavedInstanceRecord) => {
        this.ServerRow(
          record.id === OFFICIAL_INSTANCE_ID ? 'globe' : 'shield-check',
          record.id === OFFICIAL_INSTANCE_ID ? this.copy().serverOfficialName : record.name,
          record.id === OFFICIAL_INSTANCE_ID ? this.copy().serverOfficialSubtitle : displayHostOfOrigin(record.origin),
          (): void => {
            instanceStore.switchInstance(record.id);
          },
        );
      }, (record: SavedInstanceRecord): string => `${record.id}:${record.name}:${this.strings.language}`);

      this.ServerRow('plus', this.copy().serverAddCompanyAction, '', (): void => this.onOpenServer(''));
    }
    .width('100%');

    if (this.instanceState.gate === 'recovery') {
      Text(this.copy().gateChooseHint)
        .fontSize(this.ts(12.5))
        .lineHeight(this.ts(18))
        .fontColor(this.palette().ink3)
        .textAlign(TextAlign.Center)
        .width('100%');
    }
  }

  build() {
    Scroll() {
      Column({ space: 18 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.instanceState.gate === 'managed_server' ? 'shield-check' : 'alert',
            iconSize: 26,
            tint: this.instanceState.gate === 'managed_server' ? this.palette().control : this.palette().warning,
          });
        }
        .width(56)
        .height(56)
        .borderRadius(16)
        .backgroundColor(
          this.instanceState.gate === 'managed_server' ? this.palette().controlTint : this.palette().warningTint,
        )
        .accessibilityLevel('no');

        Column({ space: 8 }) {
          Text(this.title())
            .fontSize(this.ts(21))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette().ink)
            .textAlign(TextAlign.Center);
          Text(this.body())
            .fontSize(this.ts(14.5))
            .lineHeight(this.ts(21))
            .fontColor(this.palette().ink2)
            .textAlign(TextAlign.Center);
        }
        .width('100%');

        if (this.picksServer()) {
          this.ServerChoice();
        } else if (this.hasCompanyAddress()) {
          this.ServerRow(
            'shield-check',
            managedServerName(this.instanceState),
            displayHostOfOrigin(this.instanceState.managedOrigin),
            (): void => this.onOpenServer(this.instanceState.managedOrigin),
          );
        } else {
          YuyuButton({
            text: this.copy().actionCheckAgain,
            buttonStyle: 'primary',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.checkAgain(),
          });
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 460 })
      .padding({ left: 20, right: 20, top: 56 + this.topInset, bottom: 36 + this.bottomInset });
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .backgroundColor(this.palette().desk);
  }
}
