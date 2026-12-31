// Custom project icon picker modal ported 1:1 from Kettu for iOS ProjectIconPickerSheet.swift.
// Supports Icons (42 curated Hugeicons + 9 color swatches + bilingual search) and Emoji (custom + 48 presets).

import {
  CURATED_PROJECT_EMOJIS,
  PROJECT_ICON_COLORS,
  extractSingleProjectEmoji,
  filterProjectIcons,
  projectIconGlyphKey,
  projectIconsEqual,
  validateProjectIcon,
} from '@yuyu/kit';
import type {
  ProjectIcon,
  ProjectIconCatalogEntry,
  ProjectIconColor,
  ProjectIconInvalidResult,
  ProjectIconName,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import {
  localizedProjectIconColorName,
  localizedProjectIconName,
  projectStrings,
} from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuSegmented } from './ComposerParts';
import { YuyuIcon } from './YuyuIcon';
import { ProjectTile, projectIconColorHex } from './ProjectIconMark';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

@Component
export struct ProjectIconPickerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop projectName: string = '';
  @Prop initialIcon: ProjectIcon | undefined = undefined;
  @Prop isRepo: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** When true, Save/Reset only returns the picked icon via onSaved without sending an immediate RPC. */
  @Prop draftOnly: boolean = false;
  @State tab: string = 'icons';
  @State draft: ProjectIcon | undefined = undefined;
  @State selectedColor: ProjectIconColor | undefined = undefined;
  @State searchQuery: string = '';
  @State emojiInput: string = '';
  @State emojiError: string = '';
  @State saving: boolean = false;
  @State saveError: string = '';
  onDismiss: () => void = () => {};
  onSaved: (icon: ProjectIcon | undefined) => void = () => {};

  aboutToAppear(): void {
    this.draft = this.initialIcon;
    if (this.initialIcon !== undefined && this.initialIcon.kind === 'emoji') {
      this.tab = 'emoji';
      this.emojiInput = this.initialIcon.value;
    } else if (this.initialIcon !== undefined && this.initialIcon.kind === 'icon') {
      this.tab = 'icons';
      this.selectedColor = this.initialIcon.color;
    }
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private isDirty(): boolean {
    return !projectIconsEqual(this.draft, this.initialIcon);
  }

  private selectBuiltIn(name: ProjectIconName): void {
    this.saveError = '';
    this.emojiError = '';
    if (this.selectedColor !== undefined) {
      this.draft = { kind: 'icon', value: name, color: this.selectedColor };
    } else {
      this.draft = { kind: 'icon', value: name };
    }
  }

  private selectColor(color: ProjectIconColor | undefined): void {
    this.selectedColor = color;
    this.saveError = '';
    if (this.draft !== undefined && this.draft.kind === 'icon') {
      if (color !== undefined) {
        this.draft = { kind: 'icon', value: this.draft.value, color };
      } else {
        this.draft = { kind: 'icon', value: this.draft.value };
      }
    }
  }

  private selectPresetEmoji(emoji: string): void {
    this.emojiInput = emoji;
    this.emojiError = '';
    this.saveError = '';
    this.draft = { kind: 'emoji', value: emoji };
  }

  private applyCustomEmoji(): void {
    const ps = projectStrings(this.lang);
    const extracted = extractSingleProjectEmoji(this.emojiInput);
    if (extracted === undefined) {
      this.emojiError = ps.enterSingleEmoji;
      return;
    }
    this.emojiError = '';
    this.saveError = '';
    this.emojiInput = extracted;
    this.draft = { kind: 'emoji', value: extracted };
  }

  private async submit(nextIcon: ProjectIcon | null): Promise<void> {
    if (this.saving) return;
    const ps = projectStrings(this.lang);
    if (nextIcon !== null) {
      const check = validateProjectIcon(nextIcon);
      if (check.valid === false) {
        const invalid = check as ProjectIconInvalidResult;
        this.saveError = invalid.error;
        return;
      }
    }
    if (this.draftOnly) {
      this.onSaved(nextIcon ?? undefined);
      this.onDismiss();
      return;
    }
    if (!this.hostOnline()) {
      this.saveError = ps.computerOffline;
      return;
    }
    this.saving = true;
    this.saveError = '';
    try {
      await this.store.updateProjectIcon(this.hostId, this.projectPath, nextIcon);
      this.onSaved(nextIcon ?? undefined);
      this.onDismiss();
    } catch (error) {
      this.saveError = friendlyErrorWords(error, this.lang, ps.couldNotUpdateIcon);
    } finally {
      this.saving = false;
    }
  }

  private iconSwatchSelected(color: ProjectIconColor | undefined): boolean {
    if (this.draft !== undefined && this.draft.kind === 'icon') {
      return this.draft.color === color;
    }
    return this.selectedColor === color;
  }

  private previewGlyphTint(): string {
    return projectIconColorHex(this.selectedColor, this.palette);
  }

  @Builder
  private ColorSwatchRow() {
    Scroll() {
      Row({ space: 10 }) {
        // Default (theme ink) swatch
        Stack({ alignContent: Alignment.Center }) {
          Circle()
            .width(24)
            .height(24)
            .fill(this.palette.ink2);
          if (this.iconSwatchSelected(undefined)) {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.raised });
          }
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .border({
          width: this.iconSwatchSelected(undefined) ? 2 : 0.5,
          color: this.iconSwatchSelected(undefined) ? this.palette.ink : this.palette.line,
        })
        .accessibilityText(localizedProjectIconColorName(null, this.lang))
        .onClick((): void => this.selectColor(undefined));

        ForEach(Array.from(PROJECT_ICON_COLORS), (color: ProjectIconColor) => {
          Stack({ alignContent: Alignment.Center }) {
            Circle()
              .width(24)
              .height(24)
              .fill(projectIconColorHex(color, this.palette));
            if (this.iconSwatchSelected(color)) {
              YuyuIcon({ icon: 'check', iconSize: 12, tint: '#FFFFFF' });
            }
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .border({
            width: this.iconSwatchSelected(color) ? 2 : 0.5,
            color: this.iconSwatchSelected(color) ? projectIconColorHex(color, this.palette) : this.palette.line,
          })
          .accessibilityText(localizedProjectIconColorName(color, this.lang))
          .onClick((): void => this.selectColor(color));
        }, (color: ProjectIconColor): string => color);
      }
      .padding({ left: 2, right: 2 });
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%');
  }

  @Builder
  private IconsTabBody() {
    Column({ space: 12 }) {
      // Search input
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
        TextInput({ text: this.searchQuery, placeholder: projectStrings(this.lang).searchIcons })
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(Color.Transparent)
          .layoutWeight(1)
          .constraintSize({ minHeight: 38 })
          .padding({ top: 6, bottom: 6 })
          .onChange((val: string): void => {
            this.searchQuery = val;
          });
        if (this.searchQuery.length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
          }
          .width(24)
          .height(24)
          .responseRegion({ x: -12, y: -12, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '清除' : 'Clear')
          .onClick((): void => {
            this.searchQuery = '';
          });
        }
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 10 })
      .borderRadius(11)
      .backgroundColor(this.palette.subtle);

      this.ColorSwatchRow();

      if (filterProjectIcons(this.searchQuery).length === 0) {
        Text(projectStrings(this.lang).noMatchingIcons)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
          .textAlign(TextAlign.Center)
          .padding({ top: 28, bottom: 28 });
      } else {
        Grid() {
          ForEach(filterProjectIcons(this.searchQuery), (entry: ProjectIconCatalogEntry) => {
            GridItem() {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: projectIconGlyphKey(entry.name),
                  iconSize: 20,
                  tint: this.draft !== undefined && this.draft.kind === 'icon' && this.draft.value === entry.name
                    ? projectIconColorHex(this.draft.color, this.palette)
                    : this.previewGlyphTint(),
                });
              }
              .width('100%')
              .height(44)
              .borderRadius(11)
              .backgroundColor(
                this.draft !== undefined && this.draft.kind === 'icon' && this.draft.value === entry.name
                  ? this.palette.controlTint
                  : this.palette.subtle,
              )
              .border({
                width: this.draft !== undefined && this.draft.kind === 'icon' && this.draft.value === entry.name ? 1.5 : 0.5,
                color: this.draft !== undefined && this.draft.kind === 'icon' && this.draft.value === entry.name
                  ? this.palette.control : this.palette.line,
              })
              .accessibilityText(localizedProjectIconName(entry.name, this.lang))
              .onClick((): void => this.selectBuiltIn(entry.name));
            }
          }, (entry: ProjectIconCatalogEntry): string => entry.name);
        }
        .columnsTemplate('1fr 1fr 1fr 1fr 1fr 1fr')
        .columnsGap(8)
        .rowsGap(8)
        .width('100%');
      }
    }
    .width('100%');
  }

  @Builder
  private EmojiTabBody() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        TextInput({ text: this.emojiInput, placeholder: projectStrings(this.lang).typeOrPasteEmoji })
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(11)
          .height(40)
          .padding({ left: 12, right: 12 })
          .layoutWeight(1)
          .onChange((val: string): void => {
            this.emojiInput = val;
            this.emojiError = '';
          })
          .onSubmit((): void => this.applyCustomEmoji());

        Button(projectStrings(this.lang).useEmoji, { type: ButtonType.Normal })
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(11)
          .height(40)
          .padding({ left: 14, right: 14 })
          .onClick((): void => this.applyCustomEmoji());
      }
      .width('100%');

      if (this.emojiError.length > 0) {
        Text(this.emojiError)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Grid() {
        ForEach(Array.from(CURATED_PROJECT_EMOJIS), (emoji: string) => {
          GridItem() {
            Stack({ alignContent: Alignment.Center }) {
              Text(emoji)
                .fontSize(22);
            }
            .width('100%')
            .height(44)
            .borderRadius(11)
            .backgroundColor(
              this.draft !== undefined && projectIconsEqual(this.draft, { kind: 'emoji', value: emoji })
                ? this.palette.controlTint
                : this.palette.subtle,
            )
            .border({
              width: this.draft !== undefined && projectIconsEqual(this.draft, { kind: 'emoji', value: emoji }) ? 1.5 : 0.5,
              color: this.draft !== undefined && projectIconsEqual(this.draft, { kind: 'emoji', value: emoji })
                ? this.palette.control : this.palette.line,
            })
            .onClick((): void => this.selectPresetEmoji(emoji));
          }
        }, (emoji: string): string => emoji);
      }
      .columnsTemplate('1fr 1fr 1fr 1fr 1fr 1fr')
      .columnsGap(8)
      .rowsGap(8)
      .width('100%');
    }
    .width('100%');
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.saving) this.onDismiss();
        } });

      Column({ space: 0 }) {
        // Handle bar
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 12 });

        // Header with live ProjectTile preview
        Row({ space: 12 }) {
          ProjectTile({
            icon: this.draft,
            isNoProject: false,
            repo: this.isRepo,
            tileSize: 38,
            groundColor: this.palette.card,
            palette: this.palette,
            reduceMotion: this.store.reduceMotion,
          });
          Column({ space: 2 }) {
            Text(projectStrings(this.lang).customizeIcon)
              .fontSize(scaledFont(17, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.projectName)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => {
            if (!this.saving) this.onDismiss();
          });
        }
        .width('100%')
        .padding({ left: 18, right: 18, bottom: 14 });

        // Segmented Icons / Emoji switcher
        Column() {
          YuyuSegmented({
            options: ['icons', 'emoji'],
            names: [projectStrings(this.lang).iconsTab, projectStrings(this.lang).emojiTab],
            selection: this.tab,
            palette: this.palette,
            onPick: (val: string): void => {
              this.tab = val;
            },
          });
        }
        .width('100%')
        .padding({ left: 18, right: 18, bottom: 12 });

        if (!this.draftOnly && !this.hostOnline()) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
            Text(projectStrings(this.lang).computerOffline)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.warning)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 10 });
        }

        if (this.saveError.length > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
            Text(this.saveError)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.dangerStrong)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 10 });
        }

        // Scrollable picker grid
        Scroll() {
          Column() {
            if (this.tab === 'icons') {
              this.IconsTabBody();
            } else {
              this.EmojiTabBody();
            }
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 14 });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 340 })
        .width('100%');

        // Footer: Reset + Save
        Row({ space: 10 }) {
          if (this.initialIcon !== undefined || this.draft !== undefined) {
            Button(projectStrings(this.lang).reset, { type: ButtonType.Normal })
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .backgroundColor(this.palette.subtle)
              .borderRadius(14)
              .height(44)
              .padding({ left: 18, right: 18 })
              .enabled(!this.saving && (this.draftOnly || this.hostOnline()))
              .opacity(this.draftOnly || this.hostOnline() ? 1 : 0.45)
              .onClick((): void => {
                if (this.draftOnly) {
                  void this.submit(null);
                } else if (this.initialIcon !== undefined) {
                  void this.submit(null);
                } else {
                  this.draft = undefined;
                  this.selectedColor = undefined;
                  this.emojiInput = '';
                }
              });
          }

          Button({ type: ButtonType.Normal }) {
            Row({ space: 8 }) {
              if (this.saving) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.onFill,
                  dotGridSize: 12,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              Text(projectStrings(this.lang).save)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill);
            }
            .alignItems(VerticalAlign.Center);
          }
          .backgroundColor(this.palette.control)
          .borderRadius(14)
          .height(44)
          .layoutWeight(1)
          .enabled(!this.saving && (this.draftOnly || this.hostOnline()) && this.isDirty())
          .opacity(!this.saving && (this.draftOnly || this.hostOnline()) && this.isDirty() ? 1 : 0.45)
          .onClick((): void => {
            void this.submit(this.draft ?? null);
          });
        }
        .width('100%')
        .padding({ left: 18, right: 18, top: 10, bottom: 24 + this.bottomInset })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: -6 });
    }
    .width('100%')
    .height('100%');
  }
}
