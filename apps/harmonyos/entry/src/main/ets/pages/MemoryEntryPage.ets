// Memory entry editor / viewer page:
// Supports creating, viewing, hydrating via `memory.get`, editing, saving, deleting,
// moving a project memory to Global, honoring provider capabilities & readOnly entries,
// and opening validated HTTPS external URLs.

import {
  canDeleteMemoryEntry,
  canMoveMemoryEntryToGlobal,
  canUpdateMemoryEntry,
  canWriteMemoryLayer,
  defaultBuiltinLayerStatus,
  isValidExternalMemoryUrl,
  MEMORY_DRAFT_BODY_CHARS,
  MEMORY_DRAFT_DESCRIPTION_CHARS,
  MEMORY_DRAFT_TITLE_CHARS,
  parseMarkdown,
} from '@yuyu/kit';
import type {
  MemoryDraft,
  MemoryEntry,
  MemoryLayerBackendStatus,
  MemoryScope,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import { HostMarkdownText } from '../components/ArtifactLinkHosts';
import { MemoryReadOnlyPill } from '../components/MemoryProviderParts';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct MemoryEntryPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop scope: MemoryScope;
  @Prop initialEntry: MemoryEntry | null = null;
  @Prop layerStatus: MemoryLayerBackendStatus | null = null;
  @Prop globalLayerStatus: MemoryLayerBackendStatus | null = null;
  @Prop providerName: string = '';
  @Prop isExternalProvider: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onSaved: () => void = () => {};

  @State loadedEntry: MemoryEntry | null = null;
  @State loadingEntry: boolean = false;
  @State titleDraft: string = '';
  @State descDraft: string = '';
  @State bodyDraft: string = '';
  @State saving: boolean = false;
  @State confirmDelete: boolean = false;
  @State confirmMoveGlobal: boolean = false;
  @State errorText: string = '';

  aboutToAppear(): void {
    if (this.initialEntry !== null) {
      this.loadedEntry = this.initialEntry;
      this.titleDraft = this.initialEntry.title;
      this.descDraft = this.initialEntry.description;
      this.bodyDraft = this.initialEntry.body;
      if (this.isExternalProvider || this.initialEntry.body.length === 0) {
        void this.hydrateEntry(this.initialEntry.id);
      }
    }
  }

  private async hydrateEntry(id: string): Promise<void> {
    this.loadingEntry = true;
    try {
      const full = await this.store.getMemory(this.hostId, this.scope, id);
      if (full !== null) {
        this.loadedEntry = full;
        this.titleDraft = full.title;
        this.descDraft = full.description;
        this.bodyDraft = full.body;
      }
    } catch {
      // Keep the list preview fields if `memory.get` fails or is unsupported.
    } finally {
      this.loadingEntry = false;
    }
  }

  private activeEntry(): MemoryEntry | null {
    return this.loadedEntry ?? this.initialEntry;
  }

  private effectiveLayerStatus(): MemoryLayerBackendStatus {
    return this.layerStatus ?? defaultBuiltinLayerStatus();
  }

  private effectiveGlobalStatus(): MemoryLayerBackendStatus {
    return this.globalLayerStatus ?? defaultBuiltinLayerStatus();
  }

  private isReadOnlyView(): boolean {
    const entry = this.activeEntry();
    if (entry === null) {
      return !canWriteMemoryLayer(this.effectiveLayerStatus());
    }
    return !canUpdateMemoryEntry(this.effectiveLayerStatus(), entry);
  }

  private canDeleteCurrent(): boolean {
    const entry = this.activeEntry();
    if (entry === null) return false;
    return canDeleteMemoryEntry(this.effectiveLayerStatus(), entry);
  }

  private canMoveCurrentToGlobal(): boolean {
    const entry = this.activeEntry();
    if (entry === null || this.scope.layer !== 'project') return false;
    return canMoveMemoryEntryToGlobal(this.effectiveLayerStatus(), this.effectiveGlobalStatus(), entry);
  }

  private validExternalUrl(): string {
    const url = this.activeEntry()?.externalUrl;
    if (url !== undefined && isValidExternalMemoryUrl(url)) {
      return url;
    }
    return '';
  }

  private canSave(): boolean {
    if (this.isReadOnlyView() || this.saving || this.loadingEntry) return false;
    return this.titleDraft.trim().length > 0 && this.bodyDraft.trim().length > 0;
  }

  private pageTitle(): string {
    const s = hostAdminStrings(this.strings.language);
    if (this.initialEntry === null) return s.memoryAddEntry;
    if (this.isReadOnlyView()) return s.memoryEntryViewTitle;
    return s.memoryEditEntry;
  }

  private async saveEntry(): Promise<void> {
    if (!this.canSave()) return;
    this.saving = true;
    this.errorText = '';
    const draft: MemoryDraft = {
      title: this.titleDraft.trim().slice(0, MEMORY_DRAFT_TITLE_CHARS),
      description: this.descDraft.trim().slice(0, MEMORY_DRAFT_DESCRIPTION_CHARS),
      body: this.bodyDraft.trim().slice(0, MEMORY_DRAFT_BODY_CHARS),
    };
    try {
      await this.store.saveMemory(this.hostId, this.scope, this.activeEntry()?.id ?? null, draft);
      showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
      this.onSaved();
      this.onBack();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed);
    } finally {
      this.saving = false;
    }
  }

  private async deleteEntry(): Promise<void> {
    const entry = this.activeEntry();
    if (entry === null || this.saving || !this.canDeleteCurrent()) return;
    this.saving = true;
    this.errorText = '';
    try {
      await this.store.removeMemory(this.hostId, this.scope, entry.id);
      this.onSaved();
      this.onBack();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).deleteFailed);
    } finally {
      this.saving = false;
    }
  }

  private async moveToGlobal(): Promise<void> {
    const entry = this.activeEntry();
    if (entry === null || this.scope.layer !== 'project' || this.saving || !this.canMoveCurrentToGlobal()) return;
    this.saving = true;
    this.errorText = '';
    try {
      await this.store.moveMemoryToGlobal(this.hostId, this.scope.project, entry.id);
      showAppToast(hostAdminStrings(this.strings.language).memoryMoveToGlobal, '', undefined, 'check-circle');
      this.onSaved();
      this.onBack();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).moveFailed);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.pageTitle(),
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 14 }) {
          if ((this.isExternalProvider && this.providerName.length > 0) ||
            (this.activeEntry() !== null && this.isReadOnlyView())) {
            Row({ space: 8 }) {
              if (this.isExternalProvider && this.providerName.length > 0) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'database', iconSize: 11, tint: this.palette.ink2 });
                  Text(this.providerName)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .padding({ left: 9, right: 9, top: 4, bottom: 4 })
                .borderRadius(999)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
              }
              if (this.activeEntry() !== null && this.isReadOnlyView()) {
                MemoryReadOnlyPill({
                  palette: this.palette,
                  language: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }
            }
            .width('100%');
          }

          if (this.loadingEntry && this.bodyDraft.length === 0) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 });
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding({ top: 20, bottom: 20 });
          } else if (this.isReadOnlyView() && this.activeEntry() !== null) {
            Column({ space: 10 }) {
              Text(this.titleDraft)
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink)
                .width('100%');
              if (this.descDraft.length > 0) {
                Text(this.descDraft)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .width('100%');
              }
              if (this.bodyDraft.trim().length > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                HostMarkdownText({
                  store: this.store,
                  hostId: this.hostId,
                  blocks: parseMarkdown(this.bodyDraft, { allowReplyCards: false }),
                  palette: this.palette,
                  language: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(16)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });
          } else {
            Column({ space: 6 }) {
              Text(hostAdminStrings(this.strings.language).memoryEntryTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              TextInput({ text: this.titleDraft, placeholder: hostAdminStrings(this.strings.language).memoryEntryTitle })
                .placeholderColor(this.palette.faint)
                .height(44).borderRadius(12).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .maxLength(MEMORY_DRAFT_TITLE_CHARS)
                .onChange((val: string): void => { this.titleDraft = val; });
            }
            .alignItems(HorizontalAlign.Start).width('100%');

            Column({ space: 6 }) {
              Text(hostAdminStrings(this.strings.language).memoryEntryDesc)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              TextInput({ text: this.descDraft, placeholder: hostAdminStrings(this.strings.language).memoryEntryDesc })
                .placeholderColor(this.palette.faint)
                .height(44).borderRadius(12).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .maxLength(MEMORY_DRAFT_DESCRIPTION_CHARS)
                .onChange((val: string): void => { this.descDraft = val; });
            }
            .alignItems(HorizontalAlign.Start).width('100%');

            Column({ space: 6 }) {
              Text(hostAdminStrings(this.strings.language).memoryEntryBody)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              TextArea({ text: this.bodyDraft, placeholder: hostAdminStrings(this.strings.language).memoryEntryBody })
                .placeholderColor(this.palette.faint)
                .height(220).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .padding(12)
                .onChange((val: string): void => { this.bodyDraft = val; });
            }
            .alignItems(HorizontalAlign.Start).width('100%');
          }

          if (this.errorText.length > 0) {
            Text(this.errorText).fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.dangerStrong).width('100%');
          }

          if (this.validExternalUrl().length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'external', iconSize: 15, tint: this.palette.control });
              Text(hostAdminStrings(this.strings.language).memoryEntryOpenExternally)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
            .width('100%')
            .height(42)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .onClick((): void => {
              const target = this.validExternalUrl();
              if (target.length > 0) {
                askLinkConfirmation(target);
              }
            });
          }

          if (!this.isReadOnlyView()) {
            Button(this.saving ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).save)
              .width('100%').height(46).borderRadius(14)
              .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
              .fontColor(this.canSave() ? this.palette.onFill : '#FFFFFF')
              .backgroundColor(this.canSave() ? this.palette.control : this.palette.disabled)
              .enabled(this.canSave())
              .onClick((): void => { void this.saveEntry(); });
          }

          if (this.canMoveCurrentToGlobal()) {
            if (this.confirmMoveGlobal) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).memoryMoveToGlobalConfirm)
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                Row({ space: 8 }) {
                  Button(hostAdminStrings(this.strings.language).cancel)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                    .onClick((): void => { this.confirmMoveGlobal = false; });
                  Button(hostAdminStrings(this.strings.language).memoryMoveToGlobal)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                    .onClick((): void => { void this.moveToGlobal(); });
                }
              }
              .padding(12).borderRadius(12).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            } else {
              Button(hostAdminStrings(this.strings.language).memoryMoveToGlobal)
                .width('100%').height(42).borderRadius(12)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => { this.confirmMoveGlobal = true; });
            }
          }

          if (this.canDeleteCurrent()) {
            if (this.confirmDelete) {
              Row({ space: 10 }) {
                Button(hostAdminStrings(this.strings.language).cancel)
                  .height(40).borderRadius(12).layoutWeight(1)
                  .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                  .onClick((): void => { this.confirmDelete = false; });
                Button(hostAdminStrings(this.strings.language).delete)
                  .height(40).borderRadius(12).layoutWeight(1)
                  .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                  .onClick((): void => { void this.deleteEntry(); });
              }.width('100%');
            } else {
              Button(hostAdminStrings(this.strings.language).delete)
                .width('100%').height(42).borderRadius(12)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                .onClick((): void => { this.confirmDelete = true; });
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
