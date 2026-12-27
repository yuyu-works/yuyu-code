import { pasteboard } from '@kit.BasicServicesKit';
import { browserTabDisplayName, browserTabMentionToken, browserTabSubtitle, formatBrowserTabAddress } from '@yuyu/kit';
import type { ContentRefItem, SessionBrowserTab } from '@yuyu/kit';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import { formatLiveCopy } from '../components/LiveSurfaceParts';
import { YuyuIcon } from '../components/YuyuIcon';
import type { AppStore } from '../state/AppStore';
import { withRefs } from '../state/ComposerDrafts';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { scaledFont } from '../theme/Typography';
import { browserTabsText } from './YuyuBrowserText';

// The desktop reports tab metadata, including which page is active. Selecting
// a row adds a reference to the conversation without navigating the computer.
@Component
export struct YuyuBrowserTabs {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop compact: boolean = false;
  active: () => boolean = () => false;
  onReference?: (text: string) => void;
  onLinkConfirmation?: () => void;
  @State private expanded: boolean = false;
  private visible: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
  }

  aboutToDisappear(): void {
    this.visible = false;
  }

  private tabs(): SessionBrowserTab[] {
    return this.store.browserTabsForSession(this.sessionId);
  }

  private activeTitle(): string {
    const active = this.tabs().find(tab => tab.active);
    return active ? browserTabDisplayName(active) : '';
  }

  private detail(tab: SessionBrowserTab): string {
    const address = browserTabSubtitle(tab) ?? '';
    if (tab.by !== 'user') return address;
    return (address ? address + ' · ' : '') + terminalDevicesCopy(this.language).openedByYou;
  }

  private tabKey(tab: SessionBrowserTab): string {
    return JSON.stringify([this.sessionId, this.store.hostPairingKey(this.hostId), this.language,
      tab.id, tab.title, tab.url, tab.by, tab.active]);
  }

  private current(tab: SessionBrowserTab, key: string): boolean {
    if (!this.visible || !this.active()) return false;
    const live = this.tabs().find(item => item.id === tab.id);
    return !!live && this.tabKey(live) === key;
  }

  private reference(tab: SessionBrowserTab, key: string): void {
    if (!this.current(tab, key) || !this.onReference || this.store.activeSessionId !== this.sessionId) return;
    const token = browserTabMentionToken(tab);
    const ref: ContentRefItem = { kind: 'page', id: tab.id, name: browserTabDisplayName(tab), token };
    this.store.setDraftRefs(this.sessionId, withRefs(this.store.activeDraft.refs, [ref]));
    this.onReference(token + ' ');
  }

  private async copyLink(url: string): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      await pasteboard.getSystemPasteboard().setData(data);
      if (this.visible) this.store.showToast(terminalDevicesCopy(this.language).copiedLink);
    } catch {
      if (this.visible) this.store.showToast(browserTabsText(this.language).copyFailed);
    }
  }

  private menu(tab: SessionBrowserTab, key: string): MenuElement[] {
    const words = terminalDevicesCopy(this.language);
    const actions: MenuElement[] = [
      { value: words.referenceInConversation, action: () => this.reference(tab, key) },
    ];
    const url = tab.url ?? '';
    if (formatBrowserTabAddress(url)) {
      actions.push({ value: words.openInBrowser, action: (): void => {
        // A native session sheet sits above the app's link confirmation.
        if (this.current(tab, key) && askLinkConfirmation(url)) this.onLinkConfirmation?.();
      } });
      actions.push({ value: words.copyLink, action: (): void => {
        if (this.current(tab, key)) void this.copyLink(url);
      } });
    }
    return actions;
  }

  @Builder
  private TabRow(tab: SessionBrowserTab, key: string) {
    Row({ space: 8 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'browser', iconSize: 18, tint: this.palette.ink2 });
        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(browserTabDisplayName(tab))
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(tab.active ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
            if (tab.active) {
              Text(browserTabsText(this.language).active)
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.primaryInk)
                .backgroundColor(this.palette.primaryBg).padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(6);
            }
          }.width('100%');
          if (this.detail(tab)) {
            Text(this.detail(tab)).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        YuyuIcon({ icon: 'chat', iconSize: 16, tint: this.palette.ink3 });
      }
      .layoutWeight(1).constraintSize({ minHeight: 52 }).padding({ left: 12, top: 8, bottom: 8 })
      .accessibilityDescription(terminalDevicesCopy(this.language).referenceInConversation)
      .onClick((): void => this.reference(tab, key));
      Row() { YuyuIcon({ icon: 'more', iconSize: 17, tint: this.palette.ink2 }); }
        .width(44).height(44).justifyContent(FlexAlign.Center)
        .bindMenu(this.menu(tab, key));
    }.width('100%').backgroundColor(this.palette.card);
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Text(browserTabsText(this.language).title + ' (' + this.tabs().length + ')')
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        if (this.compact) {
          Text(this.expanded ? '' : this.activeTitle())
            .layoutWeight(1).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          YuyuIcon({ icon: this.expanded ? 'chevron-up' : 'chevron-down', iconSize: 14, tint: this.palette.ink3 });
        }
      }
      .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 16, right: 16 })
      .enabled(this.compact).onClick((): void => { this.expanded = !this.expanded; });
      if (!this.compact || this.expanded) {
        Scroll() {
          Column({ space: 8 }) {
            Column() {
              ForEach(this.tabs(), (tab: SessionBrowserTab) => {
                this.TabRow(tab, this.tabKey(tab));
              }, (tab: SessionBrowserTab): string => this.tabKey(tab));
            }.width('100%').borderRadius(14).clip(true);
            Text(formatLiveCopy(terminalDevicesCopy(this.language).browserRunsOnHost, 'host',
              this.store.hostById(this.hostId)?.name ?? ''))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3).width('100%');
          }.width('100%').padding({ left: 14, right: 14, bottom: 12 });
        }.width('100%').constraintSize({ maxHeight: this.compact ? 168 : '100%' }).align(Alignment.Top);
      }
    }.width('100%').backgroundColor(this.palette.app);
  }
}
