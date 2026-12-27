import { pullRequestStateLabel } from '@yuyu/kit';
import type { GitHubReference } from '@yuyu/kit';
import type { GitHubDetail } from '../state/GitFilesProtocol';
import type { GitHubReferences } from '../state/GitHubReferences';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { YuyuIcon } from './YuyuIcon';

export function referenceStateLabel(state: string, language: AppLanguage): string {
  if (state === 'not_planned') return yuyuUiCopy(language).githubNotPlanned;
  return pullRequestStateLabel(state === 'completed' ? 'closed' : state, language);
}

@Component
export struct GitHubReferenceChip {
  references?: GitHubReferences;
  @Prop @Watch('sync') reference: GitHubReference | null = null;
  @Prop @Watch('sync') visible: boolean = false;
  @Prop fallback: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private detail: GitHubDetail | undefined = undefined;
  private onScreen: boolean = false;
  private changed = (): void => {
    this.detail = this.reference ? this.references?.lookup(this.reference) : undefined;
  };

  aboutToAppear(): void {
    this.sync();
  }

  aboutToDisappear(): void {
    this.references?.hide(this.changed);
  }

  private sync(): void {
    if ((this.fallback ? this.onScreen : this.visible) && this.reference) {
      this.references?.show([this.reference], this.changed);
    } else {
      this.references?.hide(this.changed);
    }
    this.changed();
  }

  private open(): void {
    if (!this.reference) return;
    const url = this.references ? this.references.link(this.reference) : this.reference.href;
    if (url) askLinkConfirmation(url);
    else this.references?.onOpen(this.reference.href);
  }

  private tint(): string {
    switch (this.detail?.state) {
      case 'open': return this.palette.success;
      case 'merged':
      case 'completed': return this.palette.violet;
      case 'closed': return this.palette.danger;
      default: return this.palette.ink2;
    }
  }

  build() {
    if (this.reference && (this.fallback || this.detail)) {
      Row({ space: 6 }) {
        YuyuIcon({
          icon: (this.detail?.ref.kind ?? this.reference.kind) === 'pr' ? 'pr' : 'github',
          iconSize: 13, tint: this.palette.ink2,
        });
        Text(this.reference.label)
          .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
          .maxLines(1).constraintSize({ maxWidth: this.detail ? '35%' : 132 })
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.detail) {
          Text(this.detail.title)
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink)
            .fontWeight(FontWeight.Medium).maxLines(1).layoutWeight(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(referenceStateLabel(this.detail.state, this.language))
            .fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.tint()).maxLines(1).flexShrink(0)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(8).backgroundColor(this.palette.subtle);
        }
      }
      .width(this.detail ? '100%' : 'auto')
      .constraintSize({ maxWidth: this.fallback ? 340 : '100%' })
      .margin({ top: this.fallback ? 0 : 6 })
      .padding({ left: 8, right: 8, top: 5, bottom: 5 })
      .backgroundColor(this.palette.card).borderRadius(9)
      .border({ width: 0.5, color: this.palette.line })
      .onClick((): void => this.open())
      .onVisibleAreaChange([0], (visible: boolean): void => {
        if (!this.fallback || visible === this.onScreen) return;
        this.onScreen = visible;
        this.sync();
      });
    }
  }
}
