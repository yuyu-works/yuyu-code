// Listing management page opened from Your Page (matching y2-listing.png):
// Hero + stats + real 30-day install bar chart (installsDays), rejection fix banner,
// visibility picker (Public / Only you / Unlisted), metadata editor, versions list
// with file inspection and withdraw, publish new version, and delete confirmation.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  buildFixListingPrompt,
  formatItemKindFull,
  marketplaceListingUrl,
  formatShortMarketDate,
  marketplaceReviewStatusLabel,
} from '@yuyu/kit';
import type {
  MarketplacePublishedItem,
  MarketplacePublishedVersion,
  MarketplaceVersionCheck,
  MarketplaceVisibility,
  ParsedVersionFile,
} from '@yuyu/kit';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  MarketItemTile,
  MarketRadioDot,
  MarketStatusPill,
  MarketWarnTag,
} from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import type { ListingChangePayload } from '../state/MarketplaceProtocol';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';

const LISTING_NAME_CHARS = 80;
const LISTING_LINE_CHARS = 60;
const LISTING_DESCRIPTION_CHARS = 120;
const LISTING_ABOUT_CHARS = 4000;
const LISTING_WIDE_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u2e80-\u2fdf\u3000-\u303f\u3190-\u31ff\uff01-\uff60\uffe0-\uffe6]/u;

type ListingFieldProblem = 'empty' | 'multiline' | 'long';

function listingLineWidth(text: string): number {
  const trimmed = text.trim();
  let width = 0;
  let i = 0;
  while (i < trimmed.length) {
    const code = trimmed.codePointAt(i) ?? 0;
    const step = code > 0xffff ? 2 : 1;
    const ch = trimmed.substring(i, i + step);
    i += step;
    if (code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f)) continue;
    width += LISTING_WIDE_CHAR_RE.test(ch) ? 2 : 1;
  }
  return width;
}

function isLineUnchanged(draft: string, original: string): boolean {
  if (draft === original) return true;
  if (/[\r\n]/.test(draft)) return false;
  return draft.trim() === original.trim();
}

function replyUpdatedAt(raw: Object | null | undefined): string {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return '';
  }
  const rec = raw as Record<string, Object>;
  const direct: Object | undefined = rec['updatedAt'];
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();
  const nested: Object | undefined = rec['listing'];
  if (nested !== null && nested !== undefined && typeof nested === 'object' && !Array.isArray(nested)) {
    const nestedRec = nested as Record<string, Object>;
    const nestedAt: Object | undefined = nestedRec['updatedAt'];
    if (typeof nestedAt === 'string' && nestedAt.trim().length > 0) return nestedAt.trim();
  }
  return '';
}

function withListingPatch(
  item: MarketplacePublishedItem,
  patch: ListingChangePayload,
  nextUpdatedAt: string,
): MarketplacePublishedItem {
  return {
    id: item.id,
    kind: item.kind,
    name: patch.name !== undefined ? patch.name : item.name,
    description: patch.description !== undefined ? patch.description : item.description,
    handle: item.handle,
    slug: item.slug,
    official: item.official,
    visibility: patch.visibility !== undefined ? patch.visibility : item.visibility,
    reviewStatus: item.reviewStatus,
    reviewDetail: item.reviewDetail,
    currentVersion: item.currentVersion,
    latestVersion: item.latestVersion,
    installsTotal: item.installsTotal,
    installsWeek: item.installsWeek,
    updatedAt: nextUpdatedAt.length > 0 ? nextUpdatedAt : item.updatedAt,
    iconDataUrl: item.iconDataUrl,
    locales: item.locales,
    isDraft: item.isDraft,
    about: patch.about !== undefined ? patch.about : item.about,
    installsDays: item.installsDays,
    versions: item.versions,
    draftId: item.draftId,
    draftPath: item.draftPath,
    draftSessionId: item.draftSessionId,
    draftSessionTitle: item.draftSessionTitle,
    draftAgentId: item.draftAgentId,
    originPath: item.originPath,
    originSessions: item.originSessions,
    installable: item.installable,
  };
}

function copyListingLink(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Best-effort clipboard copy.
  }
}

