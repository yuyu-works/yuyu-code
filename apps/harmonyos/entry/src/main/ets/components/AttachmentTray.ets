import type { DraftTile } from '../state/AttachmentDraft';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

function tileKey(item: DraftTile): string {
  return `${item.key}/${!!item.thumb}/${!!item.record}/${!!item.confirming}/${item.error ?? ''}`;
}

function attachmentFailure(item: DraftTile, strings: YuyuStrings): string {
  const copy = sessionStrings(strings.language);
  let reason = item.error ?? '';
  if (reason === 'busy') reason = copy.attachmentBusy;
  else if (reason === 'attachment_expired') reason = copy.attachmentExpired;
  return copy.attachmentFailed.replace('{name}', item.name).replace('{error}', reason);
}

@Component
export struct AttachmentTray {
  @Prop items: DraftTile[] = [];
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onRemoveAttachment: (key: string) => void = () => {};
  onPasteAsText: ((key: string) => void) | undefined = undefined;

  build() {
    Column({ space: 6 }) {
      List({ space: 10 }) {
        ForEach(this.items, (tile: DraftTile) => {
          ListItem() {
            AttachmentTile({
              item: tile, palette: this.palette, strings: this.strings, textSizeIndex: this.textSizeIndex,
              pasteAvailable: this.onPasteAsText !== undefined,
              onRemove: (key: string): void => this.onRemoveAttachment(key),
              onPasteAsText: (key: string): void => this.onPasteAsText?.(key),
            });
          }
        }, tileKey);
      }.listDirection(Axis.Horizontal).scrollBar(BarState.Off).width('100%').height(80);
      ForEach(this.items, (tile: DraftTile) => {
        if (tile.error !== undefined) {
          Text(attachmentFailure(tile, this.strings))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }
      }, tileKey);
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 6 })
    .onTouch((event: TouchEvent): void => event.stopPropagation());
  }
}

@Component
struct AttachmentTile {
  @Prop item: DraftTile;
  @State previewing: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop pasteAvailable: boolean = false;
  onRemove: (key: string) => void = () => {};
  onPasteAsText: (key: string) => void = () => {};

  private label(): string {
    const copy = sessionStrings(this.strings.language);
    if (this.item.error !== undefined) {
      return attachmentFailure(this.item, this.strings);
    }
    if (this.item.confirming === true) return copy.attachmentConfirming.replace('{name}', this.item.name);
    if (this.item.record === undefined) return copy.attachmentAdding.replace('{name}', this.item.name);
    return this.item.name;
  }

  private lines(): string {
    const count = (this.item.pasted ?? '').split(/\r\n|\r|\n/).length;
    const copy = sessionStrings(this.strings.language);
    return (count === 1 ? copy.pastedLine : copy.pastedLines).replace('{count}', String(count));
  }

  @Builder
  private Preview() {
    Column({ space: 8 }) {
      Row() {
        Text(this.item.name).fontColor(this.palette.ink).layoutWeight(1);
        Button(this.strings.actionDone).fontColor(this.palette.control).backgroundColor(Color.Transparent)
          .onClick((): void => { this.previewing = false; });
      }.width('100%');
      Scroll() {
        Text(this.item.pasted ?? '').width('100%').fontFamily('monospace')
          .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink);
      }.layoutWeight(1).width('100%').align(Alignment.TopStart);
    }.padding(16).height('100%').width('100%').backgroundColor(this.palette.card);
  }

  // shortcut: the 224px upload thumbnail is all the draft keeps; upscale a sharper preview
  // only if it ever needs one — the host record never carries the full image either.
  @Builder
  private ImagePreview() {
    Column({ space: 10 }) {
      Image(this.item.thumb ?? '').width('90%').height('80%').objectFit(ImageFit.Contain)
        .accessibilityText(this.item.name);
      Text(this.item.name).fontSize(scaledFont(13, this.textSizeIndex)).fontColor('#E6FFFFFF').maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '90%' });
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor('#CC000000')
      .onClick((): void => { this.previewing = false; });
  }

  @Builder
  private PasteMenu() {
    Menu() {
      MenuItem({ content: sessionStrings(this.strings.language).previewAttachment })
        .onClick((): void => { this.previewing = true; });
      if (this.pasteAvailable && this.item.pasted !== undefined) {
        MenuItem({ content: sessionStrings(this.strings.language).pasteAsText })
          .onClick((): void => this.onPasteAsText(this.item.key));
      }
      MenuItem({ content: sessionStrings(this.strings.language).remove })
        .onClick((): void => this.onRemove(this.item.key));
    }
  }

  @Builder
  private Content() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.item.thumb !== undefined) {
        Image(this.item.thumb).width('100%').height('100%').objectFit(ImageFit.Cover);
      } else {
        Column({ space: 3 }) {
          if (this.item.pasted === undefined) {
            YuyuIcon({ icon: 'doc', iconSize: 18, tint: this.palette.iconInk });
          }
          Text(this.item.name).fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.palette.ink2)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Center);
          if (this.item.pasted !== undefined) {
            Text(this.lines()).fontSize(scaledFont(10, this.textSizeIndex)).fontColor(this.palette.ink3)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }.width('100%').height('100%').padding(6).justifyContent(FlexAlign.Center);
      }
      if (this.item.error !== undefined) {
        YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.danger })
          .padding(4).borderRadius(14).backgroundColor(this.palette.card);
      } else if (this.item.confirming === true) {
        YuyuIcon({ icon: 'clock', iconSize: 18, tint: this.palette.warning })
          .padding(4).borderRadius(14).backgroundColor(this.palette.card);
      } else if (this.item.record === undefined) {
        Stack() {
          TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 18 });
        }.width('100%').height('100%').backgroundColor('#40000000');
      }
    }
    .width(64)
    .height(64)
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .border({ width: 1, color: this.item.error !== undefined ? this.palette.danger : this.palette.line })
    .clip(true)
    .accessibilityGroup(true)
    .accessibilityText(this.label());
  }

  build() {
    Stack({ alignContent: Alignment.TopEnd }) {
      if (this.item.pasted !== undefined) {
        Row() { this.Content(); }
          .margin({ top: 8, right: 8 })
          .bindMenu(this.PasteMenu)
          .bindSheet($$this.previewing, this.Preview, { height: SheetSize.LARGE });
      } else if (this.item.thumb !== undefined) {
        Row() { this.Content(); }
          .margin({ top: 8, right: 8 })
          .onClick((): void => { this.previewing = true; })
          .bindContentCover($$this.previewing, this.ImagePreview, {
            modalTransition: ModalTransition.ALPHA,
            onDisappear: (): void => { this.previewing = false; },
          });
      } else {
        Row() { this.Content(); }.margin({ top: 8, right: 8 });
      }
      Button() { YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink }); }
        .width(24).height(24).borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 1, color: this.palette.line })
        .responseRegion({ x: -10, y: -10, width: 44, height: 44 })
        .accessibilityText(sessionStrings(this.strings.language).removeAttachment.replace('{name}', this.item.name))
        .onClick((): void => this.onRemove(this.item.key));
    }.width(72).height(72);
  }
}
