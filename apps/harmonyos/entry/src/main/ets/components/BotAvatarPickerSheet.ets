// Bot Avatar Picker Sheet:
// 12 characters in a set (geometric monsters, which can wear an outfit, or plush blobs) x 8 palettes,
// 1-2 letter Monogram mode, and Photo upload with zoom/pan crop controls (uploading via
// store.uploadBotAvatar when editing an existing Bot).

import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  BOT_AVATAR_OUTFITS,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
  YUYU_AVATAR_NO_OUTFIT,
  YUYU_AVATAR_OUTFIT_LABEL,
  YUYU_AVATAR_PALETTE_LABEL,
  YUYU_AVATAR_SET_LABEL,
  YUYU_AVATAR_TAB,
  botAvatarCharacterLabel,
  botAvatarDrawnOutfit,
  botAvatarDrawnSet,
  botAvatarOutfitLabel,
  botAvatarPaletteLabel,
  botAvatarSetLabel,
  botAvatarSwatchColor,
  defaultBotPalette,
  resolveBotAvatarPreset,
  yuyuText,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotAvatarCrop,
  BotAvatarOutfit,
  BotAvatarPalette,
  BotAvatarPreset,
  BotAvatarSet,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { pickAttachments, prepareAttachment } from '../state/AttachmentPicker';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { AvatarPickerLayout, avatarPickerLayout } from './BotAvatarPickerLayout';
import { BotAvatarView, BotFigureCanvas } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';

type AvatarPickerTab = 'animal' | 'monogram' | 'photo';

