// A page about the open team, beside its home: a project, the people, what was published, or the user's own devices.

import type { TeamDeviceEntry } from '@yuyu/kit';
import { teamStepText } from '../yuyu/YuyuTeamStepText';
import { OpenTeam, TeamDeskState } from '@yuyu/kit';
import { copyPlainText } from '../components/BotV2Parts';
import { PageTitleBar } from '../components/PageTitleBar';
import {
  TeamFullNote, TeamGroupTitle, TeamNote, TeamRow, TeamSideNote, TeamSkeletonRow,
} from '../components/TeamParts';
import { TeamPauseNote } from '../components/TeamPauseNote';
import { YuyuButton } from '../components/YuyuControls';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import { botStrings } from '../theme/BotStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import {
  TeamKeyNote, teamForPage, TeamPageGroup, TeamPageKind, TeamPagePlace, TeamPageRow, teamPageSize, TeamPageView,
  teamPageView, TeamResourceView, teamResourceView, teamTextParts,
} from '../yuyu/YuyuTeamPageText';
import { TeamLine, teamServerLook, teamSpokenDigits, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';

const TICK_MS: number = 30 * 1000;
const ROWS_AT_ONCE: number = 60;
const PARTS_AT_ONCE: number = 6;

@Component
export struct TeamPage {
  @StorageLink(TEAM_STATE_KEY) @Watch('leaveWhatIsGone') teamState: TeamDeskState | null = null;
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop kind: TeamPageKind = 'members';
  /** The team that it was opened for. */
  @Prop teamId: string = '';
  /** The project, or the skill or prompt, or ''. */
  @Prop itemId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenWaiting: (id: string) => void = () => {};
  onRevoke: (id: string) => void = () => {};
  onOpenHome: () => void = () => {};
  onOpenPage: (page: TeamPageKind, id: string) => void = () => {};
  @State private now: number = Date.now();
  @State private refreshing: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private shownRows: number = ROWS_AT_ONCE;
  @State private shownParts: number = PARTS_AT_ONCE;
  /** The row with its digits below it. */
  @State private openRow: string = '';
  private clock: number = -1;

  aboutToAppear(): void {
    this.clock = setInterval((): void => {
      this.now = Date.now();
    }, TICK_MS);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
  }

  private lang(): string {
    return this.strings.language;
  }

  private open(): OpenTeam | null {
    return teamForPage(this.teamState, this.teamId);
  }

  private place(): TeamPagePlace {
    const place: TeamPagePlace = { kind: this.kind, id: this.itemId };
    return place;
  }

  private view(): TeamPageView | null {
    const open = this.open();
    if (open === null || this.kind === 'resource') {
      return null;
    }
    const server = teamServerLook(open.server, this.instanceState.instances, this.lang());
    return teamPageView(this.place(), open, server, this.now, this.lang(), this.shownRows);
  }

  private text(): TeamResourceView | null {
    const content = this.open()?.team.content ?? null;
    return content === null || this.kind !== 'resource' ? null : teamResourceView(content, this.itemId, this.lang());
  }

  /** A text that was taken away leaves nothing to say here. */
  leaveWhatIsGone(): void {
    if (this.kind === 'resource' && this.open() !== null && this.text() === null) {
      this.onBack();
    }
  }

  private title(): string {
    return this.view()?.title ?? this.text()?.title ?? '';
  }

  private subtitle(): string {
    return this.view()?.subtitle ?? this.text()?.subtitle ?? '';
  }

  private keyNotes(): TeamKeyNote[] {
    const note = this.view()?.keyNote ?? null;
    return note === null ? [] : [note];
  }

  private lines(): TeamLine[] {
    return this.view()?.lines ?? [];
  }

  private groups(): TeamPageGroup[] {
    return this.view()?.groups ?? [];
  }

  private history(): TeamLine[] {
    return this.view()?.history ?? [];
  }

  private historyTitle(): string {
    return this.view()?.historyTitle ?? '';
  }

  private foot(): string {
    return this.view()?.foot ?? '';
  }

  private pausedScope(): string | null {
    return this.view()?.pausedScope ?? null;
  }

  private summary(): string {
    return this.text()?.summary ?? '';
  }

  private parts(): string[] {
    return teamTextParts(this.text()?.body ?? '');
  }

  private async refresh(): Promise<void> {
    if (this.isRefreshing) {
      return;
    }
    this.isRefreshing = true;
    try {
      await teamDesk()?.refresh();
    } finally {
      this.isRefreshing = false;
      this.refreshing = false;
    }
  }

  /** Shows more once the last row or line is on screen. */
  private grow(): void {
    const open = this.open();
    if (open === null) {
      return;
    }
    if (this.kind === 'resource') {
      this.shownParts = Math.min(this.shownParts, this.parts().length) + PARTS_AT_ONCE;
    } else {
      this.shownRows = Math.min(this.shownRows, teamPageSize(this.place(), open, this.now, this.lang())) + ROWS_AT_ONCE;
    }
  }

  private tap(row: TeamPageRow): void {
    if (row.tap === 'resource') {
      this.onOpenPage('resource', row.id);
    } else if (row.tap === 'waiting') {
      this.onOpenWaiting(row.id);
    } else {
      this.openRow = this.openRow === row.id ? '' : row.id;
    }
  }

  private canRevoke(id: string): boolean {
    return this.open()?.team.content?.devices.some((device: TeamDeviceEntry): boolean =>
      device.id === id && device.standing === 'active') === true;
  }

  private copyText(): void {
    copyPlainText(this.text()?.body ?? '', yuyuInstanceCopy(this.lang()).actionCopied);
  }

  private hasNothing(group: TeamPageGroup): boolean {
    return group.rows.length === 0 && !group.isLoading && group.note.length === 0;
  }

  @Builder
  private Rows(group: TeamPageGroup) {
    Column() {
      if (this.hasNothing(group)) {
        TeamSideNote({
          title: group.emptyTitle,
          message: group.emptyBody,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      ForEach(group.rows, (row: TeamPageRow, index: number) => {
        TeamRow({
          icon: row.icon,
          personId: row.personId,
          person: row.person,
          title: row.title,
          detail: row.detail,
          digits: row.digits,
          badge: row.badge,
          isGoodBadge: row.isGoodBadge,
          opens: row.tap.length > 0,
          code: this.openRow === row.id ? row.code : '',
          codeSpoken: teamSpokenDigits(row.code, this.lang()),
          codeNote: row.note,
          hasLine: index < group.rows.length - 1 || group.isLoading || group.note.length > 0,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onOpen: (): void => this.tap(row),
        });
        if (this.kind === 'devices' && this.openRow === row.id && this.canRevoke(row.id)) {
          YuyuButton({
            text: teamStepText('revoke', this.lang()), buttonStyle: 'danger',
            palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.onRevoke(row.id),
          });
        }
      }, (row: TeamPageRow): string => JSON.stringify(row));
      if (group.isLoading) {
        TeamSkeletonRow({ palette: this.palette });
      }
      if (group.note.length > 0) {
        TeamSideNote({ title: group.note, palette: this.palette, textSizeIndex: this.store.textSizeIndex });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: this.hasNothing(group) ? 6 : 0, bottom: this.hasNothing(group) ? 6 : 0 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private Groups() {
    if (this.pausedScope() !== null) {
      TeamPauseNote({
        teamId: this.teamId,
        scope: this.pausedScope() ?? '',
        palette: this.palette,
        language: this.lang(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    ForEach(this.keyNotes(), (note: TeamKeyNote) => {
      TeamNote({
        tone: 'warning',
        icon: 'key',
        title: note.title,
        message: note.body,
        action: note.canTryAgain ? yuyuInstanceCopy(this.lang()).actionTryAgain : '',
        isBusy: this.isRefreshing,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onAction: (): void => { void this.refresh(); },
      });
    }, (note: TeamKeyNote): string => JSON.stringify(note));
    ForEach(this.lines(), (line: TeamLine) => {
      TeamSideNote({
        icon: line.icon,
        title: line.title,
        message: line.body,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
    }, (line: TeamLine): string => JSON.stringify(line));
    ForEach(this.groups(), (group: TeamPageGroup) => {
      Column() {
        if (group.title.length > 0) {
          TeamGroupTitle({
            title: group.title,
            count: group.count,
            hasDot: group.isWaiting,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        this.Rows(group);
      }
      .width('100%');
    }, (group: TeamPageGroup): string => JSON.stringify(group));
    if (this.historyTitle().length > 0) {
      TeamGroupTitle({
        title: this.historyTitle(),
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    ForEach(this.history(), (line: TeamLine) => {
      TeamSideNote({
        icon: line.icon,
        title: line.title,
        message: line.body,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
    }, (line: TeamLine): string => JSON.stringify(line));
    if (this.foot().length > 0) {
      TeamSideNote({ title: this.foot(), palette: this.palette, textSizeIndex: this.store.textSizeIndex });
    }
  }

  @Builder
  private Reading() {
    if (this.summary().length > 0) {
      TeamGroupTitle({
        title: yuyuTeamCopy(this.lang()).summary,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
      Text(this.summary())
        .width('100%')
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .lineHeight(scaledFont(20, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .copyOption(CopyOptions.LocalDevice)
        .padding({ left: 2, right: 2 });
      TeamGroupTitle({
        title: yuyuTeamCopy(this.lang()).text,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    if ((this.text()?.body ?? '').length > 0) {
      YuyuButton({
        text: botStrings(this.strings.language).copy,
        icon: 'copy',
        buttonStyle: 'subtle',
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.copyText(),
      });
    }
    Column() {
      ForEach(this.parts().slice(0, this.shownParts), (part: string) => {
        Text(part)
          .width('100%')
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(22, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .copyOption(CopyOptions.LocalDevice);
      }, (_: string, index: number): string => `${this.title()} ${this.subtitle()} ${index}`);
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.title(),
        subtitle: this.subtitle(),
        backLabel: this.strings.back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        ground: this.palette.desk,
        onBack: (): void => this.onBack(),
      });
      if (this.view()?.isGone === true) {
        TeamFullNote({
          icon: 'folder',
          title: yuyuTeamCopy(this.lang()).outTitle,
          message: yuyuTeamCopy(this.lang()).outBody,
          action: formatInstanceTemplate(yuyuTeamCopy(this.lang()).backToTeam, 'team', this.subtitle()),
          bottomInset: this.bottomInset,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => this.onOpenHome(),
        })
          .layoutWeight(1);
      } else {
        Refresh({ refreshing: $$this.refreshing }) {
          Scroll() {
            Column({ space: this.kind === 'resource' ? 8 : 0 }) {
              if (this.kind === 'resource') {
                this.Reading();
              } else {
                this.Groups();
              }
            }
            .width('100%')
            .constraintSize({ maxWidth: 640 })
            .padding({ left: 16, right: 16, top: 6, bottom: this.bottomInset + 24 });
          }
          .width('100%')
          .height('100%')
          .align(Alignment.Top)
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
          .onScrollEdge((side: Edge): void => {
            if (side === Edge.Bottom) {
              this.grow();
            }
          });
        }
        .layoutWeight(1)
        .width('100%')
        .onRefreshing((): void => { void this.refresh(); });
      }
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center)
    .backgroundColor(this.palette.desk);
  }
}
