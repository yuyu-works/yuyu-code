// A page about the open team, beside its home: a project, the people, what was published, or the user's own devices.

import type { TeamDeviceEntry, TeamLeaveObserver } from '@yuyu/kit';
import { teamStepText } from '../yuyu/YuyuTeamStepText';
import { common } from '@kit.AbilityKit';
import { AccountViewState, initialAccountState, OpenTeam, TEAM_INSTANCES, TeamDeskState, TeamObstacle } from '@yuyu/kit';
import {
  teamLeaveAction, teamLeavePending, teamLeaveScope, TeamLeaveStep, TeamLeaveText, teamLeaveText, teamLeaveUnconfirmed,
} from '../yuyu/YuyuTeamLeave';
import { copyPlainText } from '../components/BotV2Parts';
import { PageTitleBar } from '../components/PageTitleBar';
import {
  TeamFullNote, TeamGroupTitle, TeamNote, TeamRow, TeamSideNote, TeamSkeletonRow, TeamUpdateNote,
} from '../components/TeamParts';
import { TeamPauseNote } from '../components/TeamPauseNote';
import { YuyuButton } from '../components/YuyuControls';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { ACCOUNT_STATE_KEY, openAccountTeams } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import { botStrings } from '../theme/BotStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import {
  TeamKeyNote, teamForPage, TeamPageGroup, TeamPageKind, TeamPagePlace, TeamPageRow, teamPageSize, TeamPageView,
  teamCopyBody, teamPageView, TeamResourceView, teamResourceView, teamTextParts,
} from '../yuyu/YuyuTeamPageText';
import { TeamLine, teamServerLook, teamSpokenDigits, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';

const TICK_MS: number = 30 * 1000;
// Like the other team steps, never count the second tap of a double tap as confirmation.
const SETTLING_MS: number = 500;
const ROWS_AT_ONCE: number = 60;
const PARTS_AT_ONCE: number = 6;

@Component
export struct TeamPage {
  @StorageLink(TEAM_STATE_KEY) @Watch('leaveWhatIsGone') teamState: TeamDeskState | null = null;
  @StorageLink(INSTANCE_STATE_KEY) @Watch('checkLeaveScope') instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) @Watch('checkLeaveScope') account: AccountViewState = initialAccountState();
  @StorageLink(SECURITY_LOCK_STATE_KEY) @Watch('checkLeaveScope') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('resetLeave') kind: TeamPageKind = 'members';
  /** The team that it was opened for. */
  @Prop @Watch('resetLeave') teamId: string = '';
  /** The project, or the skill or prompt, or ''. */
  @Prop @Watch('resetLeave') itemId: string = '';
  @Prop sourceProject: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenWaiting: (id: string) => void = () => {};
  onRevoke: (id: string) => void = () => {};
  onOpenHome: () => void = () => {};
  onOpenUpdates: () => void = () => {};
  onOpenPage: (page: TeamPageKind, id: string) => void = () => {};
  @State private now: number = Date.now();
  @State private refreshing: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private shownRows: number = ROWS_AT_ONCE;
  @State private shownParts: number = PARTS_AT_ONCE;
  /** The row with its digits below it. */
  @State private openRow: string = '';
  private clock: number = -1;
  @State private copied: boolean = false;
  private copyTimer: number = -1;
  private copyAttempt: number = 0;
  @State private leaving: TeamLeaveStep | null = null;
  private cancelWait: (() => void) | null = null;
  private attempt: number = 0;
  private confirmAfter: number = 0;

  aboutToAppear(): void {
    this.clock = setInterval((): void => {
      this.now = Date.now();
    }, TICK_MS);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
    this.resetLeave();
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

  private hosted(): boolean {
    return this.instanceState.activeInstance.mode === 'hosted';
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
    this.checkLeaveScope();
    if (this.kind === 'resource' && this.open() !== null && this.text() === null) {
      this.onBack();
    }
  }

  checkLeaveScope(): void {
    if (this.leaving !== null && this.leaving.scope !== this.leaveScope()) {
      this.resetLeave();
    }
  }

  resetLeave(): void {
    this.copyAttempt++;
    clearTimeout(this.copyTimer);
    this.copied = false;
    this.attempt++;
    this.leaving?.preview?.cancel();
    this.cancelWait?.();
    this.cancelWait = null;
    this.leaving = null;
  }

  private leaveObserver(attempt: number, scope: string, stage: 'checking' | 'sending'): TeamLeaveObserver {
    const current = (): boolean => attempt === this.attempt && scope === this.leaveScope();
    return {
      current,
      invalidated: (): void => {
        if (current() && this.leaving?.stage === 'confirm') {
          this.leaving = { stage: 'blocked', scope, preview: null, problem: new TeamObstacle('changed') };
        }
      },
      waiting: (cancel: (() => void) | null): void => {
        if (!current()) {
          cancel?.();
          return;
        }
        this.cancelWait = cancel;
        this.leaving = { stage: cancel ? 'waiting' : stage, scope, preview: null, problem: null };
      },
    };
  }

  private leaveScope(): string {
    const open = this.open();
    if ((!TEAM_INSTANCES && !this.teamState?.hosted) || open === null || open.team.updateRequired || this.security.locked || this.instanceState.certAlert !== null ||
      this.instanceState.activeId !== open.server.serverId || this.account.status !== 'signedIn' ||
      this.account.reading?.account.id !== open.server.accountId || (this.kind !== 'members' && this.kind !== 'project') ||
      (this.kind === 'project' && !this.itemId)) {
      return '';
    }
    return teamLeaveScope(open, this.kind === 'project' ? this.itemId : null);
  }

  private openTeamsPage(): void {
    if (!this.question().dissolve) return;
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    const zh = this.lang().toLowerCase().startsWith('zh');
    void openAccountTeams(ctx, zh).catch((): void => {
      try {
        this.getUIContext().getPromptAction().showToast({
          message: zh ? '无法打开账号网页' : 'Could not open the account page',
        });
      } catch {
        // Ignore toast errors.
      }
    });
  }

  private question(): TeamLeaveText {
    const open = this.open();
    if (!open || this.leaving === null || this.leaving.scope !== this.leaveScope()) {
      return { title: '', message: '', action: '', cancel: '' };
    }
    return teamLeaveText(open, this.kind === 'project' ? this.itemId : null, this.leaving, this.lang(), this.hosted());
  }

  private async askToLeave(): Promise<void> {
    const open = this.open();
    const desk = teamDesk();
    const scope = this.leaveScope();
    if (!scope || !open || !desk || this.leaving !== null || open.team.departure !== undefined) {
      return;
    }
    const attempt = ++this.attempt;
    this.leaving = { stage: 'checking', scope, preview: null, problem: null };
    const result = await desk.prepareLeave(open, this.kind === 'project' ? this.itemId : null,
      this.leaveObserver(attempt, scope, 'checking'));
    if (attempt === this.attempt && scope === this.leaveScope()) {
      this.confirmAfter = Date.now() + SETTLING_MS;
      this.leaving = result instanceof TeamObstacle
        ? { stage: 'blocked', scope, preview: null, problem: result }
        : { stage: 'confirm', scope, preview: result, problem: null };
    } else if (!(result instanceof TeamObstacle)) {
      result.cancel();
    }
  }

  private async confirmLeave(): Promise<void> {
    const step = this.leaving;
    if (step === null || step.stage !== 'confirm' || step.preview === null ||
      Date.now() < this.confirmAfter || step.scope !== this.leaveScope()) {
      return;
    }
    const attempt = ++this.attempt;
    this.leaving = { stage: 'sending', scope: step.scope, preview: step.preview, problem: null };
    const problem = await step.preview.confirm(this.leaveObserver(attempt, step.scope, 'sending'));
    if (attempt !== this.attempt || step.scope !== this.leaveScope()) {
      return;
    }
    if (problem !== null) {
      this.leaving = { stage: 'blocked', scope: step.scope, preview: null, problem };
    } else if (this.kind === 'project') {
      this.onOpenHome();
    }
    // Leaving the team removes its routes when the desk publishes the change.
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
    return !this.open()?.team.updateRequired && this.open()?.team.content?.devices.some((device: TeamDeviceEntry): boolean =>
      device.id === id && device.standing === 'active') === true;
  }

  private copyBody(): string {
    const open = this.open();
    if (this.kind !== 'resource' || open === null || this.security.locked ||
      this.instanceState.activeId !== open.server.serverId || this.account.status !== 'signedIn' ||
      this.account.reading?.account.id !== open.server.accountId) return '';
    return teamCopyBody(open.team, this.itemId, this.sourceProject);
  }

  private copyText(): void {
    const body = this.copyBody();
    if (body.length === 0) return;
    const attempt = ++this.copyAttempt;
    copyPlainText(body, '', (): void => {
      if (attempt !== this.copyAttempt || body !== this.copyBody()) return;
      clearTimeout(this.copyTimer);
      this.copied = true;
      this.copyTimer = setTimeout((): void => { this.copied = false; }, 2000);
    });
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
        hosted: this.hosted(),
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
        action: note.canTryAgain && !this.open()?.team.updateRequired ? yuyuInstanceCopy(this.lang()).actionTryAgain : '',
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
  private LeaveQuestion() {
    Scroll() {
      Column({ space: 12 }) {
        TeamSideNote({
          title: this.question().title,
          message: this.question().message,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
        if (this.question().cancel.length > 0) {
          YuyuButton({
            text: this.question().cancel,
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.resetLeave(),
          });
        }
        if (this.question().dissolve) {
          YuyuButton({
            text: this.question().dissolve ?? '',
            buttonStyle: 'primary',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.openTeamsPage(),
          });
        }
        if (this.question().action.length > 0) {
          YuyuButton({
            text: this.question().action,
            buttonStyle: 'danger',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => { void this.confirmLeave(); },
          });
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 640 })
      .padding({ left: 16, right: 16, top: 6, bottom: this.bottomInset + 24 });
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.Top);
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
      Row() {
        PageTitleBar({
          title: this.title(),
          subtitle: this.subtitle(),
          backLabel: this.strings.back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.store.textSizeIndex,
          ground: this.palette.desk,
          onBack: (): void => this.onBack(),
        })
          .layoutWeight(1);
        if (this.copyBody().length > 0) {
          YuyuButton({
            text: this.copied ? yuyuInstanceCopy(this.lang()).actionCopied : botStrings(this.strings.language).copy,
            buttonStyle: 'ghost',
            compact: true,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.copyText(),
          })
            .width(28 + scaledFont(4 * 14, this.store.textSizeIndex))
            .margin({ right: 12 });
        }
      }
      .width('100%');
      if (this.open()?.team.updateRequired) {
        TeamUpdateNote({
          language: this.lang(), palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onOpenUpdates: (): void => this.onOpenUpdates(),
        }).margin({ left: 16, right: 16, bottom: 6 });
      }
      if (this.kind === 'project' && this.open()?.team.departure?.projectId === this.itemId) {
        TeamFullNote({
          icon: 'lock',
          title: teamLeaveAction(true, this.lang()),
          message: teamLeavePending(this.open()?.team.departure?.confirmed === true, this.lang()),
          action: yuyuInstanceCopy(this.lang()).actionTryAgain,
          bottomInset: this.bottomInset,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { void this.refresh(); },
        })
          .layoutWeight(1);
      } else if (this.leaving !== null && this.leaving.scope === this.leaveScope() && !this.view()?.isGone) {
        this.LeaveQuestion();
      } else if (this.view()?.isGone === true) {
        TeamFullNote({
          icon: 'folder',
          title: this.open()?.team.heldProjects?.includes(this.itemId) === true ?
            teamLeaveAction(true, this.lang()) : yuyuTeamCopy(this.lang()).outTitle,
          message: this.open()?.team.heldProjects?.includes(this.itemId) === true ?
            teamLeaveUnconfirmed(this.lang()) : yuyuTeamCopy(this.lang()).outBody,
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
                if (this.leaveScope().length > 0 && this.open()?.team.departure === undefined) {
                  YuyuButton({
                    text: teamLeaveAction(this.kind === 'project', this.lang()),
                    buttonStyle: 'danger',
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                    onTap: (): void => { void this.askToLeave(); },
                  });
                }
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
