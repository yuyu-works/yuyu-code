// What a workflow made, ahead of the words of a new conversation that starts with it.

import type { CarriedDocument } from '../state/SessionRoles';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct CarriedDocuments {
  @Prop documents: CarriedDocument[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onRemove: (link: string) => void = () => {};

  build() {
    Scroll() {
      Row({ space: 7 }) {
        ForEach(this.documents, (document: CarriedDocument) => {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'doc', iconSize: 16, tint: this.palette.ink2 });
            Text(document.name)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 150 });
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 11, tint: this.palette.ink3 });
            }
            .width(18)
            .height(32)
            .responseRegion({ x: -8, y: -8, width: 34, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.language).removeAttachment.replace('{name}', document.name))
            .onClick((): void => this.onRemove(document.link));
          }
          .constraintSize({ minHeight: 32 })
          .padding({ left: 11, right: 6 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);
        }, (document: CarriedDocument): string => document.link);
      }
      .padding({ left: 12, right: 12 });
    }
    .width('100%')
    .scrollable(ScrollDirection.Horizontal)
    .align(Alignment.Start)
    .scrollBar(BarState.Off)
    .margin({ top: 6, bottom: 4 });
  }
}
