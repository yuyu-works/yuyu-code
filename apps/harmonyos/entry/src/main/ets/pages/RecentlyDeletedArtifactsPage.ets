// Dedicated Recently Deleted Artifacts page matching Kettu for iOS RecentlyDeletedView.swift:
// - 30-day countdown badges, faded kind tiles, Restore button
// - Long-press menu: Open, Restore, Delete permanently… with destructive confirmation dialog
// - Empty state when no deleted artifacts remain.

import { artifactDaysLeftInTrash } from '@yuyu/kit';
import type { ArtifactSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { buildArtifactDeleteParams } from '../state/ArtifactsProtocol';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { artifactCopy, artifactDeletePermanentTitle } from '../theme/ArtifactStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { EmbeddedArtifactViewer } from '../components/ArtifactLinkHosts';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

@Component
export struct RecentlyDeletedArtifactsPage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop scopeHostId: string | null = '';
  @Prop scopeProject: string | undefined = undefined;
  @State private selected: ArtifactSummary | null = null;
  @State private viewerOpen: boolean = false;
  @State private permanentTarget: ArtifactSummary | null = null;
  @State private deletingPermanent: boolean = false;
  onBack: () => void = () => {};

  private copy() {
    return artifactCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private items(): ArtifactSummary[] {
    const scope = this.scopeHostId === '' ? this.store.selectedHostId : this.scopeHostId;
    return this.store.deletedArtifacts.filter((a: ArtifactSummary): boolean => (scope === null || scope === a.hostId) &&
      (this.scopeProject === undefined || (!a.scratch && a.project === this.scopeProject)));
  }

  private kindColor(kind: string): string {
    if (kind === 'document') return this.isDark ? '#7FA9F2' : '#2F6BD1';
    if (kind === 'slides') return this.isDark ? '#F2A066' : '#C65A14';
    if (kind === 'sheet') return this.isDark ? '#52B788' : '#2F855A';
    if (kind === 'canvas') return this.isDark ? '#A88BEB' : '#7653C9';
    return this.isDark ? '#6CC0D2' : '#2D6E7E';
  }

  private kindLabel(kind: string): string {
    if (kind === 'document') return this.zh() ? '文档' : 'Document';
    if (kind === 'slides') return this.zh() ? '幻灯片' : 'Slides';
    if (kind === 'sheet') return this.zh() ? '表格' : 'Sheet';
    if (kind === 'canvas') return this.zh() ? '画布' : 'Canvas';
    return this.zh() ? '页面' : 'Page';
  }

  private async restoreArtifact(art: ArtifactSummary): Promise<void> {
    try {
      await this.store.changeArtifact(art, 'undelete');
      this.store.showToast(this.copy().artifactRestored);
    } catch {
      this.store.showToast(this.copy().couldNotCompleteChange);
    }
  }

  private async confirmDeletePermanently(): Promise<void> {
    const target = this.permanentTarget;
    if (target === null || this.deletingPermanent) return;
    this.deletingPermanent = true;
    try {
      await this.store.requestHost(target.hostId, 'artifacts.delete', buildArtifactDeleteParams(target.id, true));
      await this.store.refreshArtifacts(target.hostId);
      this.permanentTarget = null;
      this.store.showToast(this.copy().deletedPermanentlyToast);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : this.copy().couldNotCompleteChange);
    } finally {
      this.deletingPermanent = false;
    }
  }

  @Builder
  private RowMenu(art: ArtifactSummary) {
    Menu() {
      MenuItem({ content: this.copy().open }).onClick((): void => {
        this.selected = art;
        this.viewerOpen = true;
      });
      MenuItem({ content: this.copy().restore }).onClick((): void => {
        void this.restoreArtifact(art);
      });
      MenuItem({ content: this.copy().deletePermanently })
        .contentFontColor(this.palette.danger)
        .onClick((): void => {
          this.permanentTarget = art;
        });
    }
  }

  @Builder
  private PermanentDeleteModal() {
    if (this.permanentTarget !== null) {
      Stack({ alignContent: Alignment.Center }) {
        Scrim({ tint: this.palette.scrim, onBack: (): void => {
            if (!this.deletingPermanent) this.permanentTarget = null;
          } });

        Column({ space: 12 }) {
          Text(artifactDeletePermanentTitle(this.permanentTarget.title, this.language))
            .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink);
          Text(this.copy().deletePermanentlyBody)
            .fontSize(13.5).lineHeight(19).fontColor(this.palette.ink2);
          Row({ space: 10 }) {
            Button({ type: ButtonType.Normal }) {
              Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);
            }
            .height(38).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle)
            .enabled(!this.deletingPermanent)
            .onClick((): void => { this.permanentTarget = null; });

            Button({ type: ButtonType.Normal }) {
              Text(this.copy().deletePermanentlyAction).fontSize(14).fontWeight(600).fontColor('#FFFFFF');
            }
            .height(38).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.danger)
            .enabled(!this.deletingPermanent)
            .onClick((): void => { void this.confirmDeletePermanently(); });
          }.width('100%').margin({ top: 4 });
        }
        .width('86%').padding(18).borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%').height('100%');
    }
  }

  @Builder
  private ViewerSheetBuilder() {
    if (this.selected !== null) {
      EmbeddedArtifactViewer({
        store: this.store,
        art: this.selected,
        inTrash: true,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        onClose: (): void => { this.viewerOpen = false; },
      });
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Row() { BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() }); }
            .width(36).height(36).borderRadius(18)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.subtle,
            })
            .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
            .clip(true)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(stringsFor(this.language).back)
            .onClick((): void => this.onBack());
          Column({ space: 2 }) {
            Text(this.copy().recentlyDeleted)
              .fontSize(scaledFont(17, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
            Text(this.zh() ? `${this.items().length} 个产物` : `${this.items().length} artifacts`)
              .fontSize(12).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        }.width('100%').padding({ left: 14, right: 14, top: 14, bottom: 12 });

        Divider().color(this.palette.lineSubtle);

        Scroll() {
          Column({ space: 10 }) {
            if (this.items().length === 0) {
              Text(this.copy().nothingInRecentlyDeleted)
                .fontSize(15).fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center)
                .width('100%')
                .padding({ top: 56, bottom: 24 });
            }

            ForEach(this.items(), (art: ArtifactSummary) => {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: '#FFFFFF' });
                }
                .width(40).height(40).borderRadius(11)
                .backgroundColor(this.kindColor(art.kind)).opacity(0.55);

                Column({ space: 2 }) {
                  Text(art.title)
                    .fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(`${this.kindLabel(art.kind)} · v${art.version} · ${artifactDaysLeftInTrash(art.deletedAt, this.store.hostClockNow(art.hostId))} ${this.zh() ? '天后清除' : 'days left'}`)
                    .fontSize(12)
                    .fontColor(artifactDaysLeftInTrash(art.deletedAt, this.store.hostClockNow(art.hostId)) <= 3 ? this.palette.warning : this.palette.ink3);
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                Button(this.copy().restore)
                  .height(30).fontSize(12.5).fontColor(this.palette.ink)
                  .backgroundColor(this.palette.card).borderRadius(10)
                  .onClick((): void => { void this.restoreArtifact(art); });
              }
              .width('100%').padding(12).borderRadius(14).backgroundColor(this.palette.subtle)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                this.selected = art;
                this.viewerOpen = true;
              })
              .bindContextMenu(this.RowMenu(art), ResponseType.LongPress);
            }, (a: ArtifactSummary): string => `${a.hostId}/${a.id}:${a.version}`);

            Text(this.copy().trashFooter)
              .fontSize(12.5).fontColor(this.palette.ink3).padding({ top: 8, left: 4, right: 4 }).width('100%');
          }.padding(16);
        }.align(Alignment.Top).layoutWeight(1).width('100%');
      }
      .width('100%').height('100%').backgroundColor(this.palette.app);

      if (this.permanentTarget !== null) {
        this.PermanentDeleteModal();
      }
    }
    .width('100%').height('100%')
    .bindSheet($$this.viewerOpen, this.ViewerSheetBuilder, { height: SheetSize.LARGE, showClose: false });
  }
}
