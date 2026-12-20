// Registers package-bundled .ttf and .otf font faces via UIContext.getFont().registerFont
// and updates Typography theme role overrides, falling back silently to built-in fonts when
// a font file is missing, invalid, or uses an unsupported format such as .woff2.

import { UIContext } from '@kit.ArkUI';
import {
  isHarmonyRegisterableFont,
  ResolvedThemeFontChoice,
  ResolvedThemeFonts,
} from '@yuyu/kit';
import { applyThemeFontFamilies, clearThemeFontFamilies } from './Typography';

class ThemeFontRegistrar {
  private uiContext: UIContext | null = null;
  private registeredKeys: Set<string> = new Set<string>();
  private lastThemeId: string = '';
  private lastFonts: ResolvedThemeFonts | null = null;
  private lastAssetPaths: Record<string, string> = {};

  attachUIContext(ctx: UIContext): void {
    this.uiContext = ctx;
    if (this.lastFonts !== null) {
      this.apply(this.lastThemeId, this.lastFonts, this.lastAssetPaths);
    }
  }

  apply(themeId: string, fonts: ResolvedThemeFonts, assetPaths: Record<string, string>): void {
    this.lastThemeId = themeId;
    this.lastFonts = fonts;
    this.lastAssetPaths = assetPaths;

    const ui = this.resolveRoleFamily(themeId, fonts.ui, assetPaths);
    const prose = this.resolveRoleFamily(themeId, fonts.prose, assetPaths);
    const code = this.resolveRoleFamily(themeId, fonts.code, assetPaths);
    const heading = this.resolveRoleFamily(themeId, fonts.heading, assetPaths);
    applyThemeFontFamilies(ui, prose, code, heading);
  }

  clear(): void {
    this.lastThemeId = '';
    this.lastFonts = null;
    this.lastAssetPaths = {};
    clearThemeFontFamilies();
  }

  private resolveRoleFamily(
    themeId: string,
    choice: ResolvedThemeFontChoice,
    assetPaths: Record<string, string>,
  ): string {
    if (choice.kind === 'builtin' || choice.kind === 'system') {
      return '';
    }
    if (choice.kind === 'bundled') {
      return choice.familyName;
    }
    // Custom package-bundled font: register supported .ttf / .otf local files.
    const scopedName = this.scopedFamilyName(themeId, choice.familyName);
    let anyRegistered = false;
    for (let i = 0; i < choice.assetPaths.length; i++) {
      const rel = choice.assetPaths[i];
      if (!isHarmonyRegisterableFont(rel)) continue;
      const localPath = assetPaths[rel];
      if (localPath === undefined || localPath.length === 0) continue;
      if (this.registerLocalFont(scopedName, localPath)) {
        anyRegistered = true;
      }
    }
    return anyRegistered ? scopedName : '';
  }

  private scopedFamilyName(themeId: string, family: string): string {
    const cleanId = themeId.replace(/[^A-Za-z0-9_-]/g, '_');
    return `kettu_theme_${cleanId}_${family}`;
  }

  private registerLocalFont(familyName: string, localPath: string): boolean {
    const key = `${familyName}|${localPath}`;
    if (this.registeredKeys.has(key)) {
      return true;
    }
    if (this.uiContext === null) {
      return false;
    }
    try {
      const font = this.uiContext.getFont();
      const src = localPath.startsWith('file://') ? localPath : `file://${localPath}`;
      font.registerFont({ familyName, familySrc: src });
      this.registeredKeys.add(key);
      return true;
    } catch {
      // Silently fall back to built-in fonts if registration fails.
      return false;
    }
  }
}

export const themeFontRegistrar: ThemeFontRegistrar = new ThemeFontRegistrar();
