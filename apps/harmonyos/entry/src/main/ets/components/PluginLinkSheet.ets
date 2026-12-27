import { pasteboard } from '@kit.BasicServicesKit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import type { PluginLinkResult, PluginLinkTarget, PluginViewBadge, PluginViewField, PluginViewTone } from '../state/PluginPanelProtocol';
import { pluginLinkError, pluginLinkText } from '../yuyu/YuyuPluginLinkText';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { showAppToast } from './ToastOverlay';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct PluginLinkSheet {
  @Prop target: PluginLinkTarget;
  @Prop result: PluginLinkResult;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onClose: () => void = () => {};
  onRetry: () => void = () => {};

  private async copyLink(): Promise<void> {
    const words = pluginLinkText(this.language);
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.target.url);
      await pasteboard.getSystemPasteboard().setData(data);
      showAppToast(words.copied);
    } catch {
      showAppToast(words.copyFailed, '', undefined, 'alert');
    }
  }

  private badgeColor(tone: PluginViewTone): string {
    if (tone === 'info') return this.palette.control;
    if (tone === 'success') return this.palette.success;
    if (tone === 'warning') return this.palette.warning;
    if (tone === 'danger') return this.palette.danger;
    return this.palette.ink2;
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Text(this.target.title).fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        Button() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 });
        }.width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .onClick((): void => this.onClose());
      }.width('100%');
      Divider().color(this.palette.lineSubtle);
      Scroll() {
        Column({ space: 12 }) {
          if (this.result.card) {
            Text(this.result.card.title).fontSize(19).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.result.card.badges.length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.result.card.badges, (badge: PluginViewBadge) => {
                  Text(badge.text).fontSize(13).fontColor(this.badgeColor(badge.tone))
                    .backgroundColor(this.palette.subtle).borderRadius(8).padding(5).margin({ right: 4 });
                }, (badge: PluginViewBadge, i: number): string => JSON.stringify([i, badge.text, badge.tone]));
              }
            }
            if (this.result.card.subtitle) {
              Text(this.result.card.subtitle).fontSize(14).fontColor(this.palette.ink2)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (this.result.card.body) {
              Text(this.result.card.body).fontSize(15).fontColor(this.palette.ink);
            }
            ForEach(this.result.card.fields, (field: PluginViewField) => {
              Row({ space: 10 }) {
                Text(field.label).fontSize(14).fontColor(this.palette.ink3).layoutWeight(1);
                Text(field.value).fontSize(14).fontColor(this.palette.ink).layoutWeight(2);
              }.width('100%').alignItems(VerticalAlign.Top);
            }, (field: PluginViewField, i: number): string => JSON.stringify([i, field.label, field.value]));
          } else if (this.result.error) {
            Text(pluginLinkError(this.language, this.result.error)).fontSize(15).fontColor(this.palette.ink2);
            if (this.result.error !== 'unknown_method') {
              Button(pluginLinkText(this.language).retry)
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => this.onRetry());
            }
          } else {
            Text(pluginLinkText(this.language).loading).fontSize(15).fontColor(this.palette.ink2);
          }
          Text(this.target.url).fontSize(13).fontColor(this.palette.ink3).wordBreak(WordBreak.BREAK_ALL);
        }.width('100%').alignItems(HorizontalAlign.Start);
      }.layoutWeight(1).align(Alignment.Top).width('100%');
      Row({ space: 8 }) {
        Button(pluginLinkText(this.language).copy).layoutWeight(1).fontSize(14).fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint).borderRadius(12).onClick((): void => { void this.copyLink(); });
        Button(pluginLinkText(this.language).open).layoutWeight(1).fontSize(14).fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => { if (askLinkConfirmation(this.target.url)) this.onClose(); });
      }.width('100%');
    }.padding(16).width('100%').height('100%').backgroundColor(this.palette.card);
  }
}
