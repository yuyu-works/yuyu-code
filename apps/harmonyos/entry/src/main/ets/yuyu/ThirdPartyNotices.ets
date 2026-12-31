// The notices the app ships, in full. LICENSE-EXCEPTION, a copy of the repository's own, names the
// project this app is based on (AGPL section 5), so it comes before the libraries' licenses.

import type { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont, YuyuType } from '../theme/Typography';
import { yuyuUiCopy } from './YuyuUiCopy';

const NOTICES: string[] = ['LICENSE-EXCEPTION', 'Hugeicons-LICENSE.txt', 'LobeIcons-LICENSE.txt', 'Peer-LICENSES.txt'];

@Component
export struct ThirdPartyNotices {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @State paragraphs: string[] = [];
  onClose: () => void = () => {};

  aboutToAppear(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const paragraphs: string[] = [];
    for (const name of NOTICES) {
      paragraphs.push(`===== ${name} =====`);
      try {
        const bytes = await context.resourceManager.getRawFileContent(`licenses/${name}`);
        paragraphs.push(...util.TextDecoder.create('utf-8').decodeToString(bytes).trim().split('\n\n'));
      } catch {
        paragraphs.push(yuyuUiCopy(this.strings.language).noticeLoadFailed.replace('{name}', name));
      }
    }
    this.paragraphs = paragraphs;
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Text(yuyuUiCopy(this.strings.language).thirdPartyNotices)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Text(this.strings.actionDone)
          .fontSize(scaledFont(YuyuType.button.size, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 16, top: 10, bottom: 10 })
          .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 20 });

      List({ space: 12 }) {
        ForEach(this.paragraphs, (paragraph: string) => {
          ListItem() {
            Text(paragraph)
              .fontSize(scaledFont(YuyuType.facts.size, this.textSizeIndex))
              .lineHeight(scaledFont(YuyuType.facts.lineHeight, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }, (_paragraph: string, index: number): string => `${index}`);
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 20, right: 20 })
      .contentEndOffset(24 + this.bottomInset)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .height('100%');
  }
}
