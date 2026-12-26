import { visibleInlineText } from '@yuyu/kit';
import type { SshVaultFullSnapshot } from '@yuyu/kit';
import { configEndpoint, SSH_SERVER_LIMIT, SshConfigImport } from '../state/SshConfigImport';
import type { SkippedSshServer } from '../state/SshConfigImport';
import type { SshVaultRpcCaller } from '../state/SshVaultProtocol';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { sshImportText } from '../yuyu/YuyuSshText';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct SshConfigImportSheet {
  @ObjectLink model: SshConfigImport;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage;
  @Prop textScaleIndex: number;
  @State query: string = '';
  rpc: SshVaultRpcCaller;
  onVault: (snapshot: SshVaultFullSnapshot) => void;
  onClose: () => void;
  private closed: boolean = false;

  aboutToDisappear(): void {
    if (!this.closed) this.model.dismiss();
  }

  private close(): void {
    // Cancel a pending check now. A reply can arrive during the closing animation.
    this.closed = true;
    this.model.dismiss();
    this.onClose();
  }

  private async run(retry: boolean): Promise<void> {
    const done = retry ? await this.model.retry(this.rpc, this.onVault) :
      await this.model.submit(this.rpc, this.onVault);
    if (done) this.onClose();
  }

  private failureText(): string {
    const copy = sshImportText(this.lang);
    if (!this.model.available) return copy.unavailable;
    if (this.model.phase === 'refreshFailed') return copy.refreshFailed;
    if (this.model.failure === 'ssh_missing') return copy.missing;
    if (this.model.failure === 'unreadable' || !this.model.failure) return copy.unreadable;
    return copy.unreadable + ' ' + visibleInlineText(this.model.failure);
  }

  private skipText(row: SkippedSshServer): string {
    const copy = sshImportText(this.lang);
    if (row.reason === 'existing') return copy.existing;
    if (row.reason === 'full') return copy.full.replace('{n}', String(SSH_SERVER_LIMIT));
    return copy.invalid;
  }

  @Builder
  private Results() {
    Text(sshImportText(this.lang).skipped)
      .fontSize(scaledFont(15, this.textScaleIndex)).fontColor(this.palette.ink2).width('100%')
    List({ space: 8 }) {
      ForEach(this.model.skipped, (row: SkippedSshServer) => {
        ListItem() {
          Column({ space: 4 }) {
            Text(visibleInlineText(row.alias))
              .fontSize(scaledFont(15, this.textScaleIndex)).fontColor(this.palette.ink)
            Text(this.skipText(row))
              .fontSize(scaledFont(13, this.textScaleIndex)).fontColor(this.palette.ink2)
          }
          .width('100%').alignItems(HorizontalAlign.Start)
          .padding(12).borderRadius(12).backgroundColor(this.palette.warningTint)
        }
      })
    }
    .layoutWeight(1).width('100%')
  }

  @Builder
  private Picks() {
    if (this.model.candidates.length > 0) {
      Row({ space: 8 }) {
        TextInput({ text: this.query, placeholder: providersThemesStrings(this.lang).search })
          .layoutWeight(1).height(40)
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint).backgroundColor(this.palette.desk)
          .onChange((value: string) => { this.query = value; })
        if (this.model.selectable(this.query).length > 0) {
          Button(this.model.selectable(this.query).every((i: number) => this.model.selected.includes(i))
            ? sshImportText(this.lang).deselect : sshImportText(this.lang).selectAll)
            .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .onClick(() => this.model.toggleAll(this.query))
        }
      }
      .width('100%')
    }
    List({ space: 6 }) {
      if (this.model.visible(this.query).length === 0) {
        ListItem() {
          Text(this.model.candidates.length === 0 ? sshImportText(this.lang).empty : sshImportText(this.lang).noMatches)
            .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2).padding(12)
        }
      }
      ForEach(this.model.visible(this.query), (i: number) => {
        ListItem() {
          Row({ space: 10 }) {
            Column({ space: 4 }) {
              Text(visibleInlineText(this.model.candidates[i].alias))
                .fontSize(scaledFont(15, this.textScaleIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
              Text(visibleInlineText(configEndpoint(this.model.candidates[i])))
                .fontSize(scaledFont(13, this.textScaleIndex)).fontColor(this.palette.ink2)
              if (this.model.candidates[i].jumpAlias) {
                Text(sshImportText(this.lang).via.replace('{jump}', visibleInlineText(this.model.candidates[i].jumpAlias ?? '')))
                  .fontSize(scaledFont(13, this.textScaleIndex)).fontColor(this.palette.ink2)
              }
              if (this.model.candidates[i].gitOnly) {
                Text(sshImportText(this.lang).gitOnly)
                  .fontSize(scaledFont(12, this.textScaleIndex)).fontColor(this.palette.ink2)
              }
            }
            .layoutWeight(1).alignItems(HorizontalAlign.Start)
            if (this.model.added(i)) {
              Text(sshImportText(this.lang).added)
                .fontSize(scaledFont(12, this.textScaleIndex)).fontColor(this.palette.ink2)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 }).borderRadius(8)
                .backgroundColor(this.palette.desk)
            } else if (this.model.selected.includes(i)) {
              YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.primaryInk })
            }
          }
          .width('100%').padding(12).borderRadius(12)
          .backgroundColor(this.model.selected.includes(i) ? this.palette.primaryBg : this.palette.card)
          .border({ width: 0.5, color: this.model.selected.includes(i) ? this.palette.control : this.palette.line })
          .accessibilityGroup(true).accessibilitySelected(this.model.selected.includes(i))
          .enabled(!this.model.added(i))
          .onClick(() => this.model.toggle(i))
        }
      }, (i: number) => String(i))
      if (this.model.nonAsciiHosts.length > 0) {
        ListItem() {
          Column({ space: 6 }) {
            Text(sshImportText(this.lang).nonAscii)
              .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2)
            Text(visibleInlineText(this.model.nonAsciiHosts.join(', ')))
              .fontSize(scaledFont(13, this.textScaleIndex)).fontColor(this.palette.ink)
          }
          .alignItems(HorizontalAlign.Start).width('100%').padding(12)
          .borderRadius(12).backgroundColor(this.palette.desk)
        }
      }
    }
    .layoutWeight(1).width('100%')
    if (this.model.candidates.length > 0) {
      Button(sshImportText(this.lang).importCount.replace('{n}', String(this.model.selected.length)))
        .width('100%').height(44).borderRadius(12)
        .fontSize(scaledFont(15, this.textScaleIndex)).fontColor(this.palette.primaryInk)
        .backgroundColor(this.palette.primaryBg)
        .enabled(this.model.selected.length > 0)
        .onClick(() => { void this.run(false); })
    }
  }

  build() {
    Column({ space: 14 }) {
      Row({ space: 10 }) {
        Text(sshImportText(this.lang).title)
          .layoutWeight(1).fontSize(scaledFont(17, this.textScaleIndex))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
        Button(providersThemesStrings(this.lang).close)
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2)
          .backgroundColor(this.palette.desk)
          .onClick(() => this.close())
      }
      .width('100%')
      if (this.model.uncertain) {
        Text(sshImportText(this.lang).uncertain)
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink)
          .padding(12).width('100%').borderRadius(12).backgroundColor(this.palette.warningTint)
      }
      if (this.model.phase === 'offline') {
        Text(providersThemesStrings(this.lang).offlineHint)
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2)
      } else if (this.model.phase === 'failed' || this.model.phase === 'refreshFailed') {
        Text(this.failureText())
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2)
        if (this.model.available) {
          Button(providersThemesStrings(this.lang).retry)
            .fontColor(this.palette.primaryInk).backgroundColor(this.palette.primaryBg)
            .onClick(() => { void this.run(true); })
        }
      } else if (this.model.phase !== 'ready') {
        Text(this.model.busy() ? sshImportText(this.lang).importing : providersThemesStrings(this.lang).loading)
          .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink2)
      } else if (this.model.skipped.length > 0) {
        this.Results()
      } else {
        this.Picks()
      }
    }
    .width('100%').height('100%').padding(16).backgroundColor(this.palette.card)
  }
}
