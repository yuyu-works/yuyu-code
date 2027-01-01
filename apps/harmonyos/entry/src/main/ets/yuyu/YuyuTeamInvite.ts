import type { SavedInstanceRecord, TeamDesk, TeamInvitation, TeamPreview } from '../../../../../yuyu_kit/src/main/ets/index';
import { isPartOfTeamLink, readTeamInvitation, TeamObstacle } from '../../../../../yuyu_kit/src/main/ets/index';
import type { TeamStage, TeamStepFact, TeamStepView } from './YuyuTeamFlow';
import { TeamFlow, teamStep, teamStepButton, teamStepFact } from './YuyuTeamFlow';

export interface TeamInviteNavigation {
  hostedOnly?: boolean;
  prepare?: () => Promise<void>;
  servers(): SavedInstanceRecord[];
  activeId(): string;
  accountId(): string;
  switchTo(id: string): boolean;
  checkServer(origin: string): void;
  joined(teamId: string): void;
}

export class TeamInviteFlow extends TeamFlow {
  private invite: TeamInvitation | null;
  private preview: TeamPreview | null = null;
  private previewServer = '';
  private previewAccount = '';
  private chosenId = '';
  private invalid: '' | 'incomplete' | 'other' = '';
  private otherServer = false;
  /** The team that this phone has just asked to join. It opens once the pages may show. */
  private joinedId = '';
  private readonly navigation: TeamInviteNavigation;

  constructor(stage: TeamStage, navigation: TeamInviteNavigation, invite: TeamInvitation | null) {
    super(stage);
    this.navigation = navigation;
    this.invite = invite;
  }

  private wordsFor(zh: string, en: string): string {
    return this.host.language().startsWith('zh') ? zh : en;
  }

  private target(): SavedInstanceRecord | undefined {
    const invite = this.invite;
    if (invite === null) return undefined;
    return this.navigation.servers().find((server: SavedInstanceRecord): boolean =>
      this.chosenId.length > 0 ? this.chosenId === server.id :
        (invite.origin.length > 0 && invite.origin === server.origin) ||
        (invite.instanceId.length > 0 && invite.instanceId === server.instanceId));
  }

