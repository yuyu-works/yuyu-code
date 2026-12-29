
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  ownRelayDisplayName,
  ownRelayKeyTail,
  parseOwnRelayDiscoveryLink,
} from '@yuyu/kit';
import type { OwnRelayDiscoveryLink } from '@yuyu/kit';
import {
  emptyOwnRelayComputers,
  OWN_RELAY_COMPUTERS_KEY,
  OwnRelayComputersState,
  OwnRelayEntryDiscoveryStatus,
} from '../state/AccountComputers';
import type { AppStore } from '../state/AppStore';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import {
  emptyOwnRelayDiscoverySummary,
  OWN_RELAY_DISCOVERY_LIST_KEY,
  OWN_RELAY_DISCOVERY_SUMMARY_KEY,
  OwnRelayDiscoveryEntry,
  OwnRelayDiscoverySummary,
} from '../state/OwnRelayDiscoveryStore';
import type { ThemePalette } from '../theme/Palette';
import { relayComboStrings } from '../theme/RelayComboStrings';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ownRelayGuideLabelText, ownRelayGuideUrl } from '../yuyu/YuyuOwnRelayText';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

const MAX_DISCOVERY_LINKS: number = 8;

@Component
export struct OwnRelayDiscoveryCard {
  @StorageLink(OWN_RELAY_DISCOVERY_SUMMARY_KEY) summary: OwnRelayDiscoverySummary = emptyOwnRelayDiscoverySummary();
  @StorageLink(OWN_RELAY_DISCOVERY_LIST_KEY) entries: OwnRelayDiscoveryEntry[] = [];
  @StorageLink(OWN_RELAY_COMPUTERS_KEY) ownDevices: OwnRelayComputersState = emptyOwnRelayComputers();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop compact: boolean = false;
  onSaved?: () => void;

  @State expanded: boolean = false;
  @State adding: boolean = false;
  @State linkDraft: string = '';
  @State aliasDraft: string = '';
  @State saving: boolean = false;
  @State errorText: string = '';

  private preview(): OwnRelayDiscoveryLink | undefined {
    const trimmed = this.linkDraft.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    return parseOwnRelayDiscoveryLink(trimmed);
  }

  private displayEntries(): OwnRelayDiscoveryEntry[] {
    if (this.entries.length > 0) {
      return this.entries;
    }
    if (this.summary.configured && this.summary.url.length > 0) {
      return [{
        id: 'default',
        url: this.summary.url,
        label: this.summary.label,
        name: '',
        pin: this.summary.pin,
        pinned: this.summary.pinned,
        keyTail: this.summary.keyTail,
        addedAt: 0,
      }];
    }
    return [];
  }

  private entryStatusOf(id: string): OwnRelayEntryDiscoveryStatus | undefined {
    const list = this.ownDevices.entries;
    if (list === undefined) return undefined;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return undefined;
  }

