import { providerArtwork } from '../theme/ProviderArtwork';
import type { ProviderArtwork } from '../theme/ProviderArtwork';
import type { ThemePalette } from '../theme/Palette';
import { YuyuIcon } from './YuyuIcon';

/** Provider brands take priority over the generic computer mark, including for local runtimes. */
@Component
export struct ProviderMark {
  @Prop palette: ThemePalette;
  @Prop name: string;
  @Prop icon: string = '';
  @Prop presetId: string = '';
  @Prop local: boolean = false;
  @Prop markSize: number = 24;

  private art(): ProviderArtwork | undefined {
    return providerArtwork(this.icon, this.presetId);
  }

  private isComputer(): boolean {
    const key = (this.icon.trim() || this.presetId.trim()).toLowerCase();
    return this.local || key === 'cliproxy' || key === 'cliproxyapi' || key === 'local';
  }

  build() {
    Stack() {
      if (this.art() !== undefined) {
        if (this.art()?.mono) {
          // Tint only the ink mask. Keep any fixed-color details in the original artwork.
          Stack() {
            Image((this.art() as ProviderArtwork).image)
              .width(this.markSize).height(this.markSize).objectFit(ImageFit.Contain)
            Row()
              .width(this.markSize).height(this.markSize).backgroundColor(this.palette.ink)
              .blendMode(BlendMode.SRC_IN)
          }
          .blendMode(BlendMode.SRC_OVER, BlendApplyType.OFFSCREEN)
          if (this.art()?.accent !== undefined) {
            Image(this.art()?.accent as Resource)
              .width(this.markSize).height(this.markSize).objectFit(ImageFit.Contain)
          }
        } else {
          Image((this.art() as ProviderArtwork).image)
            .width(this.markSize).height(this.markSize).objectFit(ImageFit.Contain)
            .borderRadius(this.art()?.tile ? this.markSize * 0.22 : 0)
        }
      } else if (this.isComputer()) {
        YuyuIcon({ icon: 'computer', iconSize: this.markSize, tint: this.palette.ink })
      } else {
        Text((Array.from(this.name.trim())[0] ?? 'P').toUpperCase())
          .fontSize(this.markSize * 0.56).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).textAlign(TextAlign.Center)
          .width(this.markSize).height(this.markSize)
          .borderRadius(this.markSize * 0.22).backgroundColor(this.palette.subtle)
      }
    }
    .width(this.markSize).height(this.markSize)
    .accessibilityLevel('no')
  }
}