  protected step(): TeamStepView {
    const invite = this.invite;
    const target = this.target();
    const close = this.notNow();
    if (invite === null) {
      return teamStep({
        id: 'invite-entry', title: this.wordsFor('粘贴团队邀请', 'Paste a team invite'),
        text: this.invalid === 'incomplete' ? this.say('incompleteLink') :
          this.invalid === 'other' ? this.wordsFor('请粘贴完整的邀请链接或邀请码。', 'Paste the full invite link or code.') : '',
        buttons: [teamStepButton('preview-input', this.wordsFor('查看邀请', 'View invite'), 'primary'), close],
      });
    }
    if (invite.origin.length === 0 && invite.instanceId.length === 0 && target === undefined) {
      return teamStep({
        id: 'invite-server-choice', title: this.wordsFor('这条邀请来自哪台服务器？', 'Which server sent this invite?'),
        buttons: this.navigation.servers().map((record: SavedInstanceRecord) => {
          const button = teamStepButton('select-invite-server', record.name);
          button.id = record.id;
          return button;
        }).concat([close]),
      });
    }
    const active = this.navigation.activeId();
    if (target !== undefined && target.id !== active) {
      const activeRecord = this.navigation.servers().find((server: SavedInstanceRecord): boolean => server.id === active);
      return teamStep({
        id: 'invite-switch', title: target.name,
        text: activeRecord?.mode === 'self-hosted' ?
          this.wordsFor(`切换后会退出 ${activeRecord.name} 的登录。`, `Switching signs you out of ${activeRecord.name}.`) : '',
        buttons: [teamStepButton('switch-invite-server', this.wordsFor('切换服务器', 'Switch server'), 'primary'), close],
      });
    }
    if ((target === undefined && (invite.origin.length > 0 || !this.host.server().isHosted)) ||
      this.otherServer) {
      if (this.navigation.hostedOnly) {
        return teamStep({
          id: 'invite-unknown-server',
          title: this.wordsFor('此版本只支持来自鱼鱼 Code 官方服务的邀请。', 'This version only supports invites from Yuyu Code.'),
          buttons: [close],
        });
      }
      const official = this.navigation.servers().find((record: SavedInstanceRecord): boolean =>
        record.mode === 'hosted');
      const buttons = [teamStepButton('check-invite-server', this.wordsFor('验证服务器', 'Check server'), 'primary')];
      if (invite.origin.length === 0 && official !== undefined && official.id !== active) {
        buttons.push(teamStepButton('select-invite-server', official.name, 'subtle', false, official.id));
      }
      buttons.push(close);
      return teamStep({
        id: 'invite-unknown-server', title: this.wordsFor('先验证邀请所属的服务器', 'Check the invite’s server first'),
        text: invite.origin.length > 0 ? invite.origin :
          this.wordsFor('请向邀请人索取服务器地址。', 'Ask the person who invited you for the server address.'),
        buttons,
      });
    }
    if (this.navigation.accountId().length === 0 || this.obstacle?.reason === 'sign-in') {
      if (this.navigation.hostedOnly) {
        return teamStep({
          id: 'sign-in', title: this.wordsFor('先登录鱼鱼 Code 账号', 'Sign in to Yuyu Code first'),
          text: this.wordsFor('登录后就能查看邀请。', 'Then you’ll see the invite.'),
          buttons: [teamStepButton('sign-in', this.wordsFor('登录', 'Sign in'), 'primary', this.isBusy), close],
        });
      }
      return teamStep({
        id: 'sign-in', title: this.wordsFor('登录后查看邀请', 'Sign in to view the invite'),
        buttons: [this.signInButton(), close],
      });
    }
    const preview = this.previewServer === active && this.previewAccount === this.navigation.accountId() ?
      this.preview : null;
    if (preview === null) {
      // Keep the same step: TeamFlow clears the previous step's obstacle on a transition.
      if (this.obstacle?.reason === 'gone') {
        const code = invite.origin.length === 0 && invite.instanceId.length === 0;
        return teamStep({
          id: 'invite-loading', mark: 'cut', peer: 'users',
          title: code ? this.wordsFor('找不到这条邀请', 'Can’t find this invite') :
            this.wordsFor('这条邀请用不了了', 'This invite doesn’t work anymore'),
          text: code ? this.wordsFor('看看服务器选对没有。选对了，就请邀请你的人再发一条。',
            'Check that you chose the right server. If you did, ask whoever invited you for a new one.') :
            this.wordsFor('可能过期、被撤回或者用过了，也可能是发给别的账号的。请邀请你的人再发一条。',
              'It may have expired, been withdrawn or used, or be for another account. ' +
              'Ask whoever invited you for a new one.'),
          buttons: code ? [teamStepButton('paste-again', this.wordsFor('重新粘贴', 'Paste again'), 'primary'), close] : [close],
        });
      }
      return teamStep({
        id: 'invite-loading', title: this.wordsFor('查看团队邀请', 'View team invite'),
        wait: this.isBusy ? this.wordsFor('正在读取邀请…', 'Reading the invite…') : '',
        text: this.obstacle === null ? '' : this.trouble(this.obstacle, '')[1],
        buttons: [teamStepButton('retry-invite', this.wordsFor('重试', 'Try again'), 'primary', this.isBusy), close],
      });
    }
    const facts: TeamStepFact[] = [
      teamStepFact(this.wordsFor('服务器', 'Server'), this.host.server().name),
      teamStepFact(this.wordsFor('邀请人', 'Invited by'), preview.inviterName),
    ];
    if (preview.projectCode.length > 0) {
      facts.push(teamStepFact(this.wordsFor('项目代码', 'Project code'), preview.projectCode));
    }
    if (!this.host.server().isHosted) {
      facts.push(teamStepFact(this.wordsFor('团队恢复', 'Team recovery'), preview.recovery.isByCompany ?
        this.wordsFor('公司可恢复，需要两人同意。', 'Your company can recover it with two approvals.') :
        this.wordsFor('使用团队恢复码恢复。', 'Recovery uses the team recovery code.')));
      if (preview.recovery.fingerprint.length > 0) {
        facts.push(teamStepFact(this.wordsFor('恢复密钥指纹', 'Recovery key fingerprint'), preview.recovery.fingerprint));
      }
    }
    const expired = this.host.now() >= preview.expiresAt;
    return teamStep({
      id: 'invite-preview', title: preview.name || this.words.unnamedTeam, facts,
      text: preview.isChecked ? '' : this.wordsFor(
        '核准后请再次确认团队信息。', 'Review the team details again after approval.'),
      notes: expired ? [this.say('inviteGone')] :
        this.obstacle === null ? [] : [this.trouble(this.obstacle, preview.name)[1]],
      buttons: [teamStepButton('join-invite', this.wordsFor('加入团队', 'Join team'), 'primary',
        this.isBusy || expired), close],
    });
  }

