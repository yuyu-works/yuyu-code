// Edge outline scrubber overlay for long conversation threads (`sessions.outline`),
// letting users scrub or tap user-turn ticks to jump across loaded or historical turns.

import type { OutlineEntry } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';

function outlineExcerpt(entry: OutlineEntry): string {
  const raw = (entry.title !== undefined && entry.title.trim().length > 0 ? entry.title : entry.text).trim();
  const collapsed = raw.replace(/\s+/g, ' ');
  return collapsed.length > 84 ? `${collapsed.slice(0, 83)}…` : collapsed;
}

@Component
export struct OutlineScrubber {
  @Prop entries: OutlineEntry[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State activeIndex: number = -1;
  @State listOpen: boolean = false;
  private railHeight: number = 200;
  onJump: (entryId: string) => void = () => {};

  private visibleTicks(): OutlineEntry[] {
    if (this.entries.length <= 24) return this.entries;
    const step = (this.entries.length - 1) / 23;
    const sampled: OutlineEntry[] = [];
    for (let i = 0; i < 24; i++) {
      const idx = Math.min(this.entries.length - 1, Math.round(i * step));
      sampled.push(this.entries[idx]);
    }
    return sampled;
  }

  private indexForLocalY(localY: number): number {
    if (this.entries.length === 0) return -1;
    const ratio = Math.max(0, Math.min(1, localY / Math.max(1, this.railHeight)));
    return Math.min(this.entries.length - 1, Math.floor(ratio * this.entries.length));
  }

  build() {
    if (this.entries.length >= 4) {
      Row({ space: 8 }) {
        // Floating preview pill while scrubbing, or full turn picker when tapped
        if (this.activeIndex >= 0 && this.activeIndex < this.entries.length) {
          Column({ space: 2 }) {
            Text(sessionStrings(this.language).outlineTurnNumber.replace('{n}', String(this.activeIndex + 1)))
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.control);
            Text(outlineExcerpt(this.entries[this.activeIndex]))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .width(210)
          .padding({ left: 11, right: 11, top: 8, bottom: 8 })
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 12, color: this.isDark ? '#55000000' : '#1E000000', offsetY: 4 });
        } else if (this.listOpen) {
          Column({ space: 0 }) {
            Row() {
              Text(sessionStrings(this.language).outlineTitle)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
              Text(sessionStrings(this.language).closeLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.control)
                .onClick((): void => { this.listOpen = false; });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 9, bottom: 7 });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

            Scroll() {
              Column({ space: 2 }) {
                ForEach(this.entries, (entry: OutlineEntry, idx: number) => {
                  Row({ space: 8 }) {
                    Text(`${idx + 1}`)
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.faint)
                      .width(20);
                    Text(outlineExcerpt(entry))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Top)
                  .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                  .borderRadius(8)
                  .onClick((): void => {
                    this.listOpen = false;
                    this.onJump(entry.id);
                  });
                }, (entry: OutlineEntry): string => entry.id);
              }
              .width('100%')
              .padding(4);
            }
            .width('100%')
            .constraintSize({ maxHeight: 260 })
            .scrollBar(BarState.Off);
          }
          .width(248)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 16, color: this.isDark ? '#66000000' : '#24000000', offsetY: 5 })
          .clip(true);
        }

        // Trailing edge tick rail
        Column({ space: 5 }) {
          ForEach(this.visibleTicks(), (tick: OutlineEntry, idx: number) => {
            Row()
              .width(this.activeIndex >= 0 && this.entries[this.activeIndex]?.id === tick.id ? 10 : 6)
              .height(2.5)
              .borderRadius(1.5)
              .backgroundColor(this.activeIndex >= 0 && this.entries[this.activeIndex]?.id === tick.id
                ? this.palette.control
                : this.palette.faint)
              .opacity(this.activeIndex >= 0 ? 0.95 : 0.6);
          }, (tick: OutlineEntry, idx: number): string => `${idx}:${tick.id}`);
        }
        .alignItems(HorizontalAlign.End)
        .justifyContent(FlexAlign.Center)
        .padding({ left: 10, right: 5, top: 12, bottom: 12 })
        .onAreaChange((_old: Area, next: Area): void => {
          this.railHeight = Math.max(60, Number(next.height));
        })
        .onClick((): void => {
          this.listOpen = !this.listOpen;
        })
        .gesture(
          PanGesture({ direction: PanDirection.Vertical, distance: 4 })
            .onActionStart((event: GestureEvent): void => {
              this.listOpen = false;
              const finger = event.fingerList[0];
              if (finger !== undefined) {
                this.activeIndex = this.indexForLocalY(finger.localY);
              }
            })
            .onActionUpdate((event: GestureEvent): void => {
              const finger = event.fingerList[0];
              if (finger !== undefined) {
                this.activeIndex = this.indexForLocalY(finger.localY);
              }
            })
            .onActionEnd((): void => {
              const chosen = this.activeIndex;
              this.activeIndex = -1;
              if (chosen >= 0 && chosen < this.entries.length) {
                this.onJump(this.entries[chosen].id);
              }
            })
            .onActionCancel((): void => {
              this.activeIndex = -1;
            }),
        );
      }
      .alignItems(VerticalAlign.Center)
      .hitTestBehavior(HitTestMode.Transparent);
    }
  }
}
