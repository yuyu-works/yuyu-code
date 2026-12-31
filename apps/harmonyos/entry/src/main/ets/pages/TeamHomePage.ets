// The home while a team is open: whether something waits for the user, the projects, and the way to the team's other
// pages. All of it is what this phone keeps, so it is there without the server as well.

import { showAppAlert } from '../state/AppAlert';
import { teamJoinCard, TeamJoinCard } from '../yuyu/YuyuTeamJoin';
import { TeamStepButton } from '../yuyu/YuyuTeamFlow';
import { YuyuButton } from '../components/YuyuControls';
import { common } from '@kit.AbilityKit';
import {
  AccountViewState, initialAccountState, OpenTeam, openTeamOf, TeamDeskState, TeamPause, TeamSnapshot,
} from '@yuyu/kit';
import { CompanyServerHome } from '../components/CompanyServerHome';
import {
  TeamFullNote, TeamGroupTitle, TeamNote, TeamRow, TeamSideNote, TeamSkeletonRow, TeamUpdateNote,
} from '../components/TeamParts';
import { copyTeamPause, TeamPauseNote } from '../components/TeamPauseNote';
import { ACCOUNT_STATE_KEY, accountMessage, accountSession, signInAccount } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { backToMyComputers, TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import { teamLeaveAction, teamLeavePending } from '../yuyu/YuyuTeamLeave';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatInstanceTemplate, YuyuInstanceCopy, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import {
  isTeamStopped, TeamCard, teamCards, teamCount, TeamLine, teamLines, teamNamesLater, TeamProjectRow, teamProjectRows,
  teamResourcesText, teamSentence, TeamServerLook, teamServerLook, teamTitle, TeamWaitingRow, teamWaitingRows,
  YuyuTeamCopy, yuyuTeamCopy,
} from '../yuyu/YuyuTeamViewText';
import type { TeamPageKind } from '../yuyu/YuyuTeamPageText';
import { homeGreeting } from './HomeSessionsTab';

type TeamFace = 'none' | 'removed' | 'suspended' | 'revoked' | 'stopped' | 'home';

const SEEN_STOP_KEY: string = 'yuyu_team_seen_stop';
const SLOW_AFTER_MS: number = 10 * 1000;
const TICK_MS: number = 30 * 1000;
const ROWS_AT_ONCE: number = 60;
const SKELETONS: number[] = [0, 1, 2, 3, 4, 5];

@Component
export struct TeamHomePage {
  private closed: boolean = false;
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  /** The stop that the user has gone past, to what is saved. */
  @StorageLink(SEEN_STOP_KEY) seenStop: string = '';
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop topSpace: number = 0;
  @Prop bottomSpace: number = 0;
  /** With the project or resource it is about, or ''. */
  onOpenPage: (page: TeamPageKind, id: string) => void = () => {};
  onJoinAction: (teamId: string, act: string) => void = () => {};
  onOpenWaiting: (teamId: string, requestId: string) => void = () => {};
  onOpenVerifyCert: (origin: string) => void = () => {};
  onOpenUpdates: () => void = () => {};
  onScrollStateChange: (scrolled: boolean) => void = () => {};
  @State private now: number = Date.now();
  @State private isSlow: boolean = false;
  @State private refreshing: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private shownProjects: number = ROWS_AT_ONCE;
  private isScrolled: boolean = false;
  private scroller: ListScroller = new ListScroller();
  private clock: number = -1;
  private patience: number = -1;

  aboutToAppear(): void {
    this.clock = setInterval((): void => {
      this.now = Date.now();
    }, TICK_MS);
    this.patience = setTimeout((): void => {
      this.isSlow = true;
    }, SLOW_AFTER_MS);
  }

  aboutToDisappear(): void {
    this.closed = true;
    clearInterval(this.clock);
    clearTimeout(this.patience);
  }

  private lang(): string {
    return this.strings.language;
  }

  private words(): YuyuTeamCopy {
    return yuyuTeamCopy(this.lang(), this.server().isHosted);
  }

  private serverWords(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.lang());
  }

  private current(): OpenTeam | null {
    return openTeamOf(this.teamState);
  }

  private team(): TeamSnapshot | null {
    return this.current()?.team ?? null;
  }

  private me(): string {
    return this.current()?.server.accountId ?? '';
  }

  private server(): TeamServerLook {
    const current = this.current();
    if (current === null) {
      const nowhere: TeamServerLook = { name: '', inText: '', isInUse: true, isHosted: false };
      return nowhere;
    }
    return teamServerLook(current.server, this.instanceState.instances, this.lang());
  }

  /** `text` about the open team by its name. */
  private aboutTeam(text: string): string {
    const team = this.team();
    return team === null ? '' : formatInstanceTemplate(text, 'team', teamTitle(team, this.lang()));
  }

  private stopOf(team: TeamSnapshot): string {
    const pause: TeamPause | undefined = team.pauses.get('');
    return `${team.teamId} ${pause?.at ?? 0}`;
  }

  private face(): TeamFace {
    const team = this.team();
    if (team === null) {
      return 'none';
    }
    if (team.farewell !== null) {
      return team.farewell.reason;
    }
    return isTeamStopped(team) && this.seenStop !== this.stopOf(team) ? 'stopped' : 'home';
  }

  private isApproved(): boolean {
    return this.team()?.approval === 'approved';
  }

  private isUnreadable(): boolean {
    return this.team()?.approval === 'unknown';
  }

  private hasContent(): boolean {
    const team = this.team();
    return team !== null && team.content !== null;
  }

  /** Whether nothing is here yet, and what there is may come any moment. */
  private isLoading(): boolean {
    const team = this.team();
    return team !== null && !team.updateRequired && team.content === null && team.approval !== 'unknown' && !team.pauses.has('') &&
      (team.connection === 'waiting' || team.connection === 'online');
  }

  private greeting(): string {
    return homeGreeting(this.account.reading?.account.name ?? '', this.strings);
  }

  private sentence(): string {
    const team = this.team();
    return team === null || team.updateRequired ? '' : teamSentence(team, this.server(), this.now, this.lang());
  }

  private cards(): TeamCard[] {
    const team = this.team();
    return team === null ? [] : teamCards(team, this.lang(), this.server().isHosted).filter((card: TeamCard): boolean => card.kind !== 'approve');
  }

  private joinCards(): TeamJoinCard[] {
    const team = this.team();
    if (team === null || team.updateRequired) return [];
    const card = teamJoinCard(team, this.me(), this.server(),
      team.isRestoring || team.pauses.has(''), this.now, this.lang());
    return card === null ? [] : [card];
  }

  private waiting(): TeamWaitingRow[] {
    const team = this.team();
    return team === null ? [] : teamWaitingRows(team, this.me(), this.now, this.lang());
  }

  private projects(): TeamProjectRow[] {
    const team = this.team();
    return team === null ? [] : teamProjectRows(team, this.me(), this.lang(), this.server().isHosted);
  }

  private lines(): TeamLine[] {
    const team = this.team();
    return team === null ? [] : teamLines(team, this.me(), this.now, this.lang());
  }

  private projectCount(): number {
    return this.team()?.content?.projects.length ?? 0;
  }

  private namesLater(): string {
    const team = this.team();
    return team === null ? '' : teamNamesLater(team, this.lang());
  }

  private skeletons(): number[] {
    return this.isLoading() ? SKELETONS.slice(0, 3) :
      this.isApproved() ? [] : SKELETONS.slice(0, this.projectCount());
  }

  private peopleText(): string {
    return teamCount(this.team()?.content?.people.length ?? 0, 'people', this.lang());
  }

  private resourcesText(): string {
    const team = this.team();
    return team === null ? '' : teamResourcesText(team, this.lang());
  }

  private stillConnecting(): string {
    return this.isSlow && this.isLoading() && this.team()?.connection === 'waiting' ?
      formatInstanceTemplate(this.words().stillConnecting, 'server', this.server().inText) : '';
  }

  private isZh(): boolean {
    return this.lang() === 'zh-CN';
  }

  /** Whether the official service has to be signed in to again. A company server has a card of its own. */
  private asksToSignIn(): boolean {
    return this.server().isHosted && this.team()?.connection === 'signed-out';
  }

  private isSigningIn(): boolean {
    return this.account.status === 'signingIn';
  }

  private signIn(): void {
    if (this.isSigningIn()) {
      accountSession.cancel();
      return;
    }
    const context = this.getUIContext().getHostContext() as common.Context | undefined;
    void signInAccount(context, this.isZh() ? 'zh-CN' : 'en', this.store.chosenDeviceName);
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

  private viewSaved(): void {
    const team = this.team();
    if (team !== null) {
      this.seenStop = this.stopOf(team);
    }
  }

  private copyStop(): void {
    const team = this.team();
    if (team !== null) {
      copyTeamPause(team, '', this.lang());
    }
  }

  private removeFromList(): void {
    void teamDesk()?.remove(this.team()?.teamId ?? '');
  }

  /** For a team that its server does not have. The keys here may be the last ones, so the user is asked about them. */
  private askToRemove(): void {
    if (!this.isApproved()) {
      this.removeFromList();
      return;
    }
    const teamId = this.team()?.teamId ?? '';
    try {
      showAppAlert(this.getUIContext(), {
        title: this.aboutTeam(this.words().removeMissingTitle),
        message: this.words().removeMissingBody,
        autoCancel: true,
        primaryButton: {
          value: this.serverWords().serverCancel,
          action: (): void => {},
        },
        secondaryButton: {
          value: this.serverWords().serverRemoveConfirm,
          fontColor: this.palette.danger,
          action: (): void => this.onJoinAction(teamId, 'remove'),
        },
      }, (): boolean => !this.closed && this.team()?.teamId === teamId && this.isGoneFromServer() && this.isApproved(),
        (): void => this.askToRemove());
    } catch {
      // Nobody was asked, so nothing goes.
    }
  }

  /** What is kept free at the bottom, where the bar with what the computers ask for lies. */
  private footSpace(): number {
    return this.bottomSpace + this.store.requestBarHeight;
  }

  /** Whether the server has no such team, and is not being restored, which may bring it back. */
  private isGoneFromServer(): boolean {
    const team = this.team();
    return team !== null && !team.updateRequired && !team.isRestoring && team.pauses.get('')?.reason === 'team_missing';
  }

  private cardIcon(card: TeamCard): string {
    return card.kind === 'approve' ? 'phone' : card.kind === 'restoring' ? 'server' : 'shield';
  }

  private dismiss(card: TeamCard): void {
    void teamDesk()?.dismiss(this.team()?.teamId ?? '', card.noticeId);
  }

  @Builder
  private Notes() {
    if (this.instanceState.policy.isPrivateInstance) {
      ListItem() {
        CompanyServerHome({
          store: this.store,
          palette: this.palette,
          strings: this.strings,
          asCard: true,
          onOpenVerifyCert: (origin: string): void => this.onOpenVerifyCert(origin),
          onOpenUpdates: (): void => this.onOpenUpdates(),
        });
      }
      .padding({ left: 16, right: 16, top: 6 });
    }
    if (this.team()?.updateRequired) {
      ListItem() {
        TeamUpdateNote({
          language: this.lang(), palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onOpenUpdates: (): void => this.onOpenUpdates(),
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    } else if (this.team()?.departure?.projectId) {
      ListItem() {
        TeamNote({
          tone: 'warning',
          icon: 'lock',
          title: teamLeaveAction(true, this.lang()),
          message: teamLeavePending(this.team()?.departure?.confirmed === true, this.lang()),
          action: this.serverWords().actionTryAgain,
          isBusy: this.isRefreshing,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { void this.refresh(); },
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    }
    if (!this.team()?.updateRequired && this.asksToSignIn()) {
      ListItem() {
        TeamNote({
          tone: 'warning',
          icon: 'user',
          title: this.serverWords().serverStatusSignInExpired,
          message: accountMessage(this.account, this.isZh()),
          action: this.isSigningIn() ? this.serverWords().serverCancel : this.serverWords().accountCompanySignInButton,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => this.signIn(),
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    }
    if (!this.team()?.updateRequired && this.isUnreadable()) {
      ListItem() {
        TeamNote({
          tone: 'warning',
          icon: 'key',
          title: this.words().noKeyStoreTitle,
          message: this.words().noKeyStoreBody,
          action: this.serverWords().actionTryAgain,
          isBusy: this.isRefreshing,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { void this.refresh(); },
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    }
    if (this.team()?.pauses.has('') === true) {
      ListItem() {
        TeamPauseNote({
          hosted: this.server().isHosted,
          teamId: this.team()?.teamId ?? '',
          scope: '',
          palette: this.palette,
          language: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    }
    ForEach(this.joinCards(), (card: TeamJoinCard) => {
      ListItem() {
        this.JoinNote(card);
      }
      .padding({ left: 16, right: 16, top: 12 });
    }, (card: TeamJoinCard): string => JSON.stringify(card));
    ForEach(this.cards(), (card: TeamCard) => {
      ListItem() {
        TeamNote({
          icon: this.cardIcon(card),
          title: card.title,
          message: card.body,
          action: card.kind === 'notice' ? this.words().gotIt : '',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => this.dismiss(card),
        });
      }
      .padding({ left: 16, right: 16, top: 12 });
    }, (card: TeamCard): string => JSON.stringify(card));
  }

  @Builder
  private JoinNote(card: TeamJoinCard) {
    Column({ space: 8 }) {
      TeamNote({
        icon: 'phone', title: card.title, message: card.body, palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
      ForEach(card.buttons, (button: TeamStepButton) => {
        YuyuButton({
          text: button.label, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          buttonStyle: button.look === 'primary' ? 'primary' : 'subtle', enabledState: !button.isOff,
          onTap: (): void => this.onJoinAction(this.team()?.teamId ?? '', button.act),
        });
      }, (button: TeamStepButton): string => button.act);
    }
    .width('100%');
  }

  @Builder
  private Waiting() {
    if (this.waiting().length > 0) {
      ListItem() {
        TeamGroupTitle({
          title: this.words().waitingGroup,
          count: this.waiting().length,
          hasDot: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16 });
      ForEach(this.waiting(), (row: TeamWaitingRow) => {
        ListItem() {
          TeamRow({
            icon: row.kind,
            personId: row.isMine ? '' : row.requestId,
            person: row.person,
            title: row.title,
            detail: row.detail,
            opens: true,
            onOpen: (): void => this.onOpenWaiting(this.team()?.teamId ?? '', row.requestId),
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .padding({ left: 16, right: 16 });
      }, (row: TeamWaitingRow): string => JSON.stringify(row));
    }
  }

  @Builder
  private Projects() {
    ListItem() {
      TeamGroupTitle({
        title: this.words().projectsGroup,
        count: this.isApproved() ? this.projectCount() : 0,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .padding({ left: 16, right: 16 });
    if (this.hasContent() && this.projectCount() === 0) {
      ListItem() {
        TeamSideNote({
          title: this.words().noProjectsTitle,
          message: this.words().noProjectsBody,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16 });
    }
    if (this.namesLater().length > 0) {
      ListItem() {
        TeamSideNote({
          title: this.namesLater(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16 });
    }
    ForEach(this.projects().slice(0, this.shownProjects), (row: TeamProjectRow) => {
      ListItem() {
        if (row.isLoading) {
          TeamSkeletonRow({ icon: 'folder', palette: this.palette });
        } else {
          TeamRow({
            icon: row.isLocked ? 'key' : 'folder',
            tint: row.isLocked ? '' : this.palette.projectIconBlue,
            title: row.title,
            detail: row.detail,
            opens: true,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onOpen: (): void => this.onOpenPage('project', row.id),
          });
        }
      }
      .padding({ left: 16, right: 16 });
    }, (row: TeamProjectRow): string => JSON.stringify(row));
    ForEach(this.skeletons(), (index: number) => {
      ListItem() {
        TeamSkeletonRow({ icon: 'folder', index, palette: this.palette });
      }
      .padding({ left: 16, right: 16 });
    }, (index: number): string => String(index));
    if (this.stillConnecting().length > 0) {
      ListItem() {
        TeamSideNote({
          title: this.stillConnecting(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16 });
    }
    ForEach(this.lines(), (line: TeamLine) => {
      ListItem() {
        TeamSideNote({
          icon: line.icon,
          title: line.title,
          message: line.body,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 16, right: 16 });
    }, (line: TeamLine): string => JSON.stringify(line));
  }

  @Builder
  private Pages() {
    ListItem() {
      Column() {
        TeamGroupTitle({
          title: this.words().teamGroup,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
        TeamRow({
          icon: 'users',
          title: this.words().membersRow,
          detail: this.peopleText(),
          opens: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onOpen: (): void => this.onOpenPage('members', ''),
        });
        TeamRow({
          icon: 'book',
          title: this.words().resourcesRow,
          detail: this.resourcesText(),
          opens: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onOpen: (): void => this.onOpenPage('resources', ''),
        });
        TeamRow({
          icon: 'shield-check',
          title: this.words().devicesRow,
          detail: this.words().approved,
          opens: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onOpen: (): void => this.onOpenPage('devices', ''),
        });
      }
      .width('100%');
    }
    .padding({ left: 16, right: 16 });
  }

  @Builder
  private Home() {
    Refresh({ refreshing: $$this.refreshing }) {
      List({ scroller: this.scroller }) {
        ListItem() {
          Column({ space: 5 }) {
            Text(this.greeting())
              .fontSize(scaledFont(26, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.sentence().length > 0) {
              Text(this.sentence())
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(19, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 18, right: 18, top: this.topSpace + 8, bottom: this.sentence().length > 0 ? 4 : 12 });
        }
        this.Notes();
        this.Waiting();
        if (this.hasContent() || this.isLoading()) {
          this.Projects();
        }
        if (this.isApproved() && this.hasContent()) {
          this.Pages();
        }
        ListItem() {
          Column().width('100%').height(this.footSpace() + 16);
        }
      }
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
      .onReachEnd((): void => {
        this.shownProjects = Math.min(this.shownProjects, this.projects().length) + ROWS_AT_ONCE;
      })
      .onDidScroll((): void => {
        const isScrolled = this.scroller.currentOffset().yOffset > 6;
        if (isScrolled !== this.isScrolled) {
          this.isScrolled = isScrolled;
          this.onScrollStateChange(isScrolled);
        }
      });
    }
    .width('100%')
    .height('100%')
    .constraintSize({ maxWidth: 640 })
    .onRefreshing((): void => { void this.refresh(); });
  }

  build() {
    Column() {
      if (this.team()?.departure?.projectId === null && !this.team()?.updateRequired) {
        TeamFullNote({
          icon: 'lock',
          title: teamLeaveAction(false, this.lang()),
          message: teamLeavePending(this.team()?.departure?.confirmed === true, this.lang()),
          action: this.serverWords().actionTryAgain,
          topSpace: this.topSpace,
          bottomInset: this.footSpace(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { void this.refresh(); },
        });
      } else if (this.face() === 'home') {
        this.Home();
      } else if (this.face() === 'removed') {
        TeamFullNote({
          icon: 'lock',
          title: this.aboutTeam(this.words().removedTitle),
          message: this.words().removedBody,
          action: this.instanceState.personalAllowed ? this.serverWords().actionBackToMyComputer : '',
          second: this.words().removeFromList,
          topSpace: this.topSpace,
          bottomInset: this.footSpace(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { backToMyComputers(); },
          onSecond: (): void => this.removeFromList(),
        });
      } else if (this.face() === 'suspended') {
        TeamFullNote({
          icon: 'lock',
          title: this.aboutTeam(this.words().suspendedTitle),
          message: this.words().suspendedBody,
          action: this.instanceState.personalAllowed ? this.serverWords().actionBackToMyComputer : '',
          topSpace: this.topSpace,
          bottomInset: this.footSpace(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => { backToMyComputers(); },
        });
      } else if (this.face() === 'revoked') {
        TeamFullNote({
          icon: 'lock',
          title: this.words().revokedTitle,
          message: this.words().revokedBody,
          action: this.words().approvePhoneAgain,
          second: this.instanceState.personalAllowed ? this.serverWords().actionBackToMyComputer : '',
          topSpace: this.topSpace,
          bottomInset: this.footSpace(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => this.onJoinAction(this.team()?.teamId ?? '', 'again'),
          onSecond: (): void => { backToMyComputers(); },
        });
      } else if (this.face() === 'stopped') {
        TeamFullNote({
          icon: 'alert',
          title: this.words().stoppedTitle,
          message: this.words().stoppedBody,
          action: this.serverWords().actionCopyDetails,
          second: this.words().viewSaved,
          third: this.isGoneFromServer() ? this.words().removeFromList : '',
          isThirdOff: this.team()?.isChecking === true,
          topSpace: this.topSpace,
          bottomInset: this.footSpace(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onAction: (): void => this.copyStop(),
          onSecond: (): void => this.viewSaved(),
          onThird: (): void => this.askToRemove(),
        });
      }
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center);
  }
}
