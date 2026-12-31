// The top of a workflow's page: its name with where it came from, what was asked when no
// conversation tells that, and how it stands.

import { parseMarkdown } from '@yuyu/kit';
import type { WorkflowPace } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { paceLabel, workflowCopy } from '../theme/WorkflowStrings';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import type { WorkflowStand } from '../yuyu/YuyuWorkflowPage';
import { HostMarkdownText } from './ArtifactLinkHosts';
import { WorkflowTextButton, WorkflowTile } from './WorkflowCardParts';

@Component
export struct WorkflowPageHead {
  @Prop title: string = '';
  @Prop origin: string = '';
  @Prop states: string = '';
  @Prop ended: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;

  build() {
    Row({ space: 14 }) {
      WorkflowTile({
        side: 56, raised: true, states: this.states, ended: this.ended, markSize: 30, palette: this.palette,
        isDark: this.isDark, reduceMotion: this.reduceMotion,
      });
      Column() {
        Text(this.title)
          .fontSize(scaledFont(22, this.textSizeIndex))
          .lineHeight(scaledFont(29, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .letterSpacing(-0.3)
          .fontColor(this.palette.ink)
          .maxLines(4)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.origin)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .lineHeight(scaledFont(20, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .fontFeature("'tnum' 1")
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 2 });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: 20, right: 20, top: 4, bottom: 18 });
  }
}

/** As much of a request as shows until it is unfolded. */
const FOLDED: number = 132;

@Component
export struct WorkflowRequest {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop text: string = '';
  @Prop pace: WorkflowPace | undefined = undefined;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private open: boolean = false;
  @State private whole: number = 0;

  build() {
    Column({ space: 6 }) {
      Scroll() {
        Column() {
          HostMarkdownText({
            store: this.store, hostId: this.hostId, blocks: parseMarkdown(this.text), palette: this.palette,
            language: this.lang, textSizeIndex: this.store.textSizeIndex, isDark: this.isDark,
          });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
          if (typeof next.height === 'number') this.whole = next.height;
        });
      }
      .width('100%')
      .align(Alignment.Top)
      .constraintSize({ maxHeight: this.open ? Number.MAX_VALUE : FOLDED })
      .enableScrollInteraction(false)
      .scrollBar(BarState.Off);
      if (this.whole > FOLDED + 2) {
        WorkflowTextButton({
          label: this.open ? workflowCopy(this.lang).showLess : workflowCopy(this.lang).showMore,
          palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => { this.open = !this.open; },
        });
      }
      if (this.pace !== undefined) {
        Text(paceLabel(this.pace!, this.lang))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .borderRadius(8)
          .backgroundColor(this.palette.subtle)
          .margin({ top: 2 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 16, right: 16, top: 13, bottom: 14 })
    .borderRadius(20)
    .backgroundColor(this.palette.card)
    .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 20 });
  }
}

@Component
export struct WorkflowStatus {
  @Prop stand: WorkflowStand;
  /** It runs and can be reached. */
  @Prop stoppable: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private pressed: boolean = false;
  onStop: () => void = () => {};

  private ink(): string {
    return this.stand.tone === 'att' ? this.palette.att
      : this.stand.tone === 'danger' ? this.palette.danger : this.palette.ink3;
  }

  /** Large text leaves no room for the button beside the step's name. */
  private stacked(): boolean {
    return this.textSizeIndex >= 5;
  }

  @Builder
  private StopPill() {
    Text(returnCopy(this.lang).stop)
      .fontSize(scaledFont(15.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink)
      .maxLines(1)
      .textAlign(TextAlign.Center)
      .constraintSize({ minHeight: 38 })
      .padding({ left: 19, right: 19 })
      .borderRadius(19)
      .backgroundColor(this.pressed ? this.palette.selected : this.palette.subtle)
      .responseRegion({ x: 0, y: -3, width: '100%', height: 44 })
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(returnCopy(this.lang).stopWorkflow)
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) this.pressed = true;
        else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
      })
      .onClick((): void => this.onStop());
  }

  build() {
    Flex({
      direction: this.stacked() ? FlexDirection.Column : FlexDirection.Row,
      alignItems: this.stacked() ? ItemAlign.Start : ItemAlign.Center,
    }) {
      Column() {
        Text(this.stand.small)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .lineHeight(scaledFont(18, this.textSizeIndex))
          .fontColor(this.ink());
        Text(this.stand.big)
          .fontSize(scaledFont(30, this.textSizeIndex))
          .lineHeight(scaledFont(38, this.textSizeIndex))
          .fontWeight(600)
          .letterSpacing(-0.6)
          .fontColor(this.palette.ink)
          .fontFeature("'tnum' 1")
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.stand.line)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .lineHeight(scaledFont(20, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .fontFeature("'tnum' 1");
      }
      .flexGrow(1)
      .flexShrink(1)
      .alignItems(HorizontalAlign.Start)
      .accessibilityGroup(true);
      if (this.stoppable) {
        Column() {
          this.StopPill();
        }
        .margin({ left: this.stacked() ? 0 : 12, top: this.stacked() ? 12 : 0 });
      }
    }
    .width('100%')
    .padding({ left: 18, right: 16, top: 14, bottom: 15 })
    .borderRadius(24)
    .backgroundColor(this.palette.card)
    .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 24 });
  }
}
