// Standalone Offline Installed Themes page.
// Shown when the user opens Appearance -> Theme with no paired computers (or offline fallback).
// Uses InstalledThemesSection backed by the device's local ThemeCacheStore instead of any direct
// third-party catalog fetch.

import { KETTU_THEME_BUILTIN_ID } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  THEME_REVISION_KEY,
  THEME_SELECTED_ID_KEY,
  themeStore,
} from '../state/ThemeStore';
import type { ThemePalette } from '../theme/Palette';
import { resolvePalette } from '../theme/Palette';
import { marketplaceStrings } from '../theme/MarketplaceStrings';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { PageTitleBar } from '../components/PageTitleBar';
import { InstalledThemesSection } from '../components/MarketplaceThemesView';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct ThemeLibraryPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;
  @StorageLink(THEME_SELECTED_ID_KEY) selectedThemeId: string = KETTU_THEME_BUILTIN_ID;

  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onBack: () => void = () => {};
  onThemeChanged?: () => void;

  @State private query: string = '';

  aboutToAppear(): void {
    themeStore.initialize();
    const connected = themeStore.pickConnectedHost(this.store, themeStore.sourceHostId);
    if (connected !== undefined) {
      void themeStore.refresh(this.store, connected.id);
    }
  }

  private activePalette(): ThemePalette {
    if (this.themeRev >= 0) {
      return resolvePalette(this.isDark);
    }
    return this.palette;
  }

  private connectedHostId(): string {
    return themeStore.pickConnectedHost(this.store, themeStore.sourceHostId)?.id ?? '';
  }

  private connectedHostName(): string {
    return themeStore.pickConnectedHost(this.store, themeStore.sourceHostId)?.name ?? themeStore.sourceHostName;
  }

  build() {
    Column({ space: 0 }) {
      PageTitleBar({
        title: marketplaceStrings(this.lang).catThemes,
        backLabel: stringsFor(this.lang).settingsAppearance,
        palette: this.activePalette(),
        isDark: this.isDark,
        textStep: this.textScaleIndex,
        onBack: (): void => this.onBack(),
      });

      Search({
        value: this.query,
        placeholder: marketplaceStrings(this.lang).searchInstalledPlaceholder,
      })
        .height(40)
        .backgroundColor(this.activePalette().card)
        .placeholderColor(this.activePalette().faint)
        .fontColor(this.activePalette().ink)
        .searchIcon({ color: this.activePalette().ink3 })
        .margin({ left: 16, right: 16, top: 8, bottom: 10 })
        .onChange((val: string): void => {
          this.query = val;
        });

      Scroll() {
        Column({ space: 14 }) {
          InstalledThemesSection({
            store: this.store,
            hostId: this.connectedHostId(),
            hostName: this.connectedHostName(),
            online: this.connectedHostId().length > 0,
            query: this.query,
            palette: this.activePalette(),
            isDark: this.isDark,
            lang: this.lang,
            textSizeIndex: this.textScaleIndex,
            onThemesChanged: (): void => {
              if (this.onThemeChanged !== undefined) this.onThemeChanged();
            },
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 2, bottom: 32 + this.bottomInset });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.activePalette().app);
  }
}
