// Public Publisher page (matching y4-publisher.png):
// Loads public listings for a publisher via `market.community({ publisher })`,
// falls back gracefully to cached Discover items, supports category filtering,
// share link copy, and opens any listing in MarketplaceItemPage.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  MARKETPLACE_CATEGORIES,
  computeAvatarInitial,
  filterItemsByPublisher,
  formatCompactInstalls,
  formatItemKindFull,
  resolveDiscoverTrustSignal,
  resolveMarketplaceLocalizedText,
} from '@yuyu/kit';
import type {
  MarketplaceCategory,
  MarketplaceDiscoverItem,
} from '@yuyu/kit';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarketItemTile, VerifiedBadge } from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import {
  MarketplaceStrings,
  marketplaceCategoryLabel,
  marketplaceStrings,
} from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';

function copyPublisherUrl(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Ignore clipboard unavailability.
  }
}

@Component
export struct MarketplacePublisherPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop publisherHandle: string = '';
  @Prop displayName: string = '';
  @Prop official: boolean = false;
  @Prop fallbackItems: MarketplaceDiscoverItem[] = [];
  @Prop installedFingerprints: string[] = [];
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onOpenItem: (item: MarketplaceDiscoverItem) => void = () => {};

  @State private loading: boolean = true;
  @State private remoteItems: MarketplaceDiscoverItem[] = [];
  @State private selectedCategory: MarketplaceCategory = 'all';
  private readonly categories: MarketplaceCategory[] = MARKETPLACE_CATEGORIES.slice();

  aboutToAppear(): void {
    void this.loadPublisherListings();
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private cleanHandle(): string {
    return this.publisherHandle.trim().replace(/^@/, '');
  }

  private async loadPublisherListings(): Promise<void> {
    this.loading = true;
    try {
      const handle = this.cleanHandle();
      if (handle.length > 0 && this.hostId.length > 0) {
        const fetched = await this.store.fetchCommunityByPublisher(this.hostId, handle);
        this.remoteItems = fetched;
      }
    } catch {
      this.remoteItems = [];
    } finally {
      this.loading = false;
    }
  }

  private allItems(): MarketplaceDiscoverItem[] {
    if (this.remoteItems.length > 0) return this.remoteItems;
    return filterItemsByPublisher(this.fallbackItems, this.cleanHandle(), this.strings.language);
  }

  private filteredItems(): MarketplaceDiscoverItem[] {
    const base = this.allItems();
    if (this.selectedCategory === 'all') return base;
    return base.filter((it: MarketplaceDiscoverItem): boolean => it.kind === this.selectedCategory);
  }

  private isInstalled(item: MarketplaceDiscoverItem): boolean {
    if (item.installed) return true;
    return this.installedFingerprints.indexOf(item.id) >= 0 ||
      this.installedFingerprints.indexOf(`kettu:${item.id}`) >= 0;
  }

  build() {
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

        Blank();

        if (this.cleanHandle().length > 0) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'link', iconSize: 17, tint: this.palette.ink });
          }
          .width(40)
          .height(40)
          .backgroundColor(this.palette.card)
          .onClick((): void => {
            copyPublisherUrl(`https://code.anzhiyu.com/marketplace/@${this.cleanHandle()}`);
            this.store.showToast(this.ms().actionCopied);
          });
        }
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      Scroll() {
        Column({ space: 16 }) {
          // Publisher header card (no fabricated bio)
          Row({ space: 14 }) {
            Stack({ alignContent: Alignment.Center }) {
              Text(computeAvatarInitial(this.displayName, this.cleanHandle(), null) || '?')
                .fontSize(scaledFont(22, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor('#FFFFFF');  // color-role: the fallback avatar keeps its white mark
            }
            .width(56)
            .height(56)
            .borderRadius(28)
            .backgroundColor(this.official ? '#18181B' : this.palette.control);

            Column({ space: 3 }) {
              Row({ space: 6 }) {
                Text(this.displayName.length > 0 ? this.displayName : `@${this.cleanHandle()}`)
                  .fontSize(scaledFont(20, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                if (this.official) {
                  VerifiedBadge({ badgeSize: 15, palette: this.palette });
                }
              }
              .alignItems(VerticalAlign.Center);

              if (this.cleanHandle().length > 0) {
                Text(`@${this.cleanHandle()} · ${this.ms().publisherListingsCount.replace('{n}', String(this.allItems().length))}`)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%')
          .padding(16)
          .borderRadius(20)
          .backgroundColor(this.palette.card);

          // Category chips
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.categories, (cat: MarketplaceCategory) => {
                Row() {
                  Text(marketplaceCategoryLabel(cat, this.ms()))
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.selectedCategory === cat ? this.palette.onFill : this.palette.ink2);
                }
                .height(32)
                .padding({ left: 14, right: 14 })
                .borderRadius(16)
                .backgroundColor(this.selectedCategory === cat ? this.palette.control : this.palette.card)
                .onClick((): void => {
                  this.selectedCategory = cat;
                });
              }, (cat: MarketplaceCategory): string => `pub-cat-${cat}`);
            }
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%');

          if (this.loading && this.allItems().length === 0) {
            Row() {
              TurnDots({ color: this.palette.ink3 });
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding(40);
          } else if (this.filteredItems().length === 0) {
            Text(this.ms().publisherEmpty)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center)
              .width('100%')
              .padding(32);
          } else {
            Column({ space: 0 }) {
              ForEach(this.filteredItems(), (item: MarketplaceDiscoverItem, idx: number) => {
                if (idx > 0) {
                  Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 66 });
                }
                Row({ space: 12 }) {
                  MarketItemTile({
                    kind: item.kind,
                    iconDataUrl: item.iconDataUrl ?? '',
                    siteUrl: item.websiteUrl ?? '',
                    title: item.name,
                    tileSize: 40,
                    palette: this.palette,
                  });
                  Column({ space: 2 }) {
                    Text(resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).title)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1);
                    if (resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).description.length > 0) {
                      Text(resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).description)
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                    Row({ space: 4 }) {
                      Text(formatItemKindFull(item.kind, this.strings.language))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                      if (resolveDiscoverTrustSignal(item).kind === 'installs' && item.installs !== null) {
                        Text(`· ${formatCompactInstalls(item.installs, this.strings.language)}`)
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  if (this.isInstalled(item)) {
                    Text(`✓ ${this.ms().actionInstalled}`)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  } else {
                    YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
                  }
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => this.onOpenItem(item));
              }, (item: MarketplaceDiscoverItem): string => `pub-item-${item.id}`);
            }
            .width('100%')
            .borderRadius(20)
            .backgroundColor(this.palette.card)
            .clip(true);
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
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
