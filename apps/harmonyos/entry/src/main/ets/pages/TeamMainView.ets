// What the main page shows while a team is open: the team's home below the bar with the switcher. The tabs, search and
// a new session are about computers, so they are away. What the computers ask for stays at the bottom.

import { RequestBar } from '../components/RequestBar';
import { TAB_TOP_BAR_HEIGHT_VP, TabTopBar } from '../components/TabTopBar';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import type { TeamPageKind } from '../yuyu/YuyuTeamPageText';
import { TeamHomePage } from './TeamHomePage';

@Component
export struct TeamMainView {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop bottomInset: number = 0;
  @Prop accountId: string = '';
  @Prop accountInitial: string = '';
  @Prop accountAvatarUrl: string = '';
  @Prop overviewCount: number = 0;
  onOpenPage: (page: TeamPageKind, id: string) => void = () => {};
  onJoinAction: (teamId: string, act: string) => void = () => {};
  onOpenWaiting: (teamId: string, requestId: string) => void = () => {};
  onOpenVerifyCert: (origin: string) => void = () => {};
  onOpenUpdates: () => void = () => {};
  onOpenSettings: () => void = () => {};
  onOpenSwitcher: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onOpenOverview: () => void = () => {};
  @State private isScrolled: boolean = false;

  private bottomSpace(): number {
    return Math.max(12, this.bottomInset + 8);
  }

  build() {
    WithTheme({ colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      Stack({ alignContent: Alignment.Top }) {
        Stack({ alignContent: Alignment.Bottom }) {
          TeamHomePage({
            store: this.store,
            palette: this.palette,
            strings: this.strings,
            topSpace: TAB_TOP_BAR_HEIGHT_VP,
            bottomSpace: this.bottomSpace(),
            onOpenPage: (page: TeamPageKind, id: string): void => this.onOpenPage(page, id),
            onJoinAction: (teamId: string, act: string): void => this.onJoinAction(teamId, act),
            onOpenWaiting: (teamId: string, requestId: string): void => this.onOpenWaiting(teamId, requestId),
            onOpenVerifyCert: (origin: string): void => this.onOpenVerifyCert(origin),
            onOpenUpdates: (): void => this.onOpenUpdates(),
            onScrollStateChange: (scrolled: boolean): void => {
              this.isScrolled = scrolled;
            },
          });

          Row() {
            RequestBar({
              store: this.store,
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
              onOpenSheet: (): void => this.store.openRequestSheet(),
            });
          }
          .width('100%')
          .constraintSize({ maxWidth: 640 })
          .padding({ left: 14, right: 14, bottom: this.bottomSpace() })
          .hitTestBehavior(HitTestMode.Transparent);
        }
        .width('100%')
        .height('100%');

        TabTopBar({
          store: this.store,
          isInTeam: true,
          scrolled: this.isScrolled,
          accountId: this.accountId,
          accountInitial: this.accountInitial,
          accountAvatarUrl: this.accountAvatarUrl,
          overviewCount: this.overviewCount,
          palette: this.palette,
          lang: this.strings.language,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onOpenSettings: (): void => this.onOpenSettings(),
          onOpenComputerSheet: (): void => this.onOpenSwitcher(),
          onPickHost: (hostId: string | null): void => this.onPickHost(hostId),
          onAddComputer: (): void => this.onAddComputer(),
          onManageComputers: (): void => this.onManageComputers(),
          onOpenOverview: (): void => this.onOpenOverview(),
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);
    }
  }
}