  private isEditorVisible(): boolean {
    if (this.adding) {
      return true;
    }
    if (!this.summary.configured) {
      return !this.compact || this.expanded;
    }
    return false;
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      const text = data.getPrimaryText();
      if (text !== undefined && text !== null && text.trim().length > 0) {
        this.linkDraft = text.trim();
        this.errorText = '';
      }
    } catch {
    }
  }

  private openGuide(): void {
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      openGuardedExternalLink(ctx, ownRelayGuideUrl(this.strings.language), this.strings.language, { appLinkingOnly: false });
    } catch {
    }
  }

  private async handleSave(): Promise<void> {
    const raw = this.linkDraft.trim();
    if (raw.length === 0 || this.saving) {
      return;
    }
    this.saving = true;
    this.errorText = '';
    try {
      const result = await this.store.addOwnRelayDiscoveryLink(raw, this.aliasDraft.trim());
      if (result.ok) {
        this.linkDraft = '';
        this.aliasDraft = '';
        this.adding = false;
        this.expanded = false;
        if (this.onSaved !== undefined) {
          this.onSaved();
        }
      } else if (result.error === 'storage') {
        this.errorText = this.strings.ownDiscStorageFailed;
      } else if (result.error === 'limit_reached') {
        this.errorText = relayComboStrings(this.strings.language).ownDiscLimitReached;
      } else {
        this.errorText = this.strings.ownDiscInvalidLink;
      }
    } finally {
      this.saving = false;
    }
  }

  private async handleRemoveEntry(id: string): Promise<void> {
    if (this.saving) {
      return;
    }
    this.saving = true;
    this.errorText = '';
    try {
      await this.store.removeOwnRelayDiscoveryLink(id);
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private EditorBlock() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.strings.ownDiscConfigSubtitle)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(18, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .layoutWeight(1);
        PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.subtle)
          .borderRadius(8)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
            if (result === PasteButtonOnClickResult.SUCCESS) {
              void this.pasteFromClipboard();
            }
          });
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      if (!this.summary.configured && this.displayEntries().length === 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'book', iconSize: 15, tint: this.palette.control });
          Text(ownRelayGuideLabelText(this.strings.language))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .layoutWeight(1);
          YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.faint });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.compact ? this.palette.card : this.palette.subtle)
        .borderRadius(10)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .accessibilityGroup(true)
        .accessibilityText(ownRelayGuideLabelText(this.strings.language))
        .stateStyles({
          pressed: { .backgroundColor(this.palette.hover) },
          normal: { .backgroundColor(this.compact ? this.palette.card : this.palette.subtle) },
        })
        .onClick(() => {
          this.openGuide();
        });
      }

      TextInput({
        placeholder: relayComboStrings(this.strings.language).ownDiscAliasPlaceholder,
        text: this.aliasDraft,
      })
        .height(40)
        .maxLength(64)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .padding({ left: 12, right: 12 })
        .enabled(!this.saving)
        .onChange((val: string) => {
          this.aliasDraft = val;
        });

      TextInput({ placeholder: this.strings.ownDiscLinkPlaceholder, text: this.linkDraft })
        .height(44)
        .fontFamily(MONO_FONT_FAMILY)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .padding({ left: 12, right: 12 })
        .enabled(!this.saving)
        .onChange((val: string) => {
          this.linkDraft = val;
          this.errorText = '';
        });

      if (this.preview() !== undefined) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 15, tint: this.palette.success });
          Text(ownRelayDisplayName(this.preview()!.url))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
          if (ownRelayKeyTail(this.preview()!.accessKey).length > 0) {
            Text(`••••${ownRelayKeyTail(this.preview()!.accessKey)}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
          if (this.preview()!.pin !== undefined) {
            Text(this.strings.raOwnCertPinned)
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.success)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .backgroundColor(this.palette.successTint)
              .borderRadius(999);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(17.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Row({ space: 8 }) {
        if (this.adding || (this.compact && this.expanded && !this.summary.configured)) {
          Button(this.strings.actionCancel)
            .height(40)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .padding({ left: 14, right: 14 })
            .enabled(!this.saving)
            .onClick(() => {
              this.linkDraft = '';
              this.aliasDraft = '';
              this.errorText = '';
              this.adding = false;
              this.expanded = false;
            });
        }
        Button() {
          Row({ space: 6 }) {
            if (this.saving) {
              TurnDots({
                color: this.palette.primaryInk,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.strings.ownDiscSave)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
        }
        .height(40)
        .layoutWeight(1)
        .backgroundColor(this.linkDraft.trim().length > 0 ? this.palette.primaryBg : this.palette.disabled)
        .borderRadius(10)
        .enabled(this.linkDraft.trim().length > 0 && !this.saving)
        .onClick(() => {
          void this.handleSave();
        });
      }
      .width('100%');
    }
    .width('100%');
  }

  build() {
    Column({ space: 0 }) {
      if (this.compact && !this.summary.configured && !this.expanded) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'relay', iconSize: 18, tint: this.palette.iconInk });
          Column({ space: 2 }) {
            Text(this.strings.ownDiscConfigureEntry)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.strings.ownDiscConfigureHint)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-down', iconSize: 15, tint: this.palette.faint });
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 11, bottom: 11 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .onClick(() => {
          this.expanded = true;
        });
      } else {
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            YuyuIcon({
              icon: 'relay',
              iconSize: 19,
              tint: this.summary.configured ? this.palette.success : this.palette.iconInk,
            });
            Text(this.strings.ownDiscConfigTitle)
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            if (this.displayEntries().length > 0) {
              Text(relayComboStrings(this.strings.language).ownDiscLinksCount
                .replace('%d', String(this.displayEntries().length)))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.displayEntries().length > 0) {
            Column({ space: 0 }) {
              ForEach(this.displayEntries(), (entry: OwnRelayDiscoveryEntry, index: number) => {
                if (index > 0) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                }
                Row({ space: 10 }) {
                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(entry.name.length > 0 ? entry.name : entry.label)
                        .fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontFamily(entry.name.length > 0 ? '' : MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .flexShrink(1);
                      if (entry.pinned) {
                        Text(this.strings.raOwnCertPinned)
                          .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.success)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .backgroundColor(this.palette.successTint)
                          .borderRadius(999);
                      }
                      if (this.entryStatusOf(entry.id)?.status === 'ready') {
                        Text(relayComboStrings(this.strings.language).ownDiscHostsFound
                          .replace('%d', String(this.entryStatusOf(entry.id)!.count)))
                          .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.entryStatusOf(entry.id)!.count > 0 ? this.palette.success : this.palette.ink2)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .backgroundColor(this.entryStatusOf(entry.id)!.count > 0
                            ? this.palette.successTint : this.palette.subtle)
                          .borderRadius(999);
                      }
                    }
                    .alignItems(VerticalAlign.Center);

                    Row({ space: 8 }) {
                      if (entry.name.length > 0) {
                        Text(entry.label)
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .flexShrink(1);
                      }
                      Text(`${this.strings.ownDiscKeyLabel} ${entry.keyTail.length > 0 ? `••••${entry.keyTail}` : '••••'}`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3);
                    }
                    .alignItems(VerticalAlign.Center);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  Text(relayComboStrings(this.strings.language).ownDiscRemoveEntry)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.dangerStrong)
                    .padding({ left: 9, right: 9, top: 4, bottom: 4 })
                    .backgroundColor(this.palette.dangerTint)
                    .borderRadius(8)
                    .enabled(!this.saving)
                    .onClick(() => {
                      void this.handleRemoveEntry(entry.id);
                    });
                }
                .width('100%')
                .padding({ top: 9, bottom: 9 })
                .alignItems(VerticalAlign.Center);
              }, (entry: OwnRelayDiscoveryEntry) => `${entry.id}/${entry.url}/${entry.name}/${entry.keyTail}/${entry.pinned}/${this.entryStatusOf(entry.id)?.count ?? -1}`);
            }
            .width('100%');

            if (!this.adding && this.displayEntries().length < MAX_DISCOVERY_LINKS) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'plus', iconSize: 14, tint: this.palette.control });
                Text(relayComboStrings(this.strings.language).ownDiscAddLink)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 9, bottom: 9 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onClick(() => {
                this.adding = true;
                this.errorText = '';
              });
            }
          }

          if (this.isEditorVisible()) {
            this.EditorBlock();
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 13 })
        .backgroundColor(this.compact ? this.palette.subtle : this.palette.card)
        .borderRadius(this.compact ? 14 : 15)
        .border({ width: 0.5, color: this.palette.line });

        if (!this.compact) {
          Text(relayComboStrings(this.strings.language).ownDiscIsolatedFooter)
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12, top: 7 })
            .width('100%');
        }
      }
    }
    .width('100%');
  }
}