@Component
export struct MarketplaceListingManagePage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  revision: number = 0;
  verifyPublisher: (revision: number) => Promise<boolean> = async () => false;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop @Watch('syncFromListing') listing: MarketplacePublishedItem;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onChanged: () => void = () => {};
  onListingUpdated: (updated: MarketplacePublishedItem, patch: ListingChangePayload, savedAt: string) => void = () => {};
  onPublishNewVersion: (originPath: string) => void = () => {};
  onFixInSession: (hostId: string, prompt: string, projectPath?: string) => void = () => {};

  @State private listingVisibility: MarketplaceVisibility = 'public';
  @State private editSheetOpen: boolean = false;
  @State private editName: string = '';
  @State private editDesc: string = '';
  @State private editAbout: string = '';
  @State private saving: boolean = false;
  @State private filesSheetOpen: boolean = false;
  @State private filesLoading: boolean = false;
  @State private filesVersion: string = '';
  @State private versionFiles: ParsedVersionFile[] = [];
  @State private deleteConfirmOpen: boolean = false;

  aboutToAppear(): void {
    this.syncFromListing();
  }

  private syncFromListing(): void {
    this.listingVisibility = this.listing.visibility;
    if (!this.editSheetOpen) {
      this.editName = this.listing.name;
      this.editDesc = this.listing.description;
      this.editAbout = this.listing.about ?? '';
    }
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private installsDays(): number[] {
    return this.listing.installsDays ?? [];
  }

  private maxDayCount(): number {
    const arr = this.installsDays();
    let m = 1;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > m) m = arr[i];
    }
    return m;
  }

  private barHeight(count: number): number {
    if (count <= 0) return 3;
    const ratio = count / this.maxDayCount();
    return Math.max(4, Math.round(ratio * 56));
  }

  private statusFg(): string {
    const st = this.listing.reviewStatus;
    if (st === 'published') return this.palette.success;
    if (st === 'not_approved' || st === 'taken_down') return this.palette.danger;
    if (st === 'in_review') return this.palette.warning;
    return this.palette.ink3;
  }

  private statusBg(): string {
    const st = this.listing.reviewStatus;
    if (st === 'published') return this.palette.successTint;
    if (st === 'not_approved' || st === 'taken_down') return this.palette.dangerTint;
    if (st === 'in_review') return this.palette.warningTint;
    return this.palette.subtle;
  }

  private async updateVisibility(nextVis: MarketplaceVisibility): Promise<void> {
    if (this.saving || nextVis === this.listingVisibility) return;
    this.saving = true;
    try {
      const patch: ListingChangePayload = { visibility: nextVis };
      if (!await this.verifyPublisher(this.revision)) return;
      const reply = await this.store.updateMarketListing(this.hostId, this.listing.id, patch);
      const savedAt = replyUpdatedAt(reply);
      const updated = withListingPatch(this.listing, patch, savedAt);
      this.listing = updated;
      this.listingVisibility = nextVis;
      this.onListingUpdated(updated, patch, savedAt);
      this.onChanged();
      this.store.showToast(this.ms().manageSavedToast);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private nameProblem(): ListingFieldProblem | null {
    const trimmed = this.editName.trim();
    if (trimmed.length === 0) return 'empty';
    if (isLineUnchanged(this.editName, this.listing.name)) return null;
    if (/[\r\n]/.test(this.editName)) return 'multiline';
    if (trimmed.length > LISTING_NAME_CHARS) return 'long';
    return null;
  }

  private descriptionProblem(): ListingFieldProblem | null {
    if (isLineUnchanged(this.editDesc, this.listing.description)) return null;
    const trimmed = this.editDesc.trim();
    if (trimmed.length === 0) return 'empty';
    if (/[\r\n]/.test(this.editDesc)) return 'multiline';
    if (listingLineWidth(trimmed) > LISTING_LINE_CHARS || trimmed.length > LISTING_DESCRIPTION_CHARS) {
      return 'long';
    }
    return null;
  }

  private aboutProblem(): ListingFieldProblem | null {
    const original = (this.listing.about ?? '').trim();
    const trimmed = this.editAbout.trim();
    if (trimmed === original) return null;
    return trimmed.length > LISTING_ABOUT_CHARS ? 'long' : null;
  }

  private nameProblemText(): string {
    const problem = this.nameProblem();
    if (problem === null) return '';
    const zh = this.strings.language === 'zh-CN';
    if (problem === 'empty') return zh ? '请填写名称。' : 'Enter a name.';
    if (problem === 'multiline') return zh ? '名称不能换行。' : 'Name must be one line.';
    return zh
      ? `名称最多 ${LISTING_NAME_CHARS} 个字符。`
      : `Name must be at most ${LISTING_NAME_CHARS} characters.`;
  }

  private descriptionProblemText(): string {
    const problem = this.descriptionProblem();
    if (problem === null) return '';
    const zh = this.strings.language === 'zh-CN';
    if (problem === 'empty') return zh ? '请填写一句话简介。' : 'Enter a one-line description.';
    if (problem === 'multiline') return zh ? '一句话简介不能换行。' : 'One-line description must be a single line.';
    return zh
      ? `一句话简介最多 ${LISTING_LINE_CHARS} 个字符宽（中文按 2 个计）。`
      : `One-line description must be at most ${LISTING_LINE_CHARS} characters wide (CJK counts as 2).`;
  }

  private aboutProblemText(): string {
    if (this.aboutProblem() === null) return '';
    return this.strings.language === 'zh-CN'
      ? `详细介绍最多 ${LISTING_ABOUT_CHARS} 个字符。`
      : `About must be at most ${LISTING_ABOUT_CHARS} characters.`;
  }

  private canSaveDetails(): boolean {
    return !this.saving
      && this.nameProblem() === null
      && this.descriptionProblem() === null
      && this.aboutProblem() === null;
  }

  private buildDetailsPatch(): ListingChangePayload | null {
    const patch: ListingChangePayload = {};
    let changed = false;
    if (!isLineUnchanged(this.editName, this.listing.name)) {
      patch.name = this.editName.trim();
      changed = true;
    }
    if (!isLineUnchanged(this.editDesc, this.listing.description)) {
      patch.description = this.editDesc.trim();
      changed = true;
    }
    const nextAbout = this.editAbout.trim();
    const prevAbout = (this.listing.about ?? '').trim();
    if (nextAbout !== prevAbout) {
      patch.about = nextAbout;
      changed = true;
    }
    return changed ? patch : null;
  }

  private async saveDetails(): Promise<void> {
    if (!this.canSaveDetails()) return;
    const patch = this.buildDetailsPatch();
    if (patch === null) {
      this.editSheetOpen = false;
      return;
    }
    this.saving = true;
    try {
      if (!await this.verifyPublisher(this.revision)) return;
      const reply = await this.store.updateMarketListing(this.hostId, this.listing.id, patch);
      const savedAt = replyUpdatedAt(reply);
      const updated = withListingPatch(this.listing, patch, savedAt);
      this.listing = updated;
      this.editName = updated.name;
      this.editDesc = updated.description;
      this.editAbout = updated.about ?? '';
      this.editSheetOpen = false;
      this.onListingUpdated(updated, patch, savedAt);
      this.onChanged();
      this.store.showToast(this.ms().manageSavedToast);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private async openVersionFiles(ver: string): Promise<void> {
    this.filesVersion = ver;
    this.versionFiles = [];
    this.filesLoading = true;
    this.filesSheetOpen = true;
    try {
      this.versionFiles = await this.store.fetchParsedVersionFiles(this.hostId, this.listing.id, ver);
    } catch {
      this.versionFiles = [];
    } finally {
      this.filesLoading = false;
    }
  }

  private async withdrawVersion(ver: string): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      if (!await this.verifyPublisher(this.revision)) return;
      await this.store.withdrawListingVersion(this.hostId, this.listing.id, ver);
      this.onChanged();
      this.store.showToast(this.ms().manageWithdrawnToast);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private async confirmDelete(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      if (!await this.verifyPublisher(this.revision)) return;
      await this.store.deleteMarketListing(this.hostId, this.listing.id);
      this.deleteConfirmOpen = false;
      this.store.showToast(this.ms().manageDeletedToast);
      this.onChanged();
      this.onBack();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private EditDetailsSheet() {
    Column({ space: 14 }) {
      Row() {
        Text(this.ms().manageEditDetails)
          .fontSize(scaledFont(19, this.textSizeIndex))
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
          this.editSheetOpen = false;
        });
      }
      .width('100%');

      Column({ space: 6 }) {
        Text(this.ms().manageFieldName)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        TextInput({ text: this.editName })
          .height(42)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .padding({ left: 12, right: 12 })
          .onChange((v: string): void => {
            this.editName = v;
          });
        if (this.nameProblemText().length > 0) {
          Text(this.nameProblemText())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.danger);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      Column({ space: 6 }) {
        Text(this.ms().manageFieldDesc)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        TextInput({ text: this.editDesc })
          .height(42)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .padding({ left: 12, right: 12 })
          .onChange((v: string): void => {
            this.editDesc = v;
          });
        if (this.descriptionProblemText().length > 0) {
          Text(this.descriptionProblemText())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.danger);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      Column({ space: 6 }) {
        Text(this.ms().manageFieldAbout)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        TextArea({ text: this.editAbout })
          .height(110)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .padding(12)
          .onChange((v: string): void => {
            this.editAbout = v;
          });
        if (this.aboutProblemText().length > 0) {
          Text(this.aboutProblemText())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.danger);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      Column({ space: 10 }) {
        Button(this.ms().actionSave)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.canSaveDetails() ? this.palette.onFill : '#FFFFFF')
          .backgroundColor(this.canSaveDetails() ? this.palette.control : this.palette.disabled)
          .enabled(this.canSaveDetails())
          .onClick((): void => {
            void this.saveDetails();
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
            this.editSheetOpen = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 18, bottom: 24 })
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private VersionFilesSheet() {
    Column({ space: 12 }) {
      Row() {
        Text(`${this.ms().manageFilesSheetTitle} · v${this.filesVersion}`)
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
          this.filesSheetOpen = false;
        });
      }
      .width('100%');

      if (this.filesLoading) {
        Row() {
          TurnDots({ color: this.palette.ink3 });
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding(32);
      } else if (this.versionFiles.length === 0) {
        Text(this.ms().manageFilesEmpty)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding(16);
      } else {
        Scroll() {
          Column({ space: 0 }) {
            ForEach(this.versionFiles, (f: ParsedVersionFile, idx: number) => {
              if (idx > 0) {
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 14 });
              }
              Row({ space: 8 }) {
                Text(f.path)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(`${f.size} B`)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 11, bottom: 11 });
            }, (f: ParsedVersionFile): string => f.path);
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .clip(true);
        }
        .align(Alignment.Top)
        .layoutWeight(1);
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, top: 18, bottom: 24 })
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private DeleteConfirmSheet() {
    Column({ space: 14 }) {
      Text(this.ms().manageDeleteConfirmTitle.replace('{name}', this.listing.name))
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);
      Text(this.ms().manageDeleteConfirmBody)
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .lineHeight(20);
      Column({ space: 10 }) {
        Button(this.ms().manageDeleteListing)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.danger)
          .enabled(!this.saving)
          .onClick((): void => {
            void this.confirmDelete();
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
            this.deleteConfirmOpen = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: 28 })
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private VisibilityRow(value: MarketplaceVisibility, title: string, subtitle: string) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(title)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(subtitle)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      MarketRadioDot({ selected: this.listingVisibility === value, palette: this.palette });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
    .onClick((): void => {
      void this.updateVisibility(value);
    });
  }

  private listingShareUrl(): string {
    return marketplaceListingUrl(this.listing.handle, this.listing.slug);
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      MenuItem({ content: this.ms().manageEditDetails })
        .onClick((): void => {
          this.editName = this.listing.name;
          this.editDesc = this.listing.description;
          this.editAbout = this.listing.about ?? '';
          this.editSheetOpen = true;
        });
      if (this.listingShareUrl().length > 0) {
        MenuItem({ content: this.ms().itemCopyLink })
          .onClick((): void => {
            copyListingLink(this.listingShareUrl());
            this.store.showToast(this.ms().actionCopied);
          });
      }
      if (this.listingVisibility !== 'unlisted') {
        MenuItem({ content: this.ms().manageUnlistAction })
          .onClick((): void => {
            void this.updateVisibility('unlisted');
          });
      }
      MenuItem({ content: this.ms().manageDeleteListing })
        .onClick((): void => {
          this.deleteConfirmOpen = true;
        });
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .onClick((): void => this.onBack());

        Text(this.ms().manageTitle)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .maxLines(1);

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .bindMenu(this.OverflowMenu);
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      Scroll() {
        Column({ space: 16 }) {
          // 1. Hero + totals
          Column({ space: 12 }) {
            Row({ space: 14 }) {
              MarketItemTile({
                kind: this.listing.kind,
                iconDataUrl: this.listing.iconDataUrl ?? '',
                title: this.listing.name,
                tileSize: 60,
                palette: this.palette,
              });
              Column({ space: 5 }) {
                Text(this.listing.name)
                  .fontSize(scaledFont(19, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink)
                  .maxLines(2);
                Row({ space: 8 }) {
                  MarketStatusPill({
                    label: marketplaceReviewStatusLabel(this.listing.reviewStatus, this.strings.language),
                    fgColor: this.statusFg(),
                    bgColor: this.statusBg(),
                    textSizeIndex: this.textSizeIndex,
                  });
                  Text(formatItemKindFull(this.listing.kind, this.strings.language))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%');

            if (this.listing.description.length > 0) {
              Text(this.listing.description)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink2);
            }

            if (this.listing.reviewStatus === 'not_approved' || this.listing.reviewStatus === 'taken_down') {
              if (this.listing.reviewDetail !== null && this.listing.reviewDetail.length > 0) {
                MarketWarnTag({
                  text: this.listing.reviewDetail,
                  palette: this.palette,
                  textSizeIndex: this.textSizeIndex,
                });
              }
              Button(this.ms().youFixInSession)
                .type(ButtonType.Capsule)
                .width('100%')
                .height(40)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill)
                .backgroundColor(this.palette.control)
                .onClick((): void => {
                  const prompt = buildFixListingPrompt(
                    this.listing.name,
                    this.listing.reviewDetail,
                    this.listing.originPath ?? null,
                    this.strings.language,
                  );
                  this.onFixInSession(this.hostId, prompt, this.listing.originPath ?? undefined);
                });
            }

            // Stats row (Total & 7-day; no fabricated uninstalls)
            Row({ space: 0 }) {
              Column({ space: 2 }) {
                Text(String(this.listing.installsTotal))
                  .fontSize(scaledFont(18, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                Text(this.ms().publishedTotalInstalls)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Center);

              Column().width(0.5).height(28).backgroundColor(this.palette.lineSubtle);

              Column({ space: 2 }) {
                Text(String(this.listing.installsWeek))
                  .fontSize(scaledFont(18, this.textSizeIndex))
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
            .padding({ top: 6 });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(16)
          .borderRadius(20)
          .backgroundColor(this.palette.card);

          // 2. Real 30-day install trend chart (only shown when installs.days has data)
          if (this.installsDays().length > 0) {
            Column({ space: 8 }) {
              Text(this.ms().manage30DayInstalls)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });
              Row({ space: 3 }) {
                ForEach(this.installsDays(), (val: number, idx: number) => {
                  Column()
                    .layoutWeight(1)
                    .height(this.barHeight(val))
                    .borderRadius(2)
                    .backgroundColor(val > 0 ? this.palette.control : this.palette.subtle);
                }, (val: number, idx: number): string => `day-${idx}-${val}`);
              }
              .width('100%')
              .height(64)
              .padding({ left: 14, right: 14, top: 8, bottom: 8 })
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .alignItems(VerticalAlign.Bottom);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // 3. Visibility selector card
          Column({ space: 6 }) {
            Text(this.ms().manageVisibilitySection)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });
            Column({ space: 0 }) {
              this.VisibilityRow('public', this.ms().manageVisPublic, this.ms().manageVisPublicSub);
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
              this.VisibilityRow('private', this.ms().manageVisPrivate, this.ms().manageVisPrivateSub);
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
              this.VisibilityRow('unlisted', this.ms().manageVisUnlisted, this.ms().manageVisUnlistedSub);
            }
            .width('100%')
            .borderRadius(20)
            .backgroundColor(this.palette.card)
            .clip(true);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // 4. Versions history card
          if ((this.listing.versions?.length ?? 0) > 0) {
            Column({ space: 6 }) {
              Text(this.ms().manageVersionsSection)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });
              Column({ space: 0 }) {
                ForEach(this.listing.versions ?? [], (ver: MarketplacePublishedVersion, idx: number) => {
                  if (idx > 0) {
                    Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                  }
                  Column({ space: 6 }) {
                    Row({ space: 8 }) {
                      Text(`v${ver.version}`)
                        .fontSize(scaledFont(15, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(ver.status)
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontColor(ver.status === 'refused' ? this.palette.danger : this.palette.ink3)
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .borderRadius(8)
                        .backgroundColor(ver.status === 'refused' ? this.palette.dangerTint : this.palette.subtle);
                      Blank();
                      if (ver.publishedAt.length > 0) {
                        Text(formatShortMarketDate(ver.publishedAt, this.strings.language))
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                    }
                    .width('100%');

                    if (ver.notes.length > 0) {
                      Text(ver.notes)
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontColor(this.palette.ink2);
                    }
                    if (ver.refusalReason !== null && ver.refusalReason.length > 0) {
                      MarketWarnTag({
                        text: ver.refusalReason,
                        palette: this.palette,
                        textSizeIndex: this.textSizeIndex,
                      });
                    }
                    if (ver.checks.length > 0) {
                      Row({ space: 6 }) {
                        ForEach(ver.checks, (chk: MarketplaceVersionCheck, ci: number) => {
                          Text(`✓ ${chk.check}`)
                            .fontSize(scaledFont(11, this.textSizeIndex))
                            .fontColor(this.palette.success);
                        }, (chk: MarketplaceVersionCheck, ci: number): string => `${ver.version}-chk-${ci}`);
                      }
                      .width('100%');
                    }

                    Row({ space: 8 }) {
                      Button(this.ms().manageViewFiles)
                        .type(ButtonType.Capsule)
                        .height(28)
                        .padding({ left: 12, right: 12 })
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.control)
                        .backgroundColor(this.palette.controlTint)
                        .onClick((): void => {
                          void this.openVersionFiles(ver.version);
                        });
                      if (ver.status === 'pending' || ver.status === 'held' || ver.status === 'in_review') {
                        Button(this.ms().manageWithdrawVersion)
                          .type(ButtonType.Capsule)
                          .height(28)
                          .padding({ left: 12, right: 12 })
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontColor(this.palette.danger)
                          .backgroundColor(this.palette.dangerTint)
                          .onClick((): void => {
                            void this.withdrawVersion(ver.version);
                          });
                      }
                    }
                    .width('100%');
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding({ left: 16, right: 16, top: 12, bottom: 12 });
                }, (ver: MarketplacePublishedVersion): string => ver.version);
              }
              .width('100%')
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .clip(true);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // 5. Publish new version button
          Button(this.ms().managePublishNewVersion)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(42)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              this.onPublishNewVersion(this.listing.originPath ?? '');
            });

          // 6. Delete listing
          Row() {
            Text(this.ms().manageDeleteListing)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.danger)
              .textAlign(TextAlign.Center)
              .width('100%');
          }
          .width('100%')
          .padding({ top: 14, bottom: 14 })
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .onClick((): void => {
            this.deleteConfirmOpen = true;
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      Column().width(0).height(0).bindSheet($$this.editSheetOpen, this.EditDetailsSheet, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.filesSheetOpen, this.VersionFilesSheet, {
        height: SheetSize.MEDIUM,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.deleteConfirmOpen, this.DeleteConfirmSheet, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
