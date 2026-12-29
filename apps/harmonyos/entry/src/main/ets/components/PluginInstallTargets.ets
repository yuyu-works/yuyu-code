import type { InspectedServerTarget } from '@yuyu/kit';
import { marketControls } from '../yuyu/YuyuMarketText';
import { canChooseTarget, canRetryTarget } from '../state/MarketTargets';
import type { PluginTarget } from '../state/PluginInstallBatch';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';

@Component
export struct PluginInstallTargets {
  @Prop servers: InspectedServerTarget[] = [];
  @Prop incompleteServers: boolean = false;
  @Prop targets: PluginTarget[] = [];
  @Prop replaces: string = '';
  @Prop multiple: boolean = false;
  onRetry: (id: string) => void = () => {};
  @Prop busy: boolean = false;
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop textSizeIndex: number = 2;
  onToggle: (id: string) => void = () => {};

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.language);
  }

  private statusText(status: string): string {
    const ms = this.ms();
    switch (status) {
      case 'installed':
      case 'done': return ms.actionInstalled;
      case 'unreadable': return marketControls(this.language).installReadFailed;
      case 'unavailable': return marketControls(this.language).installUnavailable;
      case 'stopped': return marketControls(this.language).installStopped;
      case 'unconfirmed': return marketControls(this.language).installUnconfirmed;
      case 'checking': return ms.actionInstalling;
      case 'changed': return marketControls(this.language).installDifferent;
      case 'blocked': return ms.installSheetPluginBlocked;
      case 'replaces': return marketControls(this.language).installReplacement;
      case 'offline': return marketControls(this.language).installOffline;
      case 'denied': return marketControls(this.language).installDenied;
      default: return this.multiple ? marketControls(this.language).installItemFailed :
        marketControls(this.language).installFailed;
    }
  }

  build() {
    Column({ space: 10 }) {
      ForEach(this.servers, (server: InspectedServerTarget) => {
        Column({ space: 3 }) {
          Text('MCP · ' + server.name)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text((server.command ? marketControls(this.language).serverRuns :
            marketControls(this.language).serverConnects) + ' · ' + server.target)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }.width('100%').alignItems(HorizontalAlign.Start);
      }, (server: InspectedServerTarget, index: number): string => JSON.stringify([index, server]));
      if (this.incompleteServers) {
        Text(marketControls(this.language).incompleteServers)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.warning);
      }
      Text(marketControls(this.language).installComputers)
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      ForEach(this.targets, (target: PluginTarget, index: number) => {
        Row({ space: 10 }) {
          Column({ space: 4 }) {
            Text(target.name)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink);
            if (index === 0 && this.replaces && target.status !== 'done') {
              Text(target.installedVersion ? this.ms().installSheetPluginReplaces.replace('{version}', target.installedVersion)
                : marketControls(this.language).replacePlugin)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.warning);
            }
            if (target.status.length > 0) {
              Text(this.statusText(target.status))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(target.status === 'done' ? this.palette.success :
                  target.status === 'checking' || target.status === 'installed' || target.status === 'stopped' ?
                    this.palette.ink2 : this.palette.danger);
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          if (this.multiple && canRetryTarget(target)) {
            Button((target.status === 'unconfirmed' || target.status === 'unreadable' ?
              marketControls(this.language).checkComputer : marketControls(this.language).retryComputer)
              .replace('{host}', target.name))
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.control).backgroundColor(this.palette.subtle)
              .constraintSize({ maxWidth: '43%' })
              .enabled(!this.busy)
              .onClick((): void => this.onRetry(target.id));
          }
          Checkbox()
            .select(target.selected)
            .enabled(!this.busy && (this.multiple ? canChooseTarget(target) :
              target.status !== 'done' && target.status !== 'offline' && target.status !== 'unconfirmed' &&
              (index > 0 || this.replaces.length > 0)))
            .selectedColor(this.palette.control)
            .accessibilityText(target.name)
            .onChange((checked: boolean): void => {
              if (checked !== target.selected) this.onToggle(target.id);
            });
        }.width('100%');
      }, (target: PluginTarget): string => JSON.stringify([target.id, target.selected, target.status, target.name, target.installedVersion, this.busy, this.language]));
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card);
  }
}
