// The two halves in the bar of a conversation and of the workflow it started, the conversation on
// the left. A tap on one goes there and stops nothing; the half that is open carries its page's
// menu, as the title in its place did.

import { curves } from '@kit.ArkUI';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { glassEdge, glassOptions, glassShadow } from './GlassParts';
import { WorkflowRing, WorkflowWhoMark } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

export type WorkflowHalf = 'source' | 'workflow';

/** The mark, the gap after it and the room at both ends of a half. */
const BESIDE_WORDS = 16 + 6 + 22;
/** How much of the switch the workflow's half may take. */
const WORKFLOW_MOST = 0.7;

@Component
export struct WorkflowTabs {
  /** The half that is open. */
  @Prop @Watch('settle') at: WorkflowHalf = 'source';
  @Prop name: string = '';
  @Prop agentId: string = '';
  /** What became of the conversation, in place of its agent's mark. */
  @Prop icon: string = '';
  @Prop states: string = '';
  @Prop ended: boolean = false;
  @Prop label: string = '';
  /** The label with what the ring only shows, read out. */
  @Prop spoken: string = '';
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  /** Where the pill is: ahead of the page it leads to, once the other half was tapped. */
  @State private pill: WorkflowHalf = 'source';
  @State private first: number = 0;
  @State private wide: number = 0;
  private timer: number = -1;
  onGo: () => void = () => {};
  onMenu: () => void = () => {};

  aboutToAppear(): void {
    this.pill = this.at;
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer);
  }

  settle(): void {
    this.slide(this.at);
  }

  private slide(to: WorkflowHalf): void {
    if (this.reduceMotion || this.still) {
      this.pill = to;
      return;
    }
    this.getUIContext().animateTo({ curve: curves.springMotion(0.32, 0.86) }, (): void => { this.pill = to; });
  }

  private tap(half: WorkflowHalf): void {
    if (half === this.at) {
      this.onMenu();
      return;
    }
    this.slide(half);
    clearTimeout(this.timer);
    // The other page is over this one by now, or never came.
    this.timer = setTimeout((): void => { this.pill = this.at; }, 700);
    this.onGo();
  }

  private wordSize(): number {
    return Math.min(18, scaledFont(15, this.textSizeIndex));
  }

  /** A half with all of its words. */
  private widthOf(words: string): number {
    const ui = this.getUIContext();
    return ui.px2vp(Number(ui.getMeasureUtils().measureTextSize({
      textContent: words, fontSize: `${this.wordSize()}fp`, fontWeight: 600, maxLines: 1,
    }).width)) + BESIDE_WORDS;
  }

  /** The count, which the ring shows too, gives way once less than four characters or so of the name would be left. */
  private workflow(): string {
    if (this.wide <= 0 || this.wide - this.widthOf(this.label) >= Math.min(this.widthOf(this.name), 104)) return this.label;
    return returnCopy(this.language).workflow;
  }

  /** Both weights take the same room, so the halves stay where they are as the pill slides. */
  @Builder
  private Words(half: WorkflowHalf) {
    Stack({ alignContent: Alignment.Start }) {
      Text(half === 'source' ? this.name : this.workflow())
        .fontSize(this.wordSize())
        .maxFontScale(1.2)
        .fontWeight(600)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .visibility(this.pill === half ? Visibility.Visible : Visibility.Hidden)
        .fontColor(this.palette.ink);
      Text(half === 'source' ? this.name : this.workflow())
        .fontSize(this.wordSize())
        .maxFontScale(1.2)
        .fontWeight(FontWeight.Medium)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .visibility(this.pill === half ? Visibility.Hidden : Visibility.Visible)
        .fontColor(this.palette.ink2);
    }
    .constraintSize({
      maxWidth: half === 'workflow' && this.wide > 0 ? this.wide * WORKFLOW_MOST - BESIDE_WORDS : '100%',
    })
    .flexShrink(1);
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column()
        .width(this.pill === 'source' ? this.first : Math.max(0, this.wide - this.first))
        .height(36)
        .borderRadius(18)
        .backgroundColor(this.palette.selected)
        .translate({ x: this.pill === 'source' ? 0 : this.first });

      Flex({ alignItems: ItemAlign.Center }) {
        Row({ space: 6 }) {
          if (this.icon.length > 0) {
            YuyuIcon({
              icon: this.icon, iconSize: 17, tint: this.pill === 'source' ? this.palette.ink : this.palette.ink2,
            });
          } else if (this.agentId.length > 0) {
            Stack() {
              WorkflowWhoMark({ who: this.agentId, markSize: 16, palette: this.palette, isDark: this.isDark });
            }
            .grayscale(this.pill === 'source' ? 0 : 1)
            .opacity(this.pill === 'source' ? 1 : 0.6);
          }
          this.Words('source');
        }
        .flexGrow(1)
        .flexShrink(1)
        .height(36)
        .padding({ left: 11, right: 11 })
        .justifyContent(FlexAlign.Center)
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilitySelected(this.at === 'source')
        .accessibilityText(this.name)
        .accessibilityDescription(this.at === 'source' ? returnCopy(this.language).sessionMenu : '')
        .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
        .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
          if (typeof next.width === 'number' && next.width > 0) this.first = next.width;
        })
        .onClick((): void => this.tap('source'));

        Row({ space: 6 }) {
          WorkflowRing({
            states: this.states, ended: this.ended, box: 16, palette: this.palette, reduceMotion: this.reduceMotion,
          });
          this.Words('workflow');
        }
        .flexGrow(1)
        .flexShrink(0)
        .height(36)
        .constraintSize({ maxWidth: this.wide > 0 ? this.wide * WORKFLOW_MOST : '70%' })
        .padding({ left: 11, right: 11 })
        .justifyContent(FlexAlign.Center)
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilitySelected(this.at === 'workflow')
        .accessibilityText(this.spoken.length > 0 ? this.spoken : this.label)
        .accessibilityDescription(this.at === 'workflow' ? returnCopy(this.language).taskMenu : '')
        .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
        .onClick((): void => this.tap('workflow'));
      }
      .width('100%')
      .height(36)
      .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
        if (typeof next.width === 'number' && next.width > 0) this.wide = next.width;
      });
    }
    .width('100%')
    .height(44)
    .padding(4)
    .borderRadius(22)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark))
    .shadow(glassShadow(this.isDark));
  }
}
