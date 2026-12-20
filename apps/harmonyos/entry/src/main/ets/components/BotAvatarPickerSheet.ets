// Bot Avatar Picker Sheet:
// 12 geometric monster presets x 8 palettes, 1-2 letter Monogram mode, and Photo upload
// with zoom/pan crop controls (uploading via store.uploadBotAvatar when editing an existing Bot).

import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  botAvatarSwatchColor,
  defaultBotPalette,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotAvatarCrop,
  BotAvatarPalette,
  BotAvatarPreset,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { pickAttachments, prepareAttachment } from '../state/AttachmentPicker';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botPresetShortLabel } from '../theme/BotStrings';
import { botV2Strings } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

type AvatarPickerTab = 'animal' | 'monogram' | 'photo';

@Component
export struct BotAvatarPickerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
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
  @State monogramText: string = '';
  @State photoMimeType: string = '';
  @State photoBase64: string = '';
  @State photoPreviewDataUrl: string = '';
  @State cropScale: number = 1;
  @State cropX: number = 0;
  @State cropY: number = 0;
  @State uploading: boolean = false;
  @State errorMsg: string = '';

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
      const p = BOT_AVATAR_PRESETS.find((x: BotAvatarPreset): boolean => x === init.preset) ?? 'fox';
      this.selectedPreset = p;
      this.selectedPalette = init.palette ?? defaultBotPalette(p);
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
    return { kind: 'preset', preset: this.selectedPreset, palette: this.selectedPalette };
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

  @Builder
  private PaletteStrip() {
    Row({ space: 10 }) {
      ForEach(BOT_AVATAR_PALETTES, (pal: BotAvatarPalette) => {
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
        .onClick((): void => { this.selectedPalette = pal; });
      }, (pal: BotAvatarPalette): string => pal);
    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceBetween);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => { if (!this.uploading) this.onDismiss(); });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row({ space: 8 }) {
          Text(botV2Strings(this.lang).cancel)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .onClick((): void => { if (!this.uploading) this.onDismiss(); });
          Text(botV2Strings(this.lang).botAvatarTitle)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center)
            .layoutWeight(1);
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
        .padding({ left: 18, right: 18 })
        .alignItems(VerticalAlign.Center);

        // Live preview
        Row() {
          BotAvatarView({
            avatar: this.previewAvatar(),
            avatarSize: 72,
            fallbackName: this.botName || 'Bot',
            customImageUrl: this.activeTab === 'photo' ? this.photoPreviewDataUrl : '',
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ top: 4, bottom: 4 });

        // Mode segmented bar: Monsters / Letters / Photo
        Row({ space: 4 }) {
          ForEach(['animal', 'monogram', 'photo'] as AvatarPickerTab[], (tab: AvatarPickerTab) => {
            Text(tab === 'animal'
              ? botV2Strings(this.lang).avatarTabAnimal
              : (tab === 'monogram'
                ? botV2Strings(this.lang).avatarTabLetters
                : botV2Strings(this.lang).avatarTabPhoto))
              .layoutWeight(1)
              .textAlign(TextAlign.Center)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(this.activeTab === tab ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.activeTab === tab ? this.palette.ink : this.palette.ink3)
              .padding({ top: 7, bottom: 7 })
              .backgroundColor(this.activeTab === tab ? this.palette.card : Color.Transparent)
              .borderRadius(9)
              .onClick((): void => {
                this.activeTab = tab;
                this.errorMsg = '';
              });
          }, (tab: AvatarPickerTab): string => tab);
        }
        .width('100%')
        .padding(3)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .margin({ left: 18, right: 18 });

        Scroll() {
          Column({ space: 14 }) {
            if (this.activeTab === 'animal') {
              Grid() {
                ForEach(BOT_AVATAR_PRESETS, (preset: BotAvatarPreset) => {
                  GridItem() {
                    Column({ space: 3 }) {
                      BotAvatarView({
                        avatar: { kind: 'preset', preset, palette: this.selectedPalette },
                        avatarSize: 40,
                        fallbackName: preset,
                        palette: this.palette,
                        isDark: this.isDark,
                        quiet: true,
                        reduceMotion: true,
                      });
                      Text(botPresetShortLabel(preset, this.lang))
                        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                        .fontColor(this.selectedPreset === preset ? this.palette.ink : this.palette.ink3)
                        .maxLines(1);
                    }
                    .width('100%')
                    .height(68)
                    .justifyContent(FlexAlign.Center)
                    .alignItems(HorizontalAlign.Center)
                    .borderRadius(14)
                    .backgroundColor(this.selectedPreset === preset ? this.palette.controlTint : this.palette.subtle)
                    .border({
                      width: this.selectedPreset === preset ? 1.5 : 0.5,
                      color: this.selectedPreset === preset ? this.palette.control : this.palette.line,
                    })
                    .onClick((): void => {
                      this.selectedPreset = preset;
                    });
                  }
                }, (preset: BotAvatarPreset): string => `${preset}-${this.selectedPalette}`);
              }
              .columnsTemplate('1fr 1fr 1fr 1fr')
              .columnsGap(8)
              .rowsGap(8)
              .width('100%')
              .height(222);

              this.PaletteStrip();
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
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 420 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}
