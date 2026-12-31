// Creator "Your Page" opened from the top-bar account avatar (matching m-hos-you.png & y5-signedout.png):
// - Signed-out state: clear 3-card pitch + Sign in CTA
// - Signed-in state: Profile card (avatar initial, name, @handle, Since date, Edit profile, View public page),
//   3-column stats strip, Needs you card (Fix in a session + Review and publish / Discard drafts),
//   Your listings card -> MarketplaceListingManagePage, and + Publish -> MarketplacePublishSheet.

import { marketControls } from '../yuyu/YuyuMarketText';
import {
  buildFixListingPrompt,
  computeAvatarInitial,
  formatCompactInstalls,
  formatItemKindFull,
  formatShortMarketDate,
  marketplaceReviewStatusLabel,
} from '@yuyu/kit';
import type {
  MarketplacePublishedItem,
  MarketplacePublishedResult,
} from '@yuyu/kit';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarketplacePublishSheet } from '../components/MarketplacePublishSheet';
import {
  MarketItemTile,
  MarketStatusPill,
  MarketWarnTag,
} from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import { MarketplaceListingManagePage } from './MarketplaceListingManagePage';
import type { AppStore } from '../state/AppStore';
import type { ListingChangePayload } from '../state/MarketplaceProtocol';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';

interface SavedListingGuard {
  id: string;
  updatedAt: string;
  patch: ListingChangePayload;
}

function listingMatchesPatch(item: MarketplacePublishedItem, patch: ListingChangePayload): boolean {
  if (patch.name !== undefined && item.name.trim() !== patch.name) return false;
  if (patch.description !== undefined && item.description.trim() !== patch.description) return false;
  if (patch.about !== undefined && (item.about ?? '').trim() !== patch.about) return false;
  if (patch.visibility !== undefined && item.visibility !== patch.visibility) return false;
  return true;
}

function isFreshListStale(fresh: MarketplacePublishedItem, guard: SavedListingGuard): boolean {
  if (guard.updatedAt.length > 0 && fresh.updatedAt.length > 0) {
    const freshMs = Date.parse(fresh.updatedAt);
    const savedMs = Date.parse(guard.updatedAt);
    if (!Number.isNaN(freshMs) && !Number.isNaN(savedMs)) {
      if (freshMs < savedMs) return true;
      if (freshMs > savedMs) return false;
    } else if (fresh.updatedAt !== guard.updatedAt) {
      return !listingMatchesPatch(fresh, guard.patch);
    }
  }
  return !listingMatchesPatch(fresh, guard.patch);
}

