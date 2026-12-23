// Custom project icon renderer, MarkTile container, and shared AskDot / TypingBadge marks,
// ported 1:1 from Kettu for iOS ProjectIconMark.swift and HomeProjects.swift.

import { projectIconGlyphKey } from '@yuyu/kit';
import type { ProjectIcon, ProjectIconColor } from '@yuyu/kit';
import { image } from '@kit.ImageKit';
import { loadProjectPicture, projectPicture } from '../state/ProjectPictures';
import type { ThemePalette } from '../theme/Palette';
import { DashedFolder, ProjectFolderMark } from './ComposerParts';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export type ProjectIconFallbackKind = 'folder' | 'line' | 'dashed';

/** Resolves a custom ProjectIconColor token to its light/dark hex color from ThemePalette. */
export function projectIconColorHex(color: ProjectIconColor | undefined, palette: ThemePalette): string {
  switch (color) {
    case 'red': return palette.projectIconRed;
    case 'orange': return palette.projectIconOrange;
    case 'yellow': return palette.projectIconYellow;
    case 'green': return palette.projectIconGreen;
    case 'blue': return palette.projectIconBlue;
    case 'purple': return palette.projectIconPurple;
    case 'pink': return palette.projectIconPink;
    case 'slate': return palette.projectIconSlate;
    default: return palette.ink2;
  }
}

/**
 * Renders a project's custom icon (Hugeicons glyph + color, single grapheme emoji, or picture),
 * or falls back to the two-tone blue folder (with repo branch badge), line folder, or dashed folder.
 */
@Component
export struct ProjectIconMark {
  @Prop @Watch('showPicture') icon: ProjectIcon | undefined = undefined;
  @Prop markSize: number = 16;
  @Prop fallbackKind: ProjectIconFallbackKind = 'folder';
  @Prop repo: boolean = false;
  @Prop defaultIconTint: string = '';
  @Prop palette: ThemePalette;
  @State private picture: image.PixelMap | undefined = undefined;

  aboutToAppear(): void {
    this.showPicture();
  }

  private pictureUrl(): string | undefined {
    return this.icon !== undefined && this.icon.kind === 'image' ? this.icon.dataUrl : undefined;
  }

  /** The folder stays until the picture is read, and when it cannot be. */
  private showPicture(): void {
    const url = this.pictureUrl();
    this.picture = url !== undefined ? projectPicture(url) : undefined;
    if (url === undefined || this.picture !== undefined) return;
    void loadProjectPicture(url).then((picture: image.PixelMap | undefined): void => {
      if (this.pictureUrl() === url) this.picture = picture;
    });
  }

  private resolvedTint(): string {
    if (this.icon !== undefined && this.icon.kind === 'icon') {
      if (this.icon.color !== undefined) {
        return projectIconColorHex(this.icon.color, this.palette);
      }
      return this.defaultIconTint.length > 0 ? this.defaultIconTint : this.palette.ink2;
    }
    return this.defaultIconTint.length > 0 ? this.defaultIconTint : this.palette.ink3;
  }

  build() {
    if (this.icon !== undefined && this.icon.kind === 'icon') {
      YuyuIcon({
        icon: projectIconGlyphKey(this.icon.value),
        iconSize: this.markSize,
        tint: this.resolvedTint(),
      });
    } else if (this.icon !== undefined && this.icon.kind === 'emoji') {
      Stack({ alignContent: Alignment.Center }) {
        Text(this.icon.value)
          .fontSize(Math.max(10, Math.round(this.markSize * 0.88)))
          .maxLines(1)
          .textAlign(TextAlign.Center);
      }
      .width(this.markSize)
      .height(this.markSize);
    } else if (this.picture !== undefined) {
      Image(this.picture)
        .width(this.markSize)
        .height(this.markSize)
        .objectFit(ImageFit.Contain)
        .borderRadius(Math.round(this.markSize * 0.2))
        .draggable(false);
    } else if (this.fallbackKind === 'dashed') {
      DashedFolder({ markSize: this.markSize, tint: this.resolvedTint() });
    } else if (this.fallbackKind === 'line') {
      YuyuIcon({ icon: 'folder', iconSize: this.markSize, tint: this.resolvedTint() });
    } else {
      ProjectFolderMark({ markSize: this.markSize, repo: this.repo });
    }
  }
}

/** Fox-orange waiting dot with subtle pulse, matching iOS AskDot. */
@Component
export struct AskDot {
  @Prop dotSize: number = 10;
  @Prop ringColor: string = '#FFFFFF';
  @Prop palette: ThemePalette;
  @Prop reduceMotion: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Circle()
        .width(this.dotSize)
        .height(this.dotSize)
        .fill(this.palette.attDot)
        .stroke(this.ringColor)
        .strokeWidth(2);
    }
    .width(this.dotSize)
    .height(this.dotSize)
    .accessibilityLevel('no');
  }
}

/** Compact rounded pill badge hosting 3x3 TurnDots for a running tile corner overlay. */
@Component
export struct RunningCornerBadge {
  @Prop palette: ThemePalette;
  @Prop ringColor: string = '#FFFFFF';
  @Prop reduceMotion: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      TurnDots({
        phase: 'chase',
        color: this.palette.online,
        dotGridSize: 9,
        reduceMotion: this.reduceMotion,
      });
    }
    .width(18)
    .height(14)
    .borderRadius(7)
    .backgroundColor(this.palette.raised)
    .border({ width: 1.5, color: this.ringColor })
    .accessibilityLevel('no');
  }
}

/**
 * 34vp rounded tile hosting ProjectIconMark (or DashedFolder for No project)
 * with optional top-trailing AskDot and bottom-trailing RunningCornerBadge.
 */
@Component
export struct ProjectTile {
  @Prop icon: ProjectIcon | undefined = undefined;
  @Prop isNoProject: boolean = false;
  @Prop repo: boolean = false;
  @Prop tileSize: number = 34;
  @Prop waits: boolean = false;
  @Prop running: boolean = false;
  @Prop groundColor: string = '';
  @Prop palette: ThemePalette;
  @Prop reduceMotion: boolean = false;

  private tileRadius(): number {
    return Math.round(this.tileSize * 0.28);
  }

  private innerSize(): number {
    return Math.round(this.tileSize * 0.56);
  }

  private ringBg(): string {
    return this.groundColor.length > 0 ? this.groundColor : this.palette.app;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Stack({ alignContent: Alignment.Center }) {
        ProjectIconMark({
          icon: this.isNoProject ? undefined : this.icon,
          markSize: this.innerSize(),
          fallbackKind: this.isNoProject ? 'dashed' : 'folder',
          repo: this.repo,
          defaultIconTint: this.palette.ink2,
          palette: this.palette,
        });
      }
      .width(this.tileSize)
      .height(this.tileSize)
      .borderRadius(this.tileRadius())
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line });

      if (this.waits) {
        AskDot({
          dotSize: 11,
          ringColor: this.ringBg(),
          palette: this.palette,
          reduceMotion: this.reduceMotion,
        })
          .position({ x: this.tileSize - 8, y: -3 });
      }
      if (this.running && !this.waits) {
        RunningCornerBadge({
          palette: this.palette,
          ringColor: this.ringBg(),
          reduceMotion: this.reduceMotion,
        })
          .position({ x: this.tileSize - 14, y: this.tileSize - 11 });
      }
    }
    .width(this.tileSize)
    .height(this.tileSize);
  }
}
