// Overview View 3 · Resolved History:
// Groups completed `agentInbox` items and resolved blocking decisions by local calendar day
// (Today / Yesterday / Calendar date), displaying outcomes, notes, timestamps, one-tap Reopen,
// and Open session.

import { groupResolvedByDay } from '@yuyu/kit';
import type { AgentInboxItem, BotView, OverviewDoneDayGroup, TeamDeskState } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { TEAM_STATE_KEY } from '../state/TeamState';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  fmtOverviewCount,
  fmtOverviewDayHeading,
  overviewStrings,
} from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { teamHandledRows } from '../yuyu/YuyuTeamViewText';
import { AgentBubble } from './AgentMark';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { buildOverviewResolvedEntries } from './OverviewReviewTypes';
import type { OverviewResolvedEntry } from './OverviewReviewTypes';
import { TeamHandledLine } from './TeamOverviewParts';

function formatResolvedClock(epochMs: number): string {
  const d = new Date(epochMs);
  const h = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
  const m = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
  return `${h}:${m}`;
}

@Component
export struct OverviewResolvedView {
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @ObjectLink store: AppStore;
  @Prop hostScope: string | null = null;
  @Prop isWide: boolean = false;
  @Prop bottomPadding: number = 28;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenTeam: (teamId: string) => void = () => {};
  onReopened: () => void = () => {};

  @State reopeningKey: string = '';

  private botFor(entry: OverviewResolvedEntry): BotView | undefined {
    if (entry.botId.length === 0) return undefined;
    return this.store.botById(entry.hostId, entry.botId);
  }

  private async reopenEntry(entry: OverviewResolvedEntry): Promise<void> {
    if (entry.kind !== 'message' || entry.inboxItem === undefined) return;
    if (this.reopeningKey.length > 0) return;
    const msg: AgentInboxItem = entry.inboxItem;
    this.reopeningKey = entry.key;
    try {
      await this.store.reopenAgentInbox(entry.hostId, msg.id);
      this.store.showToast(overviewStrings(this.lang).toastReopened);
      this.onReopened();
    } catch (error) {
      this.store.showToast(
        formatAppActionFailure('overview_reopen_inbox', error as BotActionError, this.lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.reopeningKey = '';
    }
  }

  private openEntryTarget(entry: OverviewResolvedEntry): void {
    if (entry.taskId !== undefined && entry.taskId.length > 0) {
      this.onOpenTask(entry.hostId, entry.taskId);
      return;
    }
    if (entry.sessionId !== undefined && entry.sessionId.length > 0) {
      this.onOpenSession(entry.sessionId);
    }
  }

  build() {
    this.ResolvedBody(
      buildOverviewResolvedEntries(this.store, this.hostScope, this.lang, teamHandledRows(this.teamState, this.lang)),
    );
  }

  @Builder
  private ResolvedBody(entries: OverviewResolvedEntry[]) {
    if (entries.length === 0) {
      Column({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 22, tint: this.palette.faint });
        }
        .width(44)
        .height(44)
        .borderRadius(22)
        .backgroundColor(this.palette.subtle);

        Text(overviewStrings(this.lang).resolvedEmptyTitle)
          .fontSize(scaledFont(15.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);

        Text(overviewStrings(this.lang).resolvedEmptyDesc)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 300 });
      }
      .width('100%')
      .layoutWeight(1)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 24, right: 24, bottom: this.bottomPadding });
    } else {
      this.GroupedList(
        entries.length,
        groupResolvedByDay(
          entries,
          (e: OverviewResolvedEntry): number => e.at,
          (e: OverviewResolvedEntry): string => e.key,
          Date.now(),
        ),
      );
    }
  }

  @Builder
  private GroupedList(totalCount: number, groups: OverviewDoneDayGroup<OverviewResolvedEntry>[]) {
    Scroll() {
      Column() {
        Column({ space: 14 }) {
          Column({ space: 2 }) {
            Text(overviewStrings(this.lang).resolvedTitle)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink);
            Text(fmtOverviewCount(overviewStrings(this.lang).resolvedSubtitle, totalCount))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          ForEach(
            groups,
            (group: OverviewDoneDayGroup<OverviewResolvedEntry>) => {
              Column({ space: 8 }) {
                Text(fmtOverviewDayHeading(group.kind, group.dayStartMs, this.lang))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 2 });

                Column({ space: 0 }) {
                  ForEach(
                    group.items,
                    (entry: OverviewResolvedEntry, idx: number) => {
                      Column() {
                        if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 50 });
                        if (entry.teamRow !== undefined) {
                          TeamHandledLine({
                            row: entry.teamRow,
                            clock: formatResolvedClock(entry.at),
                            palette: this.palette,
                            textSizeIndex: this.textSizeIndex,
                            onOpen: (): void => this.onOpenTeam(entry.teamRow?.teamId ?? ''),
                          });
                        } else {
                          this.ResolvedRow(entry);
                        }
                      }
                      .width('100%');
                    },
                    (entry: OverviewResolvedEntry): string => `${entry.key}:${entry.at}`,
                  );
                }
                .width('100%')
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({ width: 0.75, color: this.palette.lineSubtle })
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            },
            (group: OverviewDoneDayGroup<OverviewResolvedEntry>): string => `${group.key}:${group.items.length}`,
          );
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWide ? 820 : 9999 })
        .padding({ left: 16, right: 16, top: 12, bottom: this.bottomPadding })
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
    }
    .align(Alignment.Top)
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private ResolvedRow(entry: OverviewResolvedEntry) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        if (this.botFor(entry) !== undefined) {
          BotAvatarView({
            avatar: this.botFor(entry)!.avatar,
            customImageUrl: this.store.botAvatarUrl(this.botFor(entry)!.hostId, this.botFor(entry)!.id),
            avatarSize: 30,
            status: 'idle',
            fallbackName: this.botFor(entry)!.name,
            ground: this.palette.card,
            botHostId: this.botFor(entry)!.hostId,
            botId: this.botFor(entry)!.id,
            botUpdatedAt: this.botFor(entry)!.updatedAt,
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
        } else if (entry.agentId.length > 0) {
          AgentBubble({
            agentId: entry.agentId,
            agentName: entry.agentName,
            isDark: this.isDark,
            bubbleColor: this.palette.subtle,
            ink: this.palette.ink,
            bubbleSize: 30,
          });
        } else {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'layers', iconSize: 15, tint: this.palette.ink3 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle);
        }

        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(entry.title)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            Text(formatResolvedClock(entry.at))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.faint);
          }
          .width('100%');

          Row({ space: 5 }) {
            Text(entry.outcomeLabel)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(entry.declined ? this.palette.danger : this.palette.ok);

            if (entry.projectName.length > 0) {
              Text(`· ${entry.projectName}`)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (entry.note.length > 0) {
            Text(`${overviewStrings(this.lang).resolvedNotePrefix}${entry.note}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .padding({ top: 2 });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      // Action row: Reopen + Open session
      Row({ space: 8 }) {
        Blank();
        if (entry.kind === 'message') {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'undo', iconSize: 12, tint: this.palette.ink2 });
            Text(overviewStrings(this.lang).detailReopen)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .opacity(this.reopeningKey === entry.key ? 0.5 : 1)
          .onClick((): void => { void this.reopenEntry(entry); });
        }

        if ((entry.sessionId !== undefined && entry.sessionId.length > 0) ||
          (entry.taskId !== undefined && entry.taskId.length > 0)) {
          Text(overviewStrings(this.lang).resolvedViewSession)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .borderRadius(999)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => this.openEntryTarget(entry));
        }
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 });
  }
}