@Component
export struct MarketplaceYouPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop windows: boolean = false;
  @Prop @Watch('syncSelectedListing') publishedResult: MarketplacePublishedResult | null = null;
  @Prop @Watch('clearPublisher') publisherRevision: number = 0;
  @Prop publishingState: string = 'failed';
  verifyPublisher: (revision: number) => Promise<boolean> = async () => false;
  @Prop loading: boolean = false;
  @State private refreshing: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onReload: () => Promise<void> = async () => {};
  onOpenSignIn: () => void = () => {};
  onOpenPublicPage: (handle: string, displayName: string, official: boolean) => void = () => {};
  onStartNewSession: (hostId: string, prompt: string, projectPath?: string) => void = () => {};

  @State private selectedListing: MarketplacePublishedItem | null = null;
  private pendingSavedListing: SavedListingGuard | null = null;
  @State private publishSheetOpen: boolean = false;
  @State private publishInitialPath: string = '';
  @State private publishDraftId: string = '';
  @State private editHandleOpen: boolean = false;
  @State private handleDraft: string = '';
  @State private savingHandle: boolean = false;

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private displayName(): string {
    const fromResult = this.publishedResult?.accountName;
    if (fromResult !== null && fromResult !== undefined && fromResult.length > 0) return fromResult;
    if (this.publishedResult?.publisherHandle !== null && this.publishedResult?.publisherHandle !== undefined) {
      return `@${this.publishedResult.publisherHandle}`;
    }
    return this.publishedResult?.accountEmail ?? this.ms().youPageTitle;
  }

  private handleText(): string {
    return this.publishedResult?.publisherHandle ?? '';
  }

  private avatarInitial(): string {
    return computeAvatarInitial(
      this.publishedResult?.accountName ?? null,
      this.publishedResult?.publisherHandle ?? null,
      this.publishedResult?.accountEmail ?? null,
    );
  }

  private totalInstalls(): number {
    if (this.publishedResult === null) return 0;
    let total = 0;
    for (let i = 0; i < this.publishedResult.items.length; i++) {
      total += this.publishedResult.items[i].installsTotal;
    }
    return total;
  }

  private weekInstalls(): number {
    if (this.publishedResult === null) return 0;
    let total = 0;
    for (let i = 0; i < this.publishedResult.items.length; i++) {
      total += this.publishedResult.items[i].installsWeek;
    }
    return total;
  }

  private rejectedItems(): MarketplacePublishedItem[] {
    if (this.publishedResult === null) return [];
    const out: MarketplacePublishedItem[] = [];
    for (let i = 0; i < this.publishedResult.items.length; i++) {
      const it = this.publishedResult.items[i];
      if (it.reviewStatus === 'not_approved' || it.reviewStatus === 'taken_down') {
        out.push(it);
      }
    }
    return out;
  }

  private drafts(): MarketplacePublishedItem[] {
    return this.publishedResult?.drafts ?? [];
  }

  private hasNeedsYou(): boolean {
    return this.rejectedItems().length > 0 || this.drafts().length > 0;
  }

  private clearPublisher(): void {
    this.publishInitialPath = '';
    this.publishDraftId = '';
    this.publishSheetOpen = false;
    this.editHandleOpen = false;
    this.handleDraft = '';
    this.selectedListing = null;
    this.pendingSavedListing = null;
  }

  private selectListing(item: MarketplacePublishedItem): void {
    if (this.pendingSavedListing !== null && this.pendingSavedListing.id !== item.id) {
      this.pendingSavedListing = null;
    }
    this.selectedListing = item;
  }

  private recordListingUpdate(
    updated: MarketplacePublishedItem,
    patch: ListingChangePayload,
    savedAt: string,
  ): void {
    this.selectedListing = updated;
    const prev = this.pendingSavedListing;
    const merged: ListingChangePayload = {};
    if (prev !== null && prev.id === updated.id) {
      if (prev.patch.name !== undefined) merged.name = prev.patch.name;
      if (prev.patch.description !== undefined) merged.description = prev.patch.description;
      if (prev.patch.about !== undefined) merged.about = prev.patch.about;
      if (prev.patch.visibility !== undefined) merged.visibility = prev.patch.visibility;
    }
    if (patch.name !== undefined) merged.name = patch.name;
    if (patch.description !== undefined) merged.description = patch.description;
    if (patch.about !== undefined) merged.about = patch.about;
    if (patch.visibility !== undefined) merged.visibility = patch.visibility;
    this.pendingSavedListing = {
      id: updated.id,
      updatedAt: savedAt,
      patch: merged,
    };
  }

  private syncSelectedListing(): void {
    if (this.selectedListing === null || this.publishedResult === null) return;
    const targetId = this.selectedListing.id;
    const items = this.publishedResult.items;
    let fresh: MarketplacePublishedItem | null = null;
    for (let i = 0; i < items.length; i++) {
      if (items[i].id === targetId) {
        fresh = items[i];
        break;
      }
    }
    if (fresh === null) return;
    const guard = this.pendingSavedListing;
    if (guard !== null && guard.id === targetId) {
      if (isFreshListStale(fresh, guard)) return;
      this.pendingSavedListing = null;
    }
    this.selectedListing = fresh;
  }

  private async openPublishFlow(path: string = '', draftId: string = ''): Promise<void> {
    if (!await this.verifyPublisher(this.publisherRevision)) return;
    this.publishInitialPath = path;
    this.publishDraftId = draftId;
    this.publishSheetOpen = true;
  }

  private async discardDraft(draftId: string): Promise<void> {
    try {
      if (!await this.verifyPublisher(this.publisherRevision)) return;
      await this.store.discardMarketDraft(this.hostId, draftId);
      void this.onReload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    }
  }

  private async saveHandle(): Promise<void> {
    const cleaned = this.handleDraft.trim().replace(/^@/, '');
    if (cleaned.length < 3 || this.savingHandle) return;
    this.savingHandle = true;
    try {
      if (!await this.verifyPublisher(this.publisherRevision)) return;
      await this.store.setPublisherHandle(this.hostId, cleaned);
      this.editHandleOpen = false;
      this.store.showToast(this.ms().youHandleSavedToast);
      void this.onReload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.savingHandle = false;
    }
  }

  private listingStatusFg(item: MarketplacePublishedItem): string {
    if (item.reviewStatus === 'published') return this.palette.success;
    if (item.reviewStatus === 'not_approved' || item.reviewStatus === 'taken_down') return this.palette.danger;
    if (item.reviewStatus === 'in_review') return this.palette.warning;
    return this.palette.ink3;
  }

  private listingStatusBg(item: MarketplacePublishedItem): string {
    if (item.reviewStatus === 'published') return this.palette.successTint;
    if (item.reviewStatus === 'not_approved' || item.reviewStatus === 'taken_down') return this.palette.dangerTint;
    if (item.reviewStatus === 'in_review') return this.palette.warningTint;
    return this.palette.subtle;
  }

  @Builder
  private PublishSheetBuilder() {
    MarketplacePublishSheet({
      revision: this.publisherRevision,
      verifyPublisher: this.verifyPublisher,
      store: this.store,
      hostId: this.hostId,
      hostName: this.hostName,
      windows: this.windows,
      initialPath: this.publishInitialPath,
      initialDraftId: this.publishDraftId,
      existingHandle: this.handleText(),
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.textSizeIndex,
      onPublished: (): void => {
        void this.onReload();
      },
      onClose: (): void => {
        this.publishSheetOpen = false;
      },
    });
  }

  @Builder
  private EditHandleSheet() {
    Column({ space: 14 }) {
      Row() {
        Text(this.ms().youEditHandleTitle)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
        .accessibilityText(this.ms().detailClose)
        .onClick((): void => {
          this.editHandleOpen = false;
        });
      }
      .width('100%');

      TextInput({ text: this.handleDraft, placeholder: this.ms().youEditHandlePlaceholder })
        .placeholderColor(this.palette.faint)
        .height(44)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .padding({ left: 14, right: 14 })
        .onChange((val: string): void => {
          this.handleDraft = val;
        });

      Text(this.ms().youEditHandleHint)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3);

      Column({ space: 10 }) {
        Button(this.ms().actionSave)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(!this.savingHandle && this.handleDraft.trim().length >= 3 ? this.palette.onFill : '#FFFFFF')
          .backgroundColor(!this.savingHandle && this.handleDraft.trim().length >= 3 ? this.palette.control : this.palette.disabled)
          .enabled(!this.savingHandle && this.handleDraft.trim().length >= 3)
          .onClick((): void => {
            void this.saveHandle();
          });
        Button(this.ms().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.editHandleOpen = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 18, bottom: 26 })
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.desk);
  }

  build() {
    if (this.selectedListing !== null) {
      MarketplaceListingManagePage({
        revision: this.publisherRevision,
        verifyPublisher: this.verifyPublisher,
        store: this.store,
        hostId: this.hostId,
        hostName: this.hostName,
        listing: this.selectedListing,
        palette: this.palette,
        strings: this.strings,
        textSizeIndex: this.textSizeIndex,
        onBack: (): void => {
          this.selectedListing = null;
          this.pendingSavedListing = null;
        },
        onListingUpdated: (updated: MarketplacePublishedItem, patch: ListingChangePayload, savedAt: string): void => {
          this.recordListingUpdate(updated, patch, savedAt);
        },
        onChanged: (): void => {
          void this.onReload();
        },
        onPublishNewVersion: (originPath: string): void => {
          this.selectedListing = null;
          this.pendingSavedListing = null;
          void this.openPublishFlow(originPath, '');
        },
        onFixInSession: (hId: string, prompt: string, projectPath?: string): void => {
          this.selectedListing = null;
          this.pendingSavedListing = null;
          this.onStartNewSession(hId, prompt, projectPath);
        },
      });
    } else {
      this.PublisherView();
    }
  }

  private async refreshPublished(): Promise<void> {
    try {
      if (!this.loading) await this.onReload();
    } finally {
      this.refreshing = false;
    }
  }

  @Builder
  private PublisherView() {
    Refresh({ refreshing: $$this.refreshing }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          Button({ type: ButtonType.Circle }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(40)
          .height(40)
          .backgroundColor(this.palette.card)
          .onClick((): void => this.onBack());

          Text(this.ms().youPageTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .textAlign(TextAlign.Center);

          if (this.publishedResult !== null && this.publishedResult.signedIn) {
            Button(this.ms().youPublishAction)
              .type(ButtonType.Capsule)
              .height(34)
              .padding({ left: 14, right: 14 })
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .onClick((): void => { void this.openPublishFlow('', ''); });
          } else {
            Column().width(40).height(40);
          }
        }
        .width('100%')
        .height(56)
        .padding({ left: 16, right: 16 })
        .alignItems(VerticalAlign.Center);

        if (this.loading && this.publishedResult === null) {
          Column() {
            TurnDots({ color: this.palette.ink3 });
          }
          .width('100%')
          .padding({ top: 72 })
          .alignItems(HorizontalAlign.Center)
          .layoutWeight(1);
        } else if (this.publishedResult === null && this.publishingState !== 'signedOut') {
          Column({ space: 14 }) {
            Text(this.publishingState === 'denied' ? marketControls(this.strings.language).youCannotPublish : marketControls(this.strings.language).youReadFailed)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .textAlign(TextAlign.Center);
            Button(this.ms().youCheckSignInStatus)
              .backgroundColor(this.palette.subtle)
              .fontColor(this.palette.ink)
              .onClick((): void => { void this.onReload(); });
          }.padding(24).width('100%');
        } else if (this.publishedResult === null || !this.publishedResult.signedIn) {
          // Signed-out computer guide (matching g10-market/notes.html & iOS MarketYouPage.swift)
          Scroll() {
            Column({ space: 14 }) {
              Column({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'user', iconSize: 28, tint: this.palette.ink2 });
                }
                .width(68)
                .height(68)
                .borderRadius(34)
                .backgroundColor(this.palette.subtle);

                Text(this.ms().youSignedOutTitle)
                  .fontSize(scaledFont(20, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink)
                  .textAlign(TextAlign.Center);
                Text(this.ms().youSignedOutHostBody.replace(
                  '{host}',
                  this.hostName.length > 0 ? this.hostName : (this.strings.language === 'zh-CN' ? '这台电脑' : 'your computer'),
                ))
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center)
                  .lineHeight(20);
                Button(this.ms().youCheckSignInStatus)
                  .type(ButtonType.Capsule)
                  .width('100%')
                  .height(42)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .onClick((): void => { void this.onReload(); });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Center)
              .padding({ left: 20, right: 20, top: 22, bottom: 20 })
              .borderRadius(20)
              .backgroundColor(this.palette.card);

              Column({ space: 12 }) {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'globe', iconSize: 17, tint: this.palette.iconInk });
                  Text(this.ms().publishedBenefitPublic)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);

                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'lock', iconSize: 17, tint: this.palette.iconInk });
                  Text(this.ms().publishedBenefitPrivate)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);

                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'shield-check', iconSize: 17, tint: this.palette.iconInk });
                  Text(this.ms().publishedBenefitReview)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
              }
              .width('100%')
              .padding(16)
              .borderRadius(20)
              .backgroundColor(this.palette.card);
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 6, bottom: 32 + this.bottomInset });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .scrollBar(BarState.Off);
        } else {
          // Signed-in creator view (m-hos-you.png)
          Scroll() {
            Column({ space: 16 }) {
              // 1. Profile card (no fabricated bio)
              Column({ space: 14 }) {
                Row({ space: 14 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    if (this.avatarInitial().length > 0) {
                      Text(this.avatarInitial())
                        .fontSize(scaledFont(22, this.textSizeIndex))
                        .fontWeight(FontWeight.Bold)
                        .fontColor('#FFFFFF');  // color-role: the fallback avatar keeps its white mark
                    } else {
                      YuyuIcon({ icon: 'user', iconSize: 24, tint: '#FFFFFF' });  // color-role: the fallback avatar keeps its white mark
                    }
                  }
                  .width(56)
                  .height(56)
                  .borderRadius(28)
                  .backgroundColor(this.palette.control);

                  Column({ space: 3 }) {
                    Text(this.displayName())
                      .fontSize(scaledFont(19, this.textSizeIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontColor(this.palette.ink)
                      .maxLines(1);
                    if (this.handleText().length > 0) {
                      Text(`@${this.handleText()}`)
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontColor(this.palette.ink2);
                    }
                    if ((this.publishedResult.publisherSince ?? '').length > 0) {
                      Text(this.ms().publisherSincePrefix.replace(
                        '{date}',
                        formatShortMarketDate(this.publishedResult.publisherSince, this.strings.language),
                      ))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%');

                Row({ space: 10 }) {
                  Button(this.ms().youEditProfile)
                    .type(ButtonType.Capsule)
                    .height(36)
                    .layoutWeight(1)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .onClick((): void => {
                      this.handleDraft = this.handleText();
                      this.editHandleOpen = true;
                    });
                  if (this.handleText().length > 0) {
                    Button(this.ms().youViewPublicPage)
                      .type(ButtonType.Capsule)
                      .height(36)
                      .layoutWeight(1)
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.controlTint)
                      .onClick((): void => {
                        this.onOpenPublicPage(this.handleText(), `@${this.handleText()}`, false);
                      });
                  }
                }
                .width('100%');
              }
              .width('100%')
              .padding(16)
              .borderRadius(20)
              .backgroundColor(this.palette.card);

              // 2. 3-column stats strip
              Row({ space: 0 }) {
                Column({ space: 2 }) {
                  Text(String(this.publishedResult.items.length))
                    .fontSize(scaledFont(17, this.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink);
                  Text(this.ms().publishedCountLabel)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);

                Column().width(0.5).height(26).backgroundColor(this.palette.lineSubtle);

                Column({ space: 2 }) {
                  Text(String(this.totalInstalls()))
                    .fontSize(scaledFont(17, this.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink);
                  Text(this.ms().publishedTotalInstalls)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);

                Column().width(0.5).height(26).backgroundColor(this.palette.lineSubtle);

                Column({ space: 2 }) {
                  Text(String(this.weekInstalls()))
                    .fontSize(scaledFont(17, this.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink);
                  Text(this.ms().publishedWeekInstalls)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);
              }
              .width('100%')
              .padding({ top: 14, bottom: 14, left: 8, right: 8 })
              .borderRadius(20)
              .backgroundColor(this.palette.card);

              // 3. Needs you card (no left accent stripe)
              if (this.hasNeedsYou()) {
                Column({ space: 6 }) {
                  Text(this.ms().youNeedsYouTitle)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });

                  Column({ space: 0 }) {
                    ForEach(this.rejectedItems(), (item: MarketplacePublishedItem, idx: number) => {
                      if (idx > 0) {
                        Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                      }
                      Column({ space: 8 }) {
                        Row({ space: 10 }) {
                          MarketItemTile({
                            kind: item.kind,
                            iconDataUrl: item.iconDataUrl ?? '',
                            title: item.name,
                            tileSize: 36,
                            palette: this.palette,
                          });
                          Column({ space: 2 }) {
                            Text(item.name)
                              .fontSize(scaledFont(15, this.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink);
                            MarketWarnTag({
                              text: item.reviewDetail ?? (item.reviewStatus === 'taken_down'
                                ? this.ms().youTakenDownLabel
                                : this.ms().youRefusedLabel),
                              palette: this.palette,
                              textSizeIndex: this.textSizeIndex,
                            });
                          }
                          .alignItems(HorizontalAlign.Start)
                          .layoutWeight(1);
                        }
                        .width('100%')
                        .onClick((): void => {
                          this.selectListing(item);
                        });

                        Button(this.ms().youFixInSession)
                          .type(ButtonType.Capsule)
                          .width('100%')
                          .height(34)
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.onFill)
                          .backgroundColor(this.palette.control)
                          .onClick((): void => {
                            const prompt = buildFixListingPrompt(
                              item.name,
                              item.reviewDetail,
                              item.originPath ?? null,
                              this.strings.language,
                            );
                            this.onStartNewSession(this.hostId, prompt, item.originPath ?? undefined);
                          });
                      }
                      .width('100%')
                      .padding(14);
                    }, (item: MarketplacePublishedItem): string => `rej-${item.id}`);

                    ForEach(this.drafts(), (draft: MarketplacePublishedItem, idx: number) => {
                      if (idx > 0 || this.rejectedItems().length > 0) {
                        Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                      }
                      Column({ space: 8 }) {
                        Row({ space: 10 }) {
                          MarketItemTile({
                            kind: draft.kind,
                            title: draft.name,
                            tileSize: 36,
                            palette: this.palette,
                          });
                          Column({ space: 2 }) {
                            Text(draft.name)
                              .fontSize(scaledFont(15, this.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink);
                            Text(draft.reviewDetail ?? this.ms().youDraftLabel)
                              .fontSize(scaledFont(12.5, this.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(1);
                          }
                          .alignItems(HorizontalAlign.Start)
                          .layoutWeight(1);
                        }
                        .width('100%');

                        Row({ space: 8 }) {
                          Button(this.ms().youReviewAndPublish)
                            .type(ButtonType.Capsule)
                            .height(34)
                            .layoutWeight(1)
                            .fontSize(scaledFont(13.5, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.onFill)
                            .backgroundColor(this.palette.control)
                            .onClick((): void => {
                              void this.openPublishFlow(draft.draftPath ?? '', draft.draftId ?? draft.id);
                            });
                          Button(this.ms().youDiscardDraft)
                            .type(ButtonType.Capsule)
                            .height(34)
                            .padding({ left: 14, right: 14 })
                            .fontSize(scaledFont(13, this.textSizeIndex))
                            .fontColor(this.palette.danger)
                            .backgroundColor(this.palette.subtle)
                            .onClick((): void => {
                              void this.discardDraft(draft.draftId ?? draft.id);
                            });
                        }
                        .width('100%');
                      }
                      .width('100%')
                      .padding(14);
                    }, (draft: MarketplacePublishedItem): string => `draft-${draft.id}`);
                  }
                  .width('100%')
                  .borderRadius(20)
                  .backgroundColor(this.palette.card)
                  .clip(true);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }

              // 4. Your listings
              Column({ space: 6 }) {
                Text(this.ms().youYourListingsTitle)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                if (this.publishedResult.items.length === 0) {
                  Column({ space: 10 }) {
                    Text(this.ms().publishedEmpty)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2);
                    Text(this.ms().publishedEmptyHint)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .textAlign(TextAlign.Center);
                    Button(this.ms().youPublishAction)
                      .type(ButtonType.Capsule)
                      .height(38)
                      .padding({ left: 20, right: 20 })
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.onFill)
                      .backgroundColor(this.palette.control)
                      .onClick((): void => { void this.openPublishFlow('', ''); });
                  }
                  .width('100%')
                  .padding(24)
                  .borderRadius(20)
                  .backgroundColor(this.palette.card)
                  .alignItems(HorizontalAlign.Center);
                } else {
                  Column({ space: 0 }) {
                    ForEach(this.publishedResult.items, (pub: MarketplacePublishedItem, idx: number) => {
                      if (idx > 0) {
                        Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 66 });
                      }
                      Row({ space: 12 }) {
                        MarketItemTile({
                          kind: pub.kind,
                          iconDataUrl: pub.iconDataUrl ?? '',
                          title: pub.name,
                          tileSize: 40,
                          palette: this.palette,
                        });
                        Column({ space: 3 }) {
                          Text(pub.name)
                            .fontSize(scaledFont(15, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1);
                          Row({ space: 6 }) {
                            MarketStatusPill({
                              label: marketplaceReviewStatusLabel(pub.reviewStatus, this.strings.language),
                              fgColor: this.listingStatusFg(pub),
                              bgColor: this.listingStatusBg(pub),
                              textSizeIndex: this.textSizeIndex,
                            });
                            Text(formatItemKindFull(pub.kind, this.strings.language))
                              .fontSize(scaledFont(12, this.textSizeIndex))
                              .fontColor(this.palette.ink3);
                            if (pub.installsTotal > 0) {
                              Text(`· ${formatCompactInstalls(pub.installsTotal, this.strings.language)}`)
                                .fontSize(scaledFont(12, this.textSizeIndex))
                                .fontColor(this.palette.ink3);
                            }
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);

                        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
                      }
                      .width('100%')
                      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                      .alignItems(VerticalAlign.Center)
                      .opacity(pub.visibility === 'unlisted' ? 0.72 : 1)
                      .onClick((): void => {
                        this.selectListing(pub);
                      });
                    }, (pub: MarketplacePublishedItem): string => pub.id);
                  }
                  .width('100%')
                  .borderRadius(20)
                  .backgroundColor(this.palette.card)
                  .clip(true);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .scrollBar(BarState.Off);
        }

        Column().width(0).height(0).bindSheet($$this.publishSheetOpen, this.PublishSheetBuilder, {
          height: SheetSize.LARGE,
          showClose: false,
          backgroundColor: this.palette.desk,
        });
        Column().width(0).height(0).bindSheet($$this.editHandleOpen, this.EditHandleSheet, {
          height: SheetSize.FIT_CONTENT,
          showClose: false,
          backgroundColor: this.palette.desk,
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%')
    .onRefreshing((): void => { void this.refreshPublished(); });
  }
}
