// What takes the user through something about a team, one step at a time. A flow says what a step shows and what comes
// of a tap. One page draws the steps of all of them.

import type {
  OpenTeam, TeamDesk, TeamObstacle, TeamObstacleReason, TeamSnapshot,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { teamInUse } from '../../../../../yuyu_kit/src/main/ets/index';
import { formatInstanceTemplate, formatRelativeConnectedAgo, yuyuInstanceCopy } from './YuyuInstanceText';
import type { TeamDigitEntry, TeamGroupResult } from './YuyuTeamDigits';
import { teamStepText, teamTimeLeft } from './YuyuTeamStepText';
import type { TeamStepWord } from './YuyuTeamStepText';
import { yuyuTeamCopy } from './YuyuTeamViewText';
import type { YuyuTeamCopy } from './YuyuTeamViewText';

/**
 * How this phone and what is on the other end stand to each other: dots between them that move or do not, a line that
 * closes, a cross or a clock. `none` has no picture at all.
 */
export type TeamStepMark = 'none' | 'linking' | 'still' | 'done' | 'cut' | 'late';

export interface TeamStepFact {
  name: string;
  value: string;
  /** Six groups of digits in place of the value, or ''. */
  fingerprint: string;
  icon: '' | 'phone' | 'computer';
  /** A small line below it. */
  note: string;
}

/** Somebody or something to pick, or to do one thing with. */
export interface TeamStepRow {
  act: string;
  id: string;
  icon: 'phone' | 'computer';
  /** Whose photo shows, or '' for the icon alone. */
  personId: string;
  person: string;
  title: string;
  detail: string;
  /** The button at its end. A row without one is tapped as a whole. */
  button: string;
}

export interface TeamStepButton {
  act: string;
  /** What it is about, where there is more than one. */
  id: string;
  label: string;
  look: 'primary' | 'subtle' | 'danger' | 'text';
  icon: '' | 'external' | 'refresh';
  isOff: boolean;
}

/** Digits to type. */
export interface TeamStepEntry {
  /** As far as they are typed. */
  groups: string[];
  /** Which group takes what is typed. */
  active: number;
  /** What the full ones turned out to be, and '' for the others. */
  results: TeamGroupResult[];
  /** A line about that below them. */
  hint: string;
  isHintWrong: boolean;
  /** That there is little time left, or ''. */
  timeLeft: string;
  /** Nothing can be typed for now. */
  isOff: boolean;
}

/** Asked over the page before something is gone. */
export interface TeamStepQuestion {
  title: string;
  text: string;
  yes: string;
  no: string;
}

export interface TeamStepView {
  /** The same for as long as it is the same step. */
  id: string;
  mark: TeamStepMark;
  /** What is on the other end. */
  peer: 'phone' | 'computer' | 'users' | 'server';
  title: string;
  text: string;
  /** Whether the code of this phone shows. It is asked for apart from this, so that it is kept nowhere. */
  hasCode: boolean;
  /** Three groups to read out. */
  digits: string[];
  entry: TeamStepEntry | null;
  facts: TeamStepFact[];
  rows: TeamStepRow[];
  /** Goes on elsewhere, which the user waits for. */
  wait: string;
  /** Something else to know, in small letters below everything. */
  remark: string;
  /** What keeps it from going on, or how long there is, on top of the buttons. */
  notes: string[];
  /** For a screen reader to say as soon as it is there. Nothing shows of it. */
  call: string;
  buttons: TeamStepButton[];
  /** A small line below the first button. */
  below: string;
  hasBack: boolean;
  /** Shows as a card over the page that it was opened on, with the buttons side by side. */
  isCard: boolean;
  question: TeamStepQuestion | null;
}

interface TeamStepOptions {
  id: string;
  title: string;
  mark?: TeamStepMark;
  peer?: TeamStepView['peer'];
  text?: string;
  hasCode?: boolean;
  digits?: string[];
  entry?: TeamStepEntry | null;
  facts?: TeamStepFact[];
  rows?: TeamStepRow[];
  wait?: string;
  remark?: string;
  notes?: string[];
  call?: string;
  buttons?: TeamStepButton[];
  below?: string;
  hasBack?: boolean;
  isCard?: boolean;
  question?: TeamStepQuestion | null;
}

export function teamStep(view: TeamStepOptions): TeamStepView {
  return {
    id: view.id, title: view.title, mark: view.mark ?? 'none', peer: view.peer ?? 'phone',
    text: view.text ?? '', hasCode: view.hasCode ?? false, digits: view.digits ?? [], entry: view.entry ?? null,
    facts: view.facts ?? [], rows: view.rows ?? [], wait: view.wait ?? '', remark: view.remark ?? '',
    notes: view.notes ?? [], call: view.call ?? '', buttons: view.buttons ?? [], below: view.below ?? '',
    hasBack: view.hasBack ?? false, isCard: view.isCard ?? false, question: view.question ?? null,
  };
}

export function teamStepButton(
  act: string, label: string, look: TeamStepButton['look'] = 'subtle', isOff: boolean = false,
  id: string = '', icon: TeamStepButton['icon'] = '',
): TeamStepButton {
  return { act, id, label, look, icon, isOff };
}

interface TeamStepFactOptions {
  fingerprint?: string;
  icon?: TeamStepFact['icon'];
  note?: string;
}

export function teamStepFact(
  name: string, value: string, more: TeamStepFactOptions = {},
): TeamStepFact {
  return { name, value, fingerprint: more.fingerprint ?? '', icon: more.icon ?? '', note: more.note ?? '' };
}

/** The server in use. */
export interface TeamFlowServer {
  name: string;
  /** What it is called within a sentence. */
  inText: string;
  isHosted: boolean;
}

/** What came of reading a code: its text, or that the user left, or why nothing can be read. */
export interface TeamFlowReading {
  result: 'read' | 'left' | 'not-allowed' | 'not-possible';
  text: string;
}

/** What a flow asks the rest of the app for. */
export interface TeamFlowHost {
  /** Of the app, such as `zh-CN`. */
  language(): string;
  /** In milliseconds. */
  now(): number;
  /** Runs something later. */
  after(delayMs: number, run: () => void): void;
  desk(): TeamDesk | null;
  server(): TeamFlowServer;
  /**
   * Whether something has to be settled with the server first that the home tells of, such as a new certificate. No
   * pages show until then.
   */
  isBlocked(): boolean;
  /** What kind of phone this is. */
  model(): string;
  /** Has the system make sure that it is the user. `no-lock` when the phone has nothing to check that by. */
  confirm(what: string): Promise<'yes' | 'no' | 'no-lock'>;
  /** Whether the user is signed in after that. */
  signIn(): Promise<boolean>;
  /** Hands a text to another app, and says whether it went out. */
  share(text: string): Promise<boolean>;
  copy(text: string): void;
  /** Whether this phone can read codes with its camera. */
  canScan(): boolean;
  /** Has the user point the camera at a code. */
  scan(): Promise<TeamFlowReading>;
  /** Opens the pages of a team on the server in use, at its home or where its devices are. */
  openTeam(teamId: string, page: '' | 'devices'): void;
  openUpdates(): void;
  /** The first hosted list can require an update even before a desk exists. */
  listNeedsUpdate?(): boolean;
  /** Whether the user has computers here to go back to from the teams. */
  hasComputers(): boolean;
  showComputers(): void;
}

/** Where a flow is shown. */
export interface TeamStage {
  readonly host: TeamFlowHost;
  /** When somebody was reminded of a request last, by its ID. */
  readonly reminders: Map<string, number>;
  /** What was typed for a request, by its ID. It is there again when its pages are opened once more. */
  readonly entries: Map<string, TeamDigitEntry>;
  /** Something is different now. */
  update(): void;
  close(): void;
}

const SOON_MS = 4 * 1000;
const MINUTE = 60 * 1000;
/** The step that has the user sign in. */
const SIGN_IN = 'sign-in';

/** What goes on by itself once the server can be reached, or has its new keys. */
const PASSING: TeamObstacleReason[] = ['unreached', 'updating'];

export abstract class TeamFlow {
  protected readonly stage: TeamStage;
  protected readonly host: TeamFlowHost;
  /** Empty until an invite or a scanned code identifies the team. */
  protected teamId = '';
  /** Whether something that the user asked for is under way. */
  protected isBusy = false;
  /** What stands in the way of it, or stood in the way last. It is told on the same step only. */
  protected obstacle: TeamObstacle | null = null;
  private question: TeamStepQuestion | null = null;
  private onYes: () => void = () => {};
  private shownId = '';
  protected isClosed = false;

  constructor(stage: TeamStage) {
    this.stage = stage;
    this.host = stage.host;
  }

  /** The step that shows now, or null when there is nothing left to show. */
  protected abstract step(): TeamStepView | null;

  /** Does what a button or a row is for. */
  protected abstract act(act: string, id: string): void;

  /** The pages are open. */
  begin(): void {}

  /** The keyboard gave digits, one or several at once. */
  type(_: string): void {}

  /** The same for the key that takes the last one away. */
  erase(): void {}

  /** The user goes on with another group. */
  goToGroup(_: number): void {}

  /** The code of this phone for another one to scan, or ''. */
  code(): string {
    return '';
  }

  /** Looks how things stand elsewhere, and gives the time until that is worth another look. */
  look(): Promise<number> {
    return Promise.resolve(SOON_MS);
  }

  /** Follows what has changed elsewhere. */
  settle(): void {}

  needsUpdate(): boolean {
    return this.obstacle?.reason === 'update-required' || this.host.listNeedsUpdate?.() === true ||
      this.host.desk()?.needsUpdate(this.teamId) === true;
  }

  view(): TeamStepView | null {
    if (this.needsUpdate()) {
      const label = yuyuInstanceCopy(this.host.language()).actionCheckUpdates;
      // Leave a partly entered invite on screen until the user closes the form.
      const id = this.shownId === 'invite-entry' ? this.shownId : 'update-required';
      return teamStep({
        id, title: this.words.updateRequired,
        buttons: [teamStepButton('open-updates', label, 'primary'), this.notNow()],
      });
    }
    let view = this.step();
    const id = view?.id ?? '';
    if (id !== this.shownId) {
      this.shownId = id;
      if (this.obstacle !== null && !this.isBusy && id !== SIGN_IN) {
        this.obstacle = null;
        view = this.step();
      }
    }
    if (view !== null) view.question = this.question;
    return view;
  }

  press(act: string, id: string): void {
    if (this.needsUpdate()) {
      if (act === 'close' || act === 'open-updates') this.stage.close();
      if (act === 'open-updates') this.host.openUpdates();
      return;
    }
    if (this.question !== null) {
      const { onYes } = this;
      this.question = null;
      if (act === 'yes') {
        onYes();
      }
      return;
    }
    switch (act) {
      case 'close':
        this.stage.close();
        break;
      case SIGN_IN:
        void this.signIn();
        break;
      default:
        this.act(act, id);
    }
  }

  /** The arrow at the top, and the system's own way back. Leaving takes nothing back. */
  goBack(): void {
    if (this.needsUpdate()) {
      this.stage.close();
    } else if (this.question !== null) {
      this.question = null;
    } else {
      this.stepBack();
    }
  }

  /** The page is gone. */
  end(): void {
    this.isClosed = true;
  }

  protected stepBack(): void {
    this.stage.close();
  }

  protected say(word: TeamStepWord, fills: Record<string, string> = {}): string {
    return teamStepText(word, this.host.language(), fills, this.host.server().isHosted);
  }

  protected get words(): YuyuTeamCopy {
    return yuyuTeamCopy(this.host.language(), this.host.server().isHosted);
  }

  /** A team on the server in use. */
  protected find(teamId: string): OpenTeam | null {
    return teamInUse(this.host.desk()?.state() ?? null, teamId);
  }

  protected askFirst(question: TeamStepQuestion, onYes: () => void): void {
    this.question = question;
    this.onYes = onYes;
  }

  /** Whether the page is still there after a while. */
  protected async wait(delayMs: number): Promise<boolean> {
    await new Promise<void>((resolve: () => void): void => this.host.after(delayMs, resolve));
    return !this.isClosed;
  }

  /**
   * Does what the user asked for, and says whether that worked. It goes on by itself as long as only the network or new
   * keys are in the way and the page is open.
   */
  protected async run(work: (desk: TeamDesk) => Promise<TeamObstacle | null>): Promise<boolean> {
    const desk = this.host.desk();
    if (this.isClosed || this.isBusy || desk === null || this.host.isBlocked() || this.needsUpdate()) {
      return false;
    }
    this.isBusy = true;
    this.obstacle = null;
    this.stage.update();
    if (this.isClosed) return false;
    this.obstacle = await work(desk);
    while (this.obstacle !== null && PASSING.includes(this.obstacle.reason)) {
      this.stage.update();
      if (!await this.wait(SOON_MS) || this.needsUpdate()) {
        break;
      }
      if (this.host.isBlocked()) continue;
      this.obstacle = await work(desk);
    }
    if (this.isClosed) {
      return false;
    }
    if (this.obstacle?.reason === 'restoring') {
      // From then on the team says for how long.
      await desk.refresh();
    }
    this.isBusy = false;
    this.stage.update();
    return !this.isClosed && this.obstacle === null;
  }

  /** Has the system make sure that it is the user. Nothing else begins meanwhile. */
  protected async confirm(what: TeamStepWord): Promise<'yes' | 'no' | 'no-lock'> {
    if (this.isClosed || this.isBusy || this.host.isBlocked()) {
      return 'no';
    }
    this.isBusy = true;
    const answer = await this.host.confirm(this.say(what));
    this.isBusy = false;
    if (answer !== 'yes') {
      this.stage.update();
    }
    return this.isClosed || this.host.isBlocked() ? 'no' : answer;
  }

  /** Does what counts on this phone at once, whatever else is under way, and says whether that worked. */
  protected async take(work: (desk: TeamDesk) => Promise<TeamObstacle | null>): Promise<boolean> {
    const desk = this.host.desk();
    if (desk === null) {
      return false;
    }
    const obstacle = await work(desk);
    this.obstacle = obstacle;
    this.stage.update();
    return obstacle === null;
  }

  private async signIn(): Promise<void> {
    if (this.isBusy) {
      return;
    }
    this.isBusy = true;
    this.stage.update();
    const isIn = await this.host.signIn();
    this.isBusy = false;
    if (this.isClosed) return;
    if (isIn) {
      this.obstacle = null;
      this.goOn();
      void this.host.desk()?.refresh();
    }
    this.stage.update();
  }

  /** The user has signed in, so what that held up goes on. */
  protected goOn(): void {}

  protected isAway(team: TeamSnapshot | null): boolean {
    return this.obstacle?.reason === 'unreached' || team?.connection === 'offline';
  }

  /** Says that the server cannot be reached and what was asked for goes on after that. */
  protected awayNotes(team: TeamSnapshot | null, word: TeamStepWord = 'away'): string[] {
    return this.isAway(team) ? [this.say(word, { server: this.host.server().inText })] : [];
  }

  /** Whether nothing can be signed in a team right now. */
  protected isHeld(team: TeamSnapshot): boolean {
    return team.pauses.has('') || team.isRestoring;
  }

  /** Why, in a line on top of the buttons. */
  protected heldNotes(team: TeamSnapshot): string[] {
    const { pausedTitle, restoringTitle } = this.words;
    return team.pauses.has('') ? [pausedTitle] : team.isRestoring ? [restoringTitle] : [];
  }

  /** Hands a text to somebody about a request, and takes down when that was. */
  protected async remind(text: string, requestId: string): Promise<void> {
    if (await this.host.share(text)) {
      this.stage.reminders.set(requestId, this.host.now());
      this.stage.update();
    }
  }

  /** How long ago that was, or ''. */
  protected reminded(requestId: string): string {
    const at = this.stage.reminders.get(requestId);
    return at === undefined ? '' :
      this.say('reminded', { ago: formatRelativeConnectedAgo(at, this.host.now(), this.host.language()) });
  }

  protected notNow(look: TeamStepButton['look'] = 'subtle'): TeamStepButton {
    return teamStepButton('close', this.say('notNow'), look);
  }

  protected gotIt(): TeamStepButton {
    return teamStepButton('close', this.say('gotIt'), 'primary');
  }

  /** Has the user sign in before anything goes on. */
  protected signInStep(): TeamStepView {
    const { inText, isHosted } = this.host.server();
    const { accountCompanyExpiredTitle } = yuyuInstanceCopy(this.host.language());
    return teamStep({
      id: SIGN_IN, mark: 'cut', peer: 'server',
      title: isHosted ? this.say('signInEnded') : formatInstanceTemplate(accountCompanyExpiredTitle, 'server', inText),
      buttons: [this.signInButton(), this.notNow()],
    });
  }

  protected signInButton(): TeamStepButton {
    const { actionSignInAgain } = yuyuInstanceCopy(this.host.language());
    return teamStepButton(SIGN_IN, actionSignInAgain, 'primary', this.isBusy);
  }

  /** Takes devices out, or has the user sign in first where the server wants that. */
  protected revokeButton(label: string, isOff: boolean = false): TeamStepButton {
    const { reason } = this.obstacle ?? { reason: '' };
    return reason === 'sign-in-again' || reason === 'sign-in' ? this.signInButton() :
      teamStepButton('revoke', this.isBusy ? this.say('revoking') : label, 'danger', this.isBusy || isOff);
  }

  /** What is said, as a title and a text, about something that nothing better is known of. */
  protected trouble(obstacle: TeamObstacle, team: string): [title: string, text: string] {
    const reason = obstacle.reason;
    const { words } = this;
    switch (reason) {
      case 'cannot-keep':
        return [words.noKeyStoreTitle, words.noKeyStoreBody];
      case 'restoring':
        return [words.restoringTitle, words.restoringBody];
      case 'paused':
        return [words.pausedTitle, words.pausedBody];
      case 'too-many-waiting':
        return [this.say('tooManyWaitingTitle'), this.say('tooManyWaiting')];
      case 'too-many-devices':
        return [this.say('tooManyDevicesTitle', { team }), this.say('tooManyDevices')];
      case 'too-often':
        return [this.say('tooOftenTitle'), this.say('tooOften')];
      case 'sign-in':
        return [this.say('signInEnded'), ''];
      case 'sign-in-again':
        return [this.say('signInFirst'), ''];
      default:
        return [this.say('refusedTitle'), this.say('refused')];
    }
  }

  /** Has a screen reader say when three minutes are left, and when it is the last one. */
  protected timeCall(leftMs: number): string {
    const minutes = Math.ceil(leftMs / MINUTE);
    const said = minutes > 3 || minutes < 1 ? 0 : minutes === 1 ? 1 : 3;
    return said === 0 ? '' : teamTimeLeft(said * MINUTE, 0, this.host.language());
  }

  /**
   * The same on top of the buttons, where the user can wait for it or try once more. What holds up the whole team is
   * told of already, and for as long as it does.
   */
  protected obstacleNotes(
    snapshot: TeamSnapshot, whileUpdating: TeamStepWord = 'updatingRevoke', name: string = ''
  ): string[] {
    const { obstacle } = this;
    switch (obstacle?.reason) {
      case undefined:
      case 'unreached':
      case 'restoring':
        return [];
      case 'paused':
        return snapshot.pauses.size === 0 || snapshot.pauses.has('') ? [] : [this.words.projectPausedTitle];
      case 'updating':
        return [this.say(whileUpdating)];
      case 'overtaken':
        return [this.say('overtaken')];
      default:
        return this.trouble(obstacle as TeamObstacle, name).filter((line: string): boolean => line.length > 0);
    }
  }
}

