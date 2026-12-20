// Host Settings -> Artifacts (Page Permissions) matching Kettu for iOS PagePermissionsPage:
// Lists `artifacts.consents()`, reloads on `artifacts.consentsChanged`, and revokes via `artifacts.revokeConsent`.

import type { ArtifactConsent } from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { artifactCopy } from '../theme/ArtifactStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct HostArtifactsPermissionsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private consents: ArtifactConsent[] = [];
  @State private revokingId: string = '';
  private unsub: HostEventUnsubscribe | null = null;
  onBack: () => void = () => {};

  aboutToAppear(): void {
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId === this.hostId && ev.type === 'artifacts.consentsChanged') {
        void this.reload();
      }
    });
    void this.reload();
  }

  aboutToDisappear(): void {
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  private copy() {
    return artifactCopy(this.language);
  }

  async reload(): Promise<void> {
    this.loading = true;
    try {
      this.consents = await this.store.listArtifactConsents(this.hostId);
    } catch {
      this.consents = [];
    } finally {
      this.loading = false;
    }
  }

  private async revoke(consent: ArtifactConsent): Promise<void> {
    if (this.revokingId.length > 0) return;
    this.revokingId = consent.artifactId;
    try {
      await this.store.revokeArtifactConsent(this.hostId, consent.artifactId);
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.revokingId = '';
    }
  }

  private capsSummary(consent: ArtifactConsent): string {
    const parts: string[] = [];
    for (let i = 0; i < consent.capabilities.length; i++) {
      const cap = consent.capabilities[i];
      if (cap === 'files') parts.push(this.copy().readFilesCap);
      else if (cap === 'sample') parts.push(consent.agent ? `${this.copy().askAgentCap} (${consent.agent})` : this.copy().askAgentCap);
      else parts.push(cap);
    }
    return parts.join(' · ');
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Row() { YuyuIcon({ icon: 'back', iconSize: 18, tint: this.palette.ink }); }
          .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center).onClick((): void => this.onBack());
        Text(this.copy().pagePermissions)
          .fontSize(scaledFont(17, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
      }.width('100%').padding({ left: 14, right: 14, top: 14, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.consents.length === 0) {
        Column({ space: 8 }) {
          YuyuIcon({ icon: 'artifacts', iconSize: 28, tint: this.palette.faint });
          Text(this.copy().noPagePermissions).fontSize(15).fontWeight(600).fontColor(this.palette.ink);
          Text(this.copy().noPagePermissionsHint).fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
        }.layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.consents, (c: ArtifactConsent) => {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: this.palette.control });
                Column({ space: 2 }) {
                  Text(c.title).fontSize(14.5).fontWeight(600).fontColor(this.palette.ink).maxLines(1);
                  Text(`${this.capsSummary(c)}${c.project.length > 0 ? ' · ' + c.project.split(/[\\/]/).pop() : ''}`)
                    .fontSize(12).fontColor(this.palette.ink3).maxLines(2);
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                Button(this.copy().revoke)
                  .height(30).fontSize(12.5).fontColor(this.palette.danger)
                  .backgroundColor(this.palette.dangerTint).borderRadius(10)
                  .enabled(this.revokingId.length === 0)
                  .onClick((): void => { void this.revoke(c); });
              }
              .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.subtle)
              .alignItems(VerticalAlign.Center);
            }, (c: ArtifactConsent): string => c.artifactId);
          }.padding({ left: 16, right: 16, top: 16, bottom: 16 + this.bottomInset });
        }.layoutWeight(1).width('100%');
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.app);
  }
}