@Component
export struct BotAvatarPickerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string = '';
  @Prop botName: string = '';
  @Prop initialAvatar: BotAvatar;
  @Prop currentCustomImageUrl: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State activeTab: AvatarPickerTab = 'animal';
  @State selectedPreset: BotAvatarPreset = 'fox';
  @State selectedPalette: BotAvatarPalette = 'fox';
  // The set and outfit as stored, ids only a newer app draws included, so a pick keeps them.
  @State selectedSet: string = 'geo';
  @State selectedOutfit: string = 'none';
  // The outfit put away while trying the plush set, which wears none.
  @State wornOutfit: string = 'none';
  @State monogramText: string = '';
  @State photoMimeType: string = '';
  @State photoBase64: string = '';
  @State photoPreviewDataUrl: string = '';
  @State cropScale: number = 1;
  @State cropX: number = 0;
  @State cropY: number = 0;
  @State uploading: boolean = false;
  @State errorMsg: string = '';
  // The height the sheet can take and the height of what sits above its list, as laid out.
  @State roomTop: number = 0;
  @State roomWidth: number = 0;
  @State roomHeight: number = 0;
  @State headHeight: number = 0;

  onDismiss: () => void = () => {};
  onPickAvatar: (avatar: BotAvatar) => void = () => {};
  onPhotoUploaded: (avatar: BotAvatar) => void = () => {};

  aboutToAppear(): void {
    const init = this.initialAvatar;
    if (init.kind === 'monogram') {
      this.activeTab = 'monogram';
      this.monogramText = (init.text ?? '').slice(0, 2);
      this.selectedPalette = init.palette ?? 'fox';
    } else if (init.kind === 'image') {
      this.activeTab = 'photo';
      this.photoPreviewDataUrl = this.currentCustomImageUrl;
      if (init.crop !== undefined) {
        this.cropScale = init.crop.scale;
        this.cropX = init.crop.x;
        this.cropY = init.crop.y;
      }
    } else {
      this.activeTab = 'animal';
      const p = resolveBotAvatarPreset(init.preset);
      this.selectedPreset = p;
      this.selectedPalette = init.palette ?? defaultBotPalette(p);
      this.selectedSet = init.set ?? 'geo';
      this.selectedOutfit = init.outfit ?? 'none';
      this.wornOutfit = this.selectedOutfit;
    }
    if (this.monogramText.length === 0 && this.botName.trim().length > 0) {
      this.monogramText = this.botName.trim().slice(0, 2).toUpperCase();
    }
  }

  private previewAvatar(): BotAvatar {
    if (this.activeTab === 'monogram') {
      return {
        kind: 'monogram',
        text: this.monogramText.trim().slice(0, 2).toUpperCase() || 'B',
        palette: this.selectedPalette,
      };
    }
    if (this.activeTab === 'photo') {
      const crop: BotAvatarCrop = { x: this.cropX, y: this.cropY, scale: this.cropScale };
      return { kind: 'image', file: this.initialAvatar.file, crop };
    }
    return this.look(this.selectedPreset);
  }

  private look(preset: BotAvatarPreset): BotAvatar {
    return {
      kind: 'preset',
      preset,
      palette: this.selectedPalette,
      set: this.selectedSet,
      outfit: this.selectedOutfit,
    };
  }

  private chinese(): boolean {
    return this.lang === 'zh-CN';
  }

  private drawnSet(): BotAvatarSet {
    return botAvatarDrawnSet({ kind: 'preset', set: this.selectedSet });
  }

  private drawnOutfit(): BotAvatarOutfit {
    return botAvatarDrawnOutfit({ kind: 'preset', set: this.selectedSet, outfit: this.selectedOutfit });
  }

  // Plush blobs wear nothing, so trying them puts the outfit away, and back with the monsters it
  // goes on again.
  private chooseSet(next: BotAvatarSet): void {
    if (next === this.drawnSet()) return;
    if (next === 'blob') {
      this.wornOutfit = this.selectedOutfit;
      this.selectedOutfit = 'none';
    } else {
      this.selectedOutfit = this.wornOutfit;
    }
    this.selectedSet = next;
  }

  private async pickPhoto(): Promise<void> {
    this.errorMsg = '';
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const uris = await pickAttachments('photos', 1, ctx);
      if (uris.length === 0) return;
      const prep = await prepareAttachment(uris[0], 'photos');
      const b64 = new util.Base64Helper().encodeToStringSync(prep.bytes);
      this.photoMimeType = prep.mimeType;
      this.photoBase64 = b64;
      this.photoPreviewDataUrl = `data:${prep.mimeType};base64,${b64}`;
      this.cropScale = 1;
      this.cropX = 0;
      this.cropY = 0;
    } catch (error) {
      this.errorMsg = (error as Error).message;
    }
  }

  private async applyChoice(): Promise<void> {
    if (this.uploading) return;
    if (this.activeTab === 'photo') {
      if (this.botId.length === 0) {
        this.errorMsg = botV2Strings(this.lang).saveBotBeforePhoto;
        return;
      }
      if (this.photoBase64.length === 0) {
        this.onDismiss();
        return;
      }
      this.uploading = true;
      this.errorMsg = '';
      try {
        const crop: BotAvatarCrop = { x: this.cropX, y: this.cropY, scale: this.cropScale };
        const updated = await this.store.uploadBotAvatar(
          this.hostId,
          this.botId,
          this.photoMimeType,
          this.photoBase64,
          crop,
        );
        this.onPhotoUploaded(updated.avatar);
        this.onDismiss();
      } catch (error) {
        this.errorMsg = (error as Error).message;
      } finally {
        this.uploading = false;
      }
      return;
    }
    this.onPickAvatar(this.previewAvatar());
    this.onDismiss();
  }

  private layout(): AvatarPickerLayout {
    return avatarPickerLayout(this.roomWidth, this.roomHeight, this.topInset, this.headHeight, this.roomTop);
  }

  @Builder
  private Swatch(pal: BotAvatarPalette) {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width(26)
        .height(26)
        .borderRadius(13)
        .backgroundColor(botAvatarSwatchColor(pal));
      if (this.selectedPalette === pal) {
        YuyuIcon({ icon: 'check', iconSize: 13, tint: '#FFFFFF' });
      }
    }
    .width(32)
    .height(32)
    .borderRadius(16)
    .border({
      width: this.selectedPalette === pal ? 2 : 0,
      color: this.palette.ink,
    })
    .accessibilityGroup(true)
    .accessibilityText(botAvatarPaletteLabel(pal, this.chinese()))
    .accessibilityDescription(yuyuText(YUYU_AVATAR_PALETTE_LABEL, this.chinese()))
    .accessibilitySelected(this.selectedPalette === pal)
    .onClick((): void => { this.selectedPalette = pal; });
  }

  @Builder
  private PaletteStrip() {
    Row() {
      ForEach(BOT_AVATAR_PALETTES, (pal: BotAvatarPalette) => {
        this.Swatch(pal);
      }, (pal: BotAvatarPalette): string => pal);
    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceBetween);
  }

  @Builder
  private SectionLabel(text: string) {
    Text(text)
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink2)
      .width('100%');
  }

  @Builder
  private SetPicker() {
    Row({ space: 4 }) {
      ForEach(BOT_AVATAR_SETS, (item: BotAvatarSet) => {
        Text(botAvatarSetLabel(item, this.chinese()))
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .minFontSize(10)
          .maxFontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.drawnSet() === item ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.drawnSet() === item ? this.palette.ink : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 6, right: 6, top: 7, bottom: 7 })
          .backgroundColor(this.drawnSet() === item ? this.palette.card : Color.Transparent)
          .borderRadius(9)
          .accessibilityDescription(yuyuText(YUYU_AVATAR_SET_LABEL, this.chinese()))
          .accessibilitySelected(this.drawnSet() === item)
          .onClick((): void => { this.chooseSet(item); });
      }, (item: BotAvatarSet): string => item);
    }
    .width('100%')
    .padding(3)
    .backgroundColor(this.palette.subtle)
    .borderRadius(12);
  }

  @Builder
  private OutfitPicker() {
    if (this.drawnSet() === 'geo') {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(BOT_AVATAR_OUTFITS, (item: BotAvatarOutfit) => {
            Text(botAvatarOutfitLabel(item, this.chinese()))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(this.drawnOutfit() === item ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.drawnOutfit() === item ? this.palette.control : this.palette.ink2)
              .maxLines(1)
              .padding({ left: 12, right: 12, top: 7, bottom: 7 })
              .borderRadius(16)
              .backgroundColor(this.drawnOutfit() === item ? this.palette.controlTint : this.palette.subtle)
              .border({
                width: this.drawnOutfit() === item ? 1.5 : 0.5,
                color: this.drawnOutfit() === item ? this.palette.control : this.palette.line,
              })
              .accessibilityDescription(yuyuText(YUYU_AVATAR_OUTFIT_LABEL, this.chinese()))
              .accessibilitySelected(this.drawnOutfit() === item)
              .onClick((): void => { this.selectedOutfit = item; });
          }, (item: BotAvatarOutfit): string => item);
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%');
    } else {
      Text(yuyuText(YUYU_AVATAR_NO_OUTFIT, this.chinese()))
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%')
        .accessibilityDescription(yuyuText(YUYU_AVATAR_OUTFIT_LABEL, this.chinese()));
    }
  }

  @Builder
  private Preview(size: number) {
    Stack() {
      BotAvatarView({
        avatar: this.previewAvatar(),
        avatarSize: size,
        fallbackName: this.botName || 'Bot',
        botHostId: (this.activeTab === 'photo' && this.photoBase64.length === 0 && this.initialAvatar.kind === 'image')
          ? this.hostId : '',
        botId: (this.activeTab === 'photo' && this.photoBase64.length === 0 && this.initialAvatar.kind === 'image')
          ? this.botId : '',
        botUpdatedAt: (this.activeTab === 'photo' && this.photoBase64.length === 0 && this.initialAvatar.kind === 'image')
          ? (this.store.botById(this.hostId, this.botId)?.updatedAt ?? 0) : 0,
        customImageUrl: this.activeTab === 'photo' ? this.photoPreviewDataUrl : '',
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });
    }
    .accessibilityLevel('no-hide-descendants');
  }

  @Builder
  private Tabs() {
    Row({ space: 4 }) {
      ForEach(['animal', 'monogram', 'photo'] as AvatarPickerTab[], (tab: AvatarPickerTab) => {
        Text(tab === 'animal'
          ? yuyuText(YUYU_AVATAR_TAB, this.chinese())
          : (tab === 'monogram'
            ? botV2Strings(this.lang).avatarTabLetters
            : botV2Strings(this.lang).avatarTabPhoto))
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .minFontSize(10)
          .maxFontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.activeTab === tab ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.activeTab === tab ? this.palette.ink : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 6, right: 6, top: 7, bottom: 7 })
          .backgroundColor(this.activeTab === tab ? this.palette.card : Color.Transparent)
          .borderRadius(9)
          .accessibilitySelected(this.activeTab === tab)
          .onClick((): void => {
            this.activeTab = tab;
            this.errorMsg = '';
          });
      }, (tab: AvatarPickerTab): string => tab);
    }
    .width('100%')
    .padding(3)
    .backgroundColor(this.palette.subtle)
    .borderRadius(12);
  }

  @Builder
  private Header() {
    Row({ space: 8 }) {
      Text(botV2Strings(this.lang).cancel)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .onClick((): void => { if (!this.uploading) this.onDismiss(); });
      if (this.layout().sideBySide) {
        Stack() {
          this.Preview(36);
        }
        .accessibilityGroup(true)
        .accessibilityLevel('yes')
        .accessibilityText(botV2Strings(this.lang).botAvatarTitle);
        Row() {
          this.Tabs();
        }
        .layoutWeight(1);
      } else {
        Text(botV2Strings(this.lang).botAvatarTitle)
          .fontSize(scaledFont(16.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center)
          .layoutWeight(1);
      }
      if (this.uploading) {
        TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
      } else {
        Text(botV2Strings(this.lang).done)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .onClick((): void => { void this.applyChoice(); });
      }
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: this.layout().compact ? 12 : 0 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private CharacterGrid() {
    // The preset identifies the cell. Keep its canvases mounted as the palette and outfit change.
    Grid() {
      ForEach(BOT_AVATAR_PRESETS, (preset: BotAvatarPreset) => {
        GridItem() {
          Column({ space: this.layout().sideBySide ? 2 : 3 }) {
            BotFigureCanvas({
              preset: preset,
              figureSet: this.drawnSet(),
              outfit: this.drawnOutfit(),
              paletteKey: this.selectedPalette,
              avatarSize: this.layout().sideBySide ? 34 : 40,
              mutedInkColor: this.palette.ink3,
              isDark: this.isDark,
              showMarks: false,
              quiet: true,
              reduceMotion: true,
            })
              .borderRadius(this.layout().sideBySide ? 9 : 10.6)
              .clip(true)
              .border({ width: 0.5, color: this.palette.line });
            Text(botAvatarCharacterLabel(this.drawnSet(), preset, this.chinese()))
              .fontSize(scaledFont(10.5, this.store.textSizeIndex))
              .fontColor(this.selectedPreset === preset ? this.palette.ink : this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .height(this.layout().sideBySide ? 58 : 68)
          .padding({ left: 4, right: 4 })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .borderRadius(14)
          .backgroundColor(this.selectedPreset === preset ? this.palette.controlTint : this.palette.subtle)
          .border({
            width: this.selectedPreset === preset ? 1.5 : 0.5,
            color: this.selectedPreset === preset ? this.palette.control : this.palette.line,
          })
          .accessibilityGroup(true)
          .accessibilityText(botAvatarCharacterLabel(this.drawnSet(), preset, this.chinese()))
          .accessibilityDescription(yuyuText(YUYU_AVATAR_TAB, this.chinese()))
          .accessibilitySelected(this.selectedPreset === preset)
          .onClick((): void => {
            this.selectedPreset = preset;
          });
        }
      }, (preset: BotAvatarPreset): string => preset);
    }
    .columnsTemplate('1fr 1fr 1fr 1fr')
    .columnsGap(8)
    .rowsGap(this.layout().sideBySide ? 6 : 8)
    .width('100%')
    .height(this.layout().sideBySide ? 186 : 222);
  }

  @Builder
  private WideCharacters() {
    Row({ space: 16 }) {
      Column() {
        this.CharacterGrid();
      }
      .layoutWeight(1);

      Column({ space: 12 }) {
        this.SetPicker();
        Grid() {
          ForEach(BOT_AVATAR_PALETTES, (pal: BotAvatarPalette) => {
            GridItem() {
              this.Swatch(pal);
            }
          }, (pal: BotAvatarPalette): string => pal);
        }
        .columnsTemplate('1fr 1fr 1fr 1fr')
        .rowsTemplate('1fr 1fr')
        .rowsGap(8)
        .height(84)
        .width('100%');

        this.OutfitPicker();
      }
      .width('37%')
      .alignItems(HorizontalAlign.Center);
    }
    .alignItems(VerticalAlign.Center)
    .width('100%');
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => { if (!this.uploading) this.onDismiss(); });

      Column({ space: 12 }) {
        Column({ space: 12 }) {
          if (!this.layout().compact) {
            Column()
              .width(36)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.palette.faint)
              .margin({ top: 10 });
          }
          this.Header();
          if (!this.layout().compact) {
            Row() {
              this.Preview(72);
            }
            .padding({ top: 4, bottom: 4 });
            Row() {
              this.Tabs();
            }
            .width('100%')
            .padding({ left: 18, right: 18 });
          }
        }
        .width('100%')
        .onAreaChange((_old: Area, next: Area): void => {
          const h = Number(next.height);
          if (h > 0) this.headHeight = h;
        });

        Scroll() {
          Column({ space: 14 }) {
            if (this.layout().compact && !this.layout().sideBySide) {
              this.Preview(48);
              this.Tabs();
            }
            if (this.activeTab === 'animal') {
              if (this.layout().sideBySide) {
                this.WideCharacters();
              } else {
                this.SectionLabel(yuyuText(YUYU_AVATAR_SET_LABEL, this.chinese()));
                this.SetPicker();
                this.CharacterGrid();
                this.PaletteStrip();
                this.SectionLabel(yuyuText(YUYU_AVATAR_OUTFIT_LABEL, this.chinese()));
                this.OutfitPicker();
              }
            } else if (this.activeTab === 'monogram') {
              TextInput({
                text: this.monogramText,
                placeholder: botV2Strings(this.lang).monogramPlaceholder,
              })
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .height(44)
                .maxLength(2)
                .onChange((v: string): void => { this.monogramText = v.slice(0, 2).toUpperCase(); });

              this.PaletteStrip();
            } else {
              if (this.botId.length === 0) {
                Text(botV2Strings(this.lang).saveBotBeforePhoto)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .textAlign(TextAlign.Center)
                  .padding({ top: 14, bottom: 14 });
              } else {
                Button(botV2Strings(this.lang).choosePhotoAction, { type: ButtonType.Normal })
                  .width('100%')
                  .height(42)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .onClick((): void => { void this.pickPhoto(); });

                if (this.photoPreviewDataUrl.length > 0) {
                  Column({ space: 6 }) {
                    Row() {
                      Text(botV2Strings(this.lang).avatarZoomLabel)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .layoutWeight(1);
                      Text(`${Math.round(this.cropScale * 100)}%`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%');

                    Slider({ value: this.cropScale, min: 1, max: 3, step: 0.1 })
                      .selectedColor(this.palette.control)
                      .onChange((val: number): void => { this.cropScale = val; });
                  }
                  .width('100%');
                }
              }
            }

            if (this.errorMsg.length > 0) {
              Text(this.errorMsg)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            }

            if (!this.layout().sideBySide) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.uploading) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).done)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
              .width('100%')
              .height(44)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(13)
              .enabled(!this.uploading)
              .onClick((): void => { void this.applyChoice(); });
            }
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: (this.layout().sideBySide ? 4 : 26) + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({
          minHeight: Math.min(160, this.layout().listHeight),
          maxHeight: this.layout().listHeight,
        });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_old: Area, next: Area): void => {
      this.roomTop = Number(next.globalPosition.y) || 0;
      const w = Number(next.width);
      if (w > 0) this.roomWidth = w;
      const h = Number(next.height);
      if (h > 0) this.roomHeight = h;
    });
  }
}
