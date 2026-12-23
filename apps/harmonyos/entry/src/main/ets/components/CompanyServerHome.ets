// The most important thing about the company server in use, with the one way on from it. It is all of the home while no
// team is open there, and a card on the page of a team while something is in the way.

import { common } from '@kit.AbilityKit';
import { AccountViewState, initialAccountState, TeamDeskState, TeamListAnswer } from '@yuyu/kit';
import { HOST_NETWORK_KEY } from '../entryability/EntryAbility';
import { companyAccountView, companySignInAgainProblem } from '../pages/AccountPage';
import { ACCOUNT_STATE_KEY, accountSession, refreshAccount, signInAccount } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import {
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  instanceStore,
  InstanceViewSnapshot,
} from '../state/InstanceStore';
import { backToMyComputers, TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatInstanceTemplate, formatOfflineServerBody, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { SignInEndsSoonLine } from './AccountParts';
import { TeamNote } from './TeamParts';
import type { TeamTone } from './TeamParts';
import { TurnDots } from './TurnDots';
import { YuyuButton } from './YuyuControls';
import { YuyuIcon } from './YuyuIcon';

type CompanyHomeAction = 'none' | 'verifyCert' | 'checkUpdates' | 'recheck' | 'signIn' | 'cancelSignIn' | 'leave';

export interface CompanyHomeState {
  /** Whether the server can be used, cannot be reached, or something has to be done first. */
  standing: 'usable' | 'unreachable' | 'blocked';
  tone: TeamTone | 'progress';
  title: string;
  body: string;
  note: string;
  /** What came of signing in again, when the sign-in before still stands. */
  problem: string;
  action: CompanyHomeAction;
  actionLabel: string;
  signInAgainLabel: string;
  endsSoonText: string;
}

export interface CompanyHomeInput {
  instance: InstanceViewSnapshot;
  account: AccountViewState;
  /** The network the device is on, or '' for none. */
  network: string;
  /** Whether the server has said which teams there are. */
  teams: TeamListAnswer;
  language: AppLanguage;
}

export function companyHomeState(input: CompanyHomeInput): CompanyHomeState {
  const instance = input.instance;
  const language = input.language;
  const c = yuyuInstanceCopy(language);
  const active = instance.activeInstance;
  const policy = instance.policy;
  const account = companyAccountView(instance, input.account, language);
  const state: CompanyHomeState = {
    standing: 'blocked',
    tone: account.tone,
    title: account.title,
    body: account.body,
    note: '',
    problem: '',
    action: account.primaryActionKind === 'retry' ? 'recheck' : account.primaryActionKind,
    actionLabel: account.primaryActionLabel,
    signInAgainLabel: account.signInAgainLabel ?? '',
    endsSoonText: '',
  };
  if (instance.certAlert !== null) {
    return state;
  }
  // Why the sign-in gives no access is newer than what the last request of a page met.
  const trouble = input.account.status === 'signedIn' ? input.account.accessTrouble ?? '' : '';
  const isTooOld = policy.clientUpgradeRequired || input.account.error === 'client_upgrade_required' ||
    trouble === 'client_upgrade_required';
  if (isTooOld || policy.policyBlockReasons.includes('policy_unsupported_capability')) {
    if (!isTooOld) {
      state.title = c.problemMissingFeatureTitle;
      state.body = c.problemMissingFeatureBody;
    }
    const updates = instance.updatesAllowed;
    state.note = updates ? '' : c.problemUpgradeCompanyManaged;
    state.action = updates ? 'checkUpdates' : 'recheck';
    state.actionLabel = updates ? c.actionCheckUpdates : c.actionCheckAgain;
    return state;
  }
  if (policy.policyBlocked || trouble === 'policy_blocked') {
    state.action = 'recheck';
    state.actionLabel = c.actionCheckAgain;
    return state;
  }
  // Teams are all there is to ask for there, so without an answer about them the server counts as out of reach.
  const isUnanswered = account.isSignedIn && input.teams === 'failed';
  const reachability = trouble.length > 0
    ? (trouble === 'network' ? 'offline' : trouble === 'service' ? 'server_error' : 'reachable')
    : (isUnanswered && instance.serverReachability !== 'server_error' ? 'offline' : instance.serverReachability);
  const zh = language === 'zh-CN';
  if (input.network.length === 0 || reachability === 'offline' || reachability === 'server_error') {
    state.standing = 'unreachable';
    state.tone = 'danger';
    state.action = 'recheck';
    state.actionLabel = c.actionTryAgain;
    state.signInAgainLabel = '';
    if (input.network.length === 0) {
      state.title = c.problemDeviceOfflineTitle;
      state.body = formatInstanceTemplate(c.problemDeviceOfflineBody, 'server', active.name);
    } else if (reachability === 'offline') {
      state.title = formatInstanceTemplate(c.problemOfflineServerTitle, 'server', active.name);
      state.body = formatOfflineServerBody(active.lastCheckedAtMs, Date.now(), language);
      state.note = c.problemOfflineKeepsTrying;
    } else {
      state.title = formatInstanceTemplate(c.problemServerErrorTitle, 'server', active.name);
      state.body = c.problemServerErrorBody;
      if (trouble.length > 0) {
        state.signInAgainLabel = account.signInAgainLabel ?? '';
        state.problem = companySignInAgainProblem(input.account, zh);
      }
    }
    return state;
  }
  if (input.account.status === 'loading' || (account.isSignedIn && input.teams === 'waiting')) {
    state.standing = 'usable';
    state.tone = 'progress';
    state.title = c.serverStatusConnecting;
    state.body = '';
    state.action = 'none';
    state.signInAgainLabel = '';
    return state;
  }
  state.problem = companySignInAgainProblem(input.account, zh);
  if (account.isSignedIn) {
    state.standing = 'usable';
    state.title = c.companyHomeEmptyTitle;
    state.body = c.companyHomeEmptyBody;
    state.note = instance.personalAllowed ? c.companyHomeEmptyNote : '';
    state.endsSoonText = account.endsSoonText ?? '';
  }
  return state;
}

@Component
export struct CompanyServerHome {
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @StorageProp(HOST_NETWORK_KEY) hostNetwork: string = '';
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  /** Only says what is in the way of the team that is open, as a card. */
  @Prop asCard: boolean = false;
  /** With a card, whether there is something saved to read while the server is out of reach. */
  @Prop hasSaved: boolean = false;
  /** Whether the server did not answer about the team that is open. */
  @Prop isUnanswered: boolean = false;
  onOpenVerifyCert: (origin: string) => void = () => {};
  onOpenUpdates: () => void = () => {};
  @State private isRechecking: boolean = false;

  private copy(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.strings.language);
  }

  private home(): CompanyHomeState {
    return companyHomeState({
      instance: this.instanceState, account: this.account, network: this.hostNetwork,
      teams: this.isUnanswered ? 'failed' : this.teamState?.answer ?? 'told', language: this.strings.language,
    });
  }

  private hasCard(): boolean {
    const standing = this.home().standing;
    return standing === 'blocked' || (standing === 'unreachable' && !this.hasSaved);
  }

  private async recheck(): Promise<void> {
    if (this.isRechecking) {
      return;
    }
    this.isRechecking = true;
    try {
      await instanceStore.recheckActiveCompanyServer();
      await refreshAccount(this.strings.language === 'zh-CN' ? 'zh-CN' : 'en');
      await teamDesk()?.refresh();
    } finally {
      this.isRechecking = false;
    }
  }

  private signIn(): void {
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    void signInAccount(ctx, this.strings.language === 'zh-CN' ? 'zh-CN' : 'en', this.store.chosenDeviceName);
  }

  private run(action: CompanyHomeAction): void {
    switch (action) {
      case 'verifyCert':
        this.onOpenVerifyCert(this.instanceState.activeInstance.origin);
        break;
      case 'checkUpdates':
        this.onOpenUpdates();
        break;
      case 'recheck':
        void this.recheck();
        break;
      case 'cancelSignIn':
        accountSession.cancel();
        break;
      case 'signIn':
        this.signIn();
        break;
      case 'leave':
        backToMyComputers();
        break;
      default:
        break;
    }
  }

  private actionText(): string {
    return this.isRechecking && this.home().action === 'recheck' ? this.copy().actionConnecting : this.home().actionLabel;
  }

  private cardTone(): TeamTone {
    const tone = this.home().tone;
    return tone === 'progress' ? 'normal' : tone;
  }

  private tint(): string {
    switch (this.home().tone) {
      case 'danger':
        return this.palette.danger;
      case 'warning':
        return this.palette.warning;
      default:
        return this.palette.control;
    }
  }

  private ground(): string {
    switch (this.home().tone) {
      case 'danger':
        return this.palette.dangerTint;
      case 'warning':
        return this.palette.warningTint;
      default:
        return this.palette.controlTint;
    }
  }

  @Builder
  private EndsSoon() {
    if (this.home().endsSoonText.length > 0) {
      SignInEndsSoonLine({
        text: this.home().endsSoonText,
        action: this.copy().actionSignInNow,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onSignIn: (): void => this.signIn(),
      });
    }
  }

  @Builder
  private Card() {
    if (this.hasCard()) {
      TeamNote({
        tone: this.cardTone(),
        icon: this.cardTone() === 'normal' ? 'shield-check' : 'alert',
        title: this.home().title,
        message: [this.home().body, this.home().note].filter((line: string): boolean => line.length > 0).join('\n'),
        problem: this.home().problem,
        action: this.home().action === 'none' ? '' : this.actionText(),
        second: this.home().signInAgainLabel,
        isBusy: this.isRechecking,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onAction: (): void => this.run(this.home().action),
        onSecond: (): void => this.signIn(),
      });
    } else {
      this.EndsSoon();
    }
  }

  @Builder
  private Whole() {
    Column({ space: 14 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.home().tone === 'progress') {
          TurnDots({
            phase: 'fetch',
            color: this.palette.control,
            dotGridSize: 22,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({
            icon: this.home().tone === 'normal' ? 'shield-check' : 'alert',
            iconSize: 24,
            tint: this.tint(),
          });
        }
      }
      .width(48)
      .height(48)
      .borderRadius(14)
      .backgroundColor(this.ground());

      Text(this.home().title)
        .fontSize(scaledFont(18, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .textAlign(TextAlign.Center);

      if (this.home().body.length > 0) {
        Text(this.home().body)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
      }

      if (this.home().note.length > 0) {
        Text(this.home().note)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(18, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
      }

      if (this.home().problem.length > 0) {
        Text(this.home().problem)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .textAlign(TextAlign.Center);
      }

      this.EndsSoon();

      if (this.home().action !== 'none') {
        YuyuButton({
          text: this.actionText(),
          buttonStyle: this.home().action === 'cancelSignIn' ? 'subtle' : 'primary',
          enabledState: !this.isRechecking,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.run(this.home().action),
        });
      }

      if (this.home().signInAgainLabel.length > 0) {
        YuyuButton({
          text: this.home().signInAgainLabel,
          buttonStyle: 'subtle',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.signIn(),
        });
      }

      if (this.instanceState.personalAllowed && this.home().action !== 'leave') {
        YuyuButton({
          text: this.copy().actionBackToMyComputer,
          buttonStyle: this.home().action === 'none' ? 'primary' : 'subtle',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => backToMyComputers(),
        });
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: 460 })
    .padding({ left: 24, right: 24, top: 36, bottom: 44 })
    .alignItems(HorizontalAlign.Center);
  }

  build() {
    if (this.asCard) {
      this.Card();
    } else {
      this.Whole();
    }
  }
}
