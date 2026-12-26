// Shared ArkUI presentation components and label helpers for pluggable memory providers:
// - Subtle clickable source pill for external memory layers
// - Centered degraded-state guide card (needs_setup / disabled / error / missing)
// - Subtle Read-only and Semantic search badges
// Follows Kettu neutral Light/Dark card styling with 0.5vp borders and no colored left bars.

import type {
  MemoryLayer,
  MemoryLayerBackendState,
  MemoryLayerBackendStatus,
} from '@yuyu/kit';
import type { HostAdminStrings } from '../theme/HostAdminStrings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { YuyuIcon } from './YuyuIcon';

export function memoryStateSuffix(state: MemoryLayerBackendState, s: HostAdminStrings): string {
  if (state === 'needs_setup') return s.memoryProviderStateNeedsSetup;
  if (state === 'disabled') return s.memoryProviderStateDisabled;
  if (state === 'missing') return s.memoryProviderStateMissing;
  if (state === 'error') return s.memoryProviderStateError;
  return '';
}

export function memoryPickerStateLabel(state: MemoryLayerBackendState, lang: AppLanguage): string {
  if (state === 'ready') return yuyuUiCopy(lang).memoryProviderReady;
  return memoryStateSuffix(state, hostAdminStrings(lang));
}

export function memoryStatusInk(state: MemoryLayerBackendState, palette: ThemePalette): string {
  if (state === 'ready') return palette.ok;
  if (state === 'needs_setup') return palette.warning;
  if (state === 'error' || state === 'missing') return palette.dangerStrong;
  return palette.ink3;
}

export function memoryStatusTint(state: MemoryLayerBackendState, palette: ThemePalette): string {
  if (state === 'ready') return palette.successTint;
  if (state === 'needs_setup') return palette.warningTint;
  if (state === 'error' || state === 'missing') return palette.dangerTint;
  return palette.subtle;
}

export function memoryLayerShortLabel(layer: MemoryLayer, s: HostAdminStrings): string {
  if (layer === 'global') return s.memoryProviderLayerGlobal;
  if (layer === 'project') return s.memoryProviderLayerProject;
  return s.memoryProviderLayerBot;
}

export function memoryLayerFullLabel(layer: MemoryLayer, s: HostAdminStrings): string {
  if (layer === 'global') return s.memoryProviderLayerGlobalFull;
  if (layer === 'project') return s.memoryProviderLayerProjectFull;
  return s.memoryProviderLayerBotFull;
}

@Component
export struct MemorySourcePill {
  @Prop providerName: string = '';
  @Prop state: MemoryLayerBackendState = 'ready';
  @Prop statusText: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  private labelText(): string {
    const s = hostAdminStrings(this.language);
    const suffix = this.state !== 'ready' ? memoryStateSuffix(this.state, s) : '';
    if (suffix.length > 0) {
      return `${this.providerName} · ${suffix}`;
    }
    if (this.statusText.trim().length > 0) {
      return `${this.providerName} · ${this.statusText.trim()}`;
    }
    return this.providerName;
  }

  private pillTint(): string {
    if (this.state === 'ready') return this.palette.successTint;
    if (this.state === 'needs_setup') return this.palette.warningTint;
    if (this.state === 'error' || this.state === 'missing') return this.palette.dangerTint;
    return this.palette.subtle;
  }

  private pillInk(): string {
    if (this.state === 'ready') return this.palette.ok;
    if (this.state === 'needs_setup') return this.palette.warning;
    if (this.state === 'error' || this.state === 'missing') return this.palette.dangerStrong;
    return this.palette.ink2;
  }

  build() {
    Row({ space: 5 }) {
      Text(this.labelText())
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.pillInk())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 220 });
      YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.pillInk() });
    }
    .padding({ left: 9, right: 8, top: 4, bottom: 4 })
    .borderRadius(999)
    .backgroundColor(this.pillTint())
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onTap());
  }
}