  begin(): void {
    void this.read();
  }

  async look(): Promise<number> {
    if (this.previewServer !== this.navigation.activeId() || this.previewAccount !== this.navigation.accountId()) {
      this.preview = null;
      this.teamId = '';
    }
    if (this.preview === null && this.obstacle === null) await this.read();
    return 1000;
  }

  settle(): void {
    const teamId = this.joinedId;
    this.joinedId = '';
    if (teamId.length > 0 && this.previewServer === this.navigation.activeId() &&
      this.previewAccount === this.navigation.accountId()) {
      this.navigation.joined(teamId);
    }
  }

  protected goOn(): void {
    void this.read();
  }

  protected act(act: string, id: string): void {
    if (this.isBusy) return;
    switch (act) {
      case 'preview-input':
        this.invite = readTeamInvitation(id);
        this.invalid = this.invite !== null ? '' : isPartOfTeamLink(id) ? 'incomplete' : 'other';
        void this.read();
        break;
      case 'select-invite-server':
        this.chosenId = id;
        this.otherServer = false;
        this.obstacle = null;
        void this.read();
        break;
      case 'switch-invite-server': {
        const target = this.target();
        if (target !== undefined && this.navigation.switchTo(target.id)) {
          this.obstacle = null;
          this.preview = null;
          void this.read();
        }
        break;
      }
      case 'check-invite-server':
        this.otherServer = false;
        this.obstacle = null;
        this.navigation.checkServer(this.invite?.origin ?? '');
        break;
      case 'paste-again':
        this.invite = null;
        this.chosenId = '';
        this.obstacle = null;
        break;
      case 'retry-invite':
        void this.read();
        break;
      case 'join-invite':
        void this.join();
        break;
    }
  }

  private async read(): Promise<void> {
    const invite = this.invite;
    const active = this.navigation.activeId();
    const target = this.target();
    const accountId = this.navigation.accountId();
    if (invite === null || this.isClosed || this.isBusy || this.host.isBlocked() ||
      accountId.length === 0 || this.otherServer ||
      (target !== undefined ? target.id !== active : invite.instanceId.length === 0 ||
        !this.host.server().isHosted)) return;
    this.isBusy = true;
    if (this.navigation.hostedOnly) await this.navigation.prepare?.();
    const desk = this.host.desk();
    if (desk === null || this.isClosed || this.navigation.accountId() !== accountId) {
      this.isBusy = false;
      return;
    }
    this.obstacle = null;
    this.stage.update();
    const result = await desk.preview(invite);
    this.isBusy = false;
    if (this.isClosed || this.navigation.activeId() !== active || this.navigation.accountId() !== accountId) return;
    if (result instanceof TeamObstacle) {
      this.otherServer = result.reason === 'refused' &&
        (target === undefined || (invite.instanceId.length > 0 && invite.instanceId !== target.instanceId));
      if (this.otherServer) this.chosenId = '';
      this.obstacle = result;
    } else {
      this.preview = result;
      this.teamId = result.teamId;
      this.previewServer = active;
      this.previewAccount = accountId;
    }
    this.stage.update();
  }

  private async join(): Promise<void> {
    const invite = this.invite;
    const preview = this.preview;
    const active = this.navigation.activeId();
    const accountId = this.navigation.accountId();
    if (invite === null || preview === null || this.previewServer !== active || this.previewAccount !== accountId ||
      this.host.now() >= preview.expiresAt || this.host.isBlocked()) return;
    if (await this.run((desk: TeamDesk): Promise<TeamObstacle | null> =>
      this.navigation.activeId() === active && this.navigation.accountId() === accountId && !this.host.isBlocked() ?
        desk.join(invite, preview, this.host.model()) : Promise.resolve(new TeamObstacle('refused')))) {
      this.joinedId = preview.teamId;
      this.stage.update();
    }
  }
}