@Component
export struct MemoryReadOnlyPill {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 4 }) {
      YuyuIcon({ icon: 'lock', iconSize: 10, tint: this.palette.ink3 });
      Text(hostAdminStrings(this.language).memoryEntryReadOnly)
        .fontSize(scaledFont(10.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
    }
    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
    .borderRadius(999)
    .backgroundColor(this.palette.subtle)
    .border({ width: 0.5, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Center);
  }
}

@Component
export struct MemorySemanticBadge {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 4 }) {
      YuyuIcon({ icon: 'sparkles', iconSize: 11, tint: this.palette.control });
      Text(hostAdminStrings(this.language).memorySemanticBadge)
        .fontSize(scaledFont(10.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control);
    }
    .padding({ left: 7, right: 7, top: 3, bottom: 3 })
    .borderRadius(999)
    .backgroundColor(this.palette.controlTint)
    .alignItems(VerticalAlign.Center);
  }
}

@Component
export struct MemoryDegradedGuideCard {
  @Prop providerName: string = '';
  @Prop status: MemoryLayerBackendStatus;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenPluginSettings: () => void = () => {};
  onSwitchToBuiltin: () => void = () => {};

  private titleText(): string {
    const s = hostAdminStrings(this.language);
    if (this.status.state === 'needs_setup') {
      return s.memoryDegradedNeedsSetupTitle.replace('{provider}', this.providerName);
    }
    if (this.status.state === 'disabled') {
      return s.memoryDegradedDisabledTitle.replace('{provider}', this.providerName);
    }
    if (this.status.state === 'missing') {
      return s.memoryDegradedMissingTitle.replace('{provider}', this.providerName);
    }
    return s.memoryDegradedErrorTitle.replace('{provider}', this.providerName);
  }

  private bodyText(): string {
    const s = hostAdminStrings(this.language);
    if (this.status.state === 'needs_setup') return s.memoryDegradedNeedsSetupBody;
    if (this.status.state === 'disabled') return s.memoryDegradedDisabledBody;
    if (this.status.state === 'missing') return s.memoryDegradedMissingBody;
    return s.memoryDegradedErrorBody;
  }

  private iconName(): string {
    if (this.status.state === 'needs_setup') return 'sliders';
    if (this.status.state === 'missing') return 'marketplace';
    return 'alert';
  }

  private iconTint(): string {
    if (this.status.state === 'needs_setup') return this.palette.warning;
    if (this.status.state === 'disabled') return this.palette.ink2;
    return this.palette.danger;
  }

  private iconBg(): string {
    if (this.status.state === 'needs_setup') return this.palette.warningTint;
    if (this.status.state === 'disabled') return this.palette.subtle;
    return this.palette.dangerTint;
  }

  build() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: this.iconName(), iconSize: 20, tint: this.iconTint() });
      }
      .width(42)
      .height(42)
      .borderRadius(21)
      .backgroundColor(this.iconBg());

      Text(this.titleText())
        .fontSize(scaledFont(15.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .textAlign(TextAlign.Center);

      Text(this.bodyText())
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .textAlign(TextAlign.Center)
        .lineHeight(19);

      if (this.status.error !== undefined && this.status.error !== null && this.status.error.trim().length > 0) {
        Text(this.status.error.trim())
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .borderRadius(8)
          .backgroundColor(this.palette.subtle)
          .width('100%');
      }

      Column({ space: 8 }) {
        Button(hostAdminStrings(this.language).memoryDegradedOpenPluginSettings, { type: ButtonType.Normal })
          .width('100%')
          .height(40)
          .borderRadius(12)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.control)
          .enabled(!this.busy)
          .onClick((): void => this.onOpenPluginSettings());

        Button(hostAdminStrings(this.language).memoryDegradedSwitchToBuiltin, { type: ButtonType.Normal })
          .width('100%')
          .height(40)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .borderRadius(12)
          .enabled(!this.busy)
          .onClick((): void => this.onSwitchToBuiltin());
      }
      .width('100%')
      .padding({ top: 4 });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 18, right: 18, top: 22, bottom: 18 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }
}
