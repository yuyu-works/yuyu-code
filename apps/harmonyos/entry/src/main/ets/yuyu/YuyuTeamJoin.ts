// How this phone gets into a team, one step at a time, and what the team's home says of that.

import type {
  TeamAsking, TeamChecker, TeamContent, TeamDesk, TeamDeviceEntry, TeamFacts, TeamObstacle, TeamPerson, TeamRecovery,
  TeamRequestEnd, TeamSnapshot, TeamWaitingDevice, TeamWayIn,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { teamWayIn } from '../../../../../yuyu_kit/src/main/ets/index';
import { formatRelativeConnectedAgo, yuyuInstanceCopy } from './YuyuInstanceText';
import { TeamFlow, teamStep, teamStepButton, teamStepFact } from './YuyuTeamFlow';
import type {
  TeamFlowServer, TeamStage, TeamStepButton, TeamStepFact, TeamStepMark, TeamStepRow, TeamStepView,
} from './YuyuTeamFlow';
import { teamCheckTimeLeft, teamMinutesLeft, teamStepText, teamTimeLeft } from './YuyuTeamStepText';
import type { TeamStepWord } from './YuyuTeamStepText';
import { startOfSentence, teamAskedText, teamDay, teamPersonName, teamTitle, yuyuTeamCopy } from './YuyuTeamViewText';

const NEAR_MS = 2 * 1000;
const SOON_MS = 4 * 1000;
/** Long enough to see that the two devices are one now. */
const DONE_MS = 500;
const HOUR = 60 * 60 * 1000;
/** As many devices of an account can wait in a team at a time. */
const MOST_WAITING = 5;

type Side = 'computer' | 'phone' | 'person';

/** What the digits are compared with, and what is said about that. */
const DIGITS: Record<Side, [title: TeamStepWord, text: TeamStepWord, movesOn: TeamStepWord, isLate: TeamStepWord]> = {
  computer: ['typeOnComputer', 'typeOnComputerHow', 'computerMovesOn', 'computerIsLate'],
  phone: ['typeOnPhone', 'typeOnPhoneHow', 'phoneMovesOn', 'phoneIsLate'],
  person: ['readOut', 'readOutHow', 'personMovesOn', 'personIsLate'],
};

const ENDS: Record<TeamRequestEnd['reason'], [title: TeamStepWord, text: TeamStepWord, mark: TeamStepMark]> = {
  expired: ['expiredTitle', 'expired', 'late'],
  'timed-out': ['timedOutTitle', 'timedOut', 'late'],
  declined: ['declinedTitle', 'declined', 'cut'],
  'invite-gone': ['inviteGoneTitle', 'inviteGone', 'cut'],
  mismatch: ['mismatchTitle', 'mismatch', 'cut'],
  unproven: ['unprovenTitle', 'unproven', 'cut'],
  changed: ['changedTitle', 'changed', 'cut'],
};

/** Whether another request may turn out better. Otherwise somebody has to look into it first. */
function isWorthAnother({ reason }: TeamRequestEnd): boolean {
  return reason !== 'invite-gone' && reason !== 'changed';
}

/** Null as long as nobody knows. */
function wayInOf({ content }: TeamSnapshot, me: string): TeamWayIn | null {
  return content === null ? null : teamWayIn(content, me);
}

function sideOf({ isMine, kind }: TeamChecker): Side {
  return isMine ? kind : 'person';
}

/** Somebody who may let this phone in: by name, or by what they are in the team. */
function personOf({ asking, content }: TeamSnapshot, accountId: string, language: string): string {
  const words = yuyuTeamCopy(language);
  const name = content?.names[accountId] ?? (accountId === asking?.inviterId ? asking.inviterName : '');
  if (name.length > 0) {
    return name;
  }
  const role = content?.people.find((one: TeamPerson): boolean => one.accountId === accountId)?.role;
  return role === 'owner' ? words.teamOwner : role === 'admin' ? words.anAdmin : teamStepText('ownerOrAdmin', language);
}

/** Whoever sent the invitation where that is up to them, or else the owner. */
function approverOf({ asking, content }: TeamSnapshot): string {
  const people = content?.people ?? [];
  const inviterId = asking?.inviterId ?? '';
  const inviter = people.find(({ accountId }: TeamPerson): boolean => accountId === inviterId);
  return inviterId.length > 0 && inviter?.role !== 'member' ? inviterId :
    people.find(({ role }: TeamPerson): boolean => role === 'owner')?.accountId ?? '';
}

/** The other side of a check within a sentence: the user's own device, or somebody. */
function otherSide(team: TeamSnapshot, checker: TeamChecker, language: string): string {
  return checker.isMine ? teamStepText(checker.kind === 'phone' ? 'yourPhone' : 'yourComputer', language) :
    personOf(team, checker.accountId, language);
}

/** The step at which somebody is ready. */
function readyTitle(team: TeamSnapshot, checker: TeamChecker, language: string): string {
  const other = otherSide(team, checker, language);
  return checker.isMine ? teamStepText('checkWithDevice', language, { device: other }) :
    teamStepText('readyToCheck', language, { person: startOfSentence(other) });
}

/** How a request ended, as a title and a text. */
function endText(team: TeamSnapshot, end: TeamRequestEnd, me: string, language: string): [string, string] {
  if (end.reason === 'declined' && end.by === me) {
    return [teamStepText('declinedByMe', language), ''];
  }
  const [title, text] = ENDS[end.reason];
  const person = startOfSentence(personOf(team, end.by, language));
  return [teamStepText(title, language, { person }), teamStepText(text, language)];
}

/** What the device told of itself comes first. It only helps to find it in a list of one's own. */
function withModel(model: string, name: string, text: string): string {
  const known = model.length > 0 ? model : name;
  return known.length > 0 ? `${known} · ${text}` : text;
}

function whyReview({ wasPreviewed }: TeamFacts, language: string): string {
  return teamStepText(wasPreviewed ? 'cameByWebLink' : 'cameOtherwise', language);
}

/** Gets this phone into a team. The first request goes out by itself, since whoever opens the page wants that. */
export class TeamJoinFlow extends TeamFlow {
  private readonly teamId: string;
  /** A request has to go out. */
  private isWanted: boolean;
  /** What stood in the way of the last one. */
  private hindrance: TeamObstacle | null = null;
  /** Another phone could read the code, but the user would rather compare digits. */
  private usesDigits = false;
  /** The page about devices that are gone comes on top of another one. */
  private hasNone = false;
  /** The device to compare digits with, before it is told. */
  private picked = '';
  private showsRequests = false;
  private isUnfolded = false;
  /** The step before this phone was in. */
  private last: TeamStepView | null = null;
  private isDone = false;

  constructor(stage: TeamStage, teamId: string, isAgain: boolean) {
    super(stage);
    this.teamId = teamId;
    const asking = this.find(teamId)?.team.asking ?? null;
    const end = asking?.end ?? null;
    this.isWanted = asking === null || (end !== null && (isAgain || isWorthAnother(end)));
  }

  code(): string {
    return this.host.desk()?.scanCode(this.teamId) ?? '';
  }

  async look(): Promise<number> {
    const desk = this.host.desk();
    const before = this.find(this.teamId);
    if (desk === null || before === null || before.team.approval === 'approved' || this.isBusy) {
      return SOON_MS;
    }
    if (this.mayAsk(before.team, before.server.accountId)) {
      await this.send(desk);
    } else {
      await desk.checkRequest(this.teamId);
    }
    const step = this.find(this.teamId)?.team.asking?.step ?? '';
    return ['offered', 'revealing', 'comparing'].includes(step) ? NEAR_MS : SOON_MS;
  }

  settle(): void {
    if (!this.isDone && this.find(this.teamId)?.team.approval === 'approved') {
      this.isDone = true;
      void this.wait(DONE_MS).then((isOpen: boolean): void => {
        if (isOpen) {
          this.stage.close();
        }
      });
    }
  }

  protected step(): TeamStepView | null {
    const open = this.find(this.teamId);
    if (open === null || this.host.isBlocked()) {
      return null;
    }
    const { server: { accountId }, team } = open;
    if (team.approval === 'approved') {
      return this.last === null ? null : {
        ...this.last, mark: 'done', wait: '', notes: [], hasBack: false,
        buttons: this.last.buttons.map((button: TeamStepButton): TeamStepButton => ({ ...button, isOff: true })),
      };
    }
    // The home tells more about these.
    const { farewell } = team;
    const isBack = farewell?.reason === 'revoked' && (this.isWanted || this.hindrance !== null);
    if ((farewell !== null && !isBack) || team.pauses.has('')) {
      return null;
    }
    this.last = this.stepIn(team, accountId);
    return this.last;
  }

  protected act(act: string, id: string): void {
    const requestId = this.find(this.teamId)?.team.asking?.requestId ?? '';
    switch (act) {
      case 'ask':
        this.askAgain();
        break;
      case 'use-digits':
        this.usesDigits = true;
        break;
      case 'none-at-hand':
        this.hasNone = true;
        break;
      case 'keep-looking':
        this.stepBack();
        break;
      case 'unfold':
        this.isUnfolded = true;
        break;
      case 'pick':
        this.picked = id;
        break;
      case 'show-digits':
        void this.run((desk: TeamDesk): Promise<TeamObstacle | null> => desk.pick(this.teamId, id));
        break;
      case 'match':
      case 'differ':
        void this.take((desk: TeamDesk): Promise<TeamObstacle | null> =>
          desk.answer(this.teamId, requestId, act === 'match'));
        break;
      case 'keep':
        void this.take((desk: TeamDesk): Promise<TeamObstacle | null> => desk.review(this.teamId, requestId, true));
        break;
      case 'leave':
        this.leave(requestId);
        break;
      case 'remind':
        void this.remind(requestId);
        break;
      case 'requests':
        this.showsRequests = true;
        void this.host.desk()?.refresh();
        break;
      case 'withdraw':
        void this.run((desk: TeamDesk): Promise<TeamObstacle | null> => desk.withdrawFor(this.teamId, id));
        break;
      case 'revoke':
        void this.revokeAll();
        break;
      case 'computers':
        this.stage.close();
        this.host.showComputers();
        break;
    }
  }

  protected goOn(): void {
    if (this.hindrance !== null) {
      this.askAgain();
    }
  }

  protected stepBack(): void {
    const isChoosing = this.picked.length > 0 && this.asking()?.step === 'offered';
    if (this.showsRequests) {
      this.showsRequests = false;
    } else if (this.hasNone) {
      this.hasNone = false;
    } else if (isChoosing) {
      this.picked = '';
    } else if (this.usesDigits && this.asking()?.step === 'waiting') {
      this.usesDigits = false;
    } else {
      this.stage.close();
    }
  }

  private asking(): TeamAsking | null {
    return this.find(this.teamId)?.team.asking ?? null;
  }

  /** Whether the user's own devices in the team have to be taken out first, or the owner has to recover it. */
  private isStuck(wayIn: TeamWayIn | null): boolean {
    return wayIn === 'lost-devices' || wayIn === 'recovery-code' ||
      (this.hasNone && wayIn !== null && wayIn !== 'others');
  }

  private mayAsk(team: TeamSnapshot, me: string): boolean {
    return this.isWanted && !this.isStuck(wayInOf(team, me));
  }

  private askAgain(): void {
    this.isWanted = true;
    this.hindrance = null;
    this.obstacle = null;
    this.usesDigits = false;
    this.showsRequests = false;
    this.hasNone = false;
    this.picked = '';
    const desk = this.host.desk();
    const open = this.find(this.teamId);
    if (desk === null || open === null) {
      return;
    }
    if (this.mayAsk(open.team, open.server.accountId)) {
      void this.send(desk);
    } else {
      // It comes after the page that tells how the last request ended.
      this.hasNone = open.team.asking?.step === 'over';
    }
  }

  private async send(desk: TeamDesk): Promise<void> {
    if (this.isBusy) {
      return;
    }
    this.isBusy = true;
    this.stage.update();
    this.obstacle = await desk.ask(this.teamId, this.host.model());
    this.isBusy = false;
    if (this.obstacle?.reason !== 'unreached') {
      this.isWanted = false;
      this.hindrance = this.obstacle;
    }
    this.stage.update();
  }

  private async revokeAll(): Promise<void> {
    const open = this.find(this.teamId);
    if (open === null || this.isBusy || await this.host.confirm(this.say('revokeIsYou')) === 'no') {
      return;
    }
    const ids = this.oldDevices(open.team).map(({ id }: TeamDeviceEntry): string => id);
    if (await this.run((desk: TeamDesk): Promise<TeamObstacle | null> => desk.revoke(this.teamId, ids))) {
      this.askAgain();
    }
  }

  private leave(requestId: string): void {
    const { serverCancel } = yuyuInstanceCopy(this.host.language());
    this.askFirst({
      title: this.say('leaveTitle', { team: this.teamName() }), text: this.say('leave'), yes: this.say('leaveNow'),
      no: serverCancel,
    }, (): void => {
      void this.take((desk: TeamDesk): Promise<TeamObstacle | null> => desk.review(this.teamId, requestId, false));
    });
  }

  private async remind(requestId: string): Promise<void> {
    if (await this.host.share(this.say('reminder', { team: this.teamName() }))) {
      this.stage.reminders.set(requestId, this.host.now());
      this.stage.update();
    }
  }

  private teamName(): string {
    const team = this.find(this.teamId)?.team;
    return team === undefined ? '' : teamTitle(team, this.host.language());
  }

  /** What the user can still take out themselves. */
  private oldDevices({ content }: TeamSnapshot): TeamDeviceEntry[] {
    return (content?.devices ?? []).filter(({ standing }: TeamDeviceEntry): boolean => standing !== 'leaving');
  }

  // The steps

  private stepIn(team: TeamSnapshot, me: string): TeamStepView | null {
    const { asking, connection } = team;
    const step = asking?.step ?? '';
    const wayIn = wayInOf(team, me);
    if (this.showsRequests) {
      return this.ownRequests(team, me);
    }
    if (this.hindrance !== null && this.hindrance.reason !== 'sign-in' && (step === '' || step === 'over')) {
      return this.hindered(this.hindrance);
    }
    // What the user has to say about digits or a team counts without the server.
    const isAsked = (step === 'comparing' || step === 'reviewing') && asking?.isConfirmed === false;
    if ((connection === 'signed-out' || this.hindrance?.reason === 'sign-in') && !isAsked) {
      return this.signInStep();
    }
    if (this.isStuck(wayIn) && (this.hasNone || step === '' || step === 'waiting')) {
      const isOwner = team.content?.people.some(({ accountId, role }: TeamPerson): boolean =>
        accountId === me && role === 'owner');
      return isOwner === true ? this.recovery() : this.lostDevices(team);
    }
    if (asking === null) {
      return this.isWanted || this.isBusy ? this.waiting(team, null, wayIn) : null;
    }
    switch (asking.step) {
      case 'over':
        return this.isBusy ? this.waiting(team, null, wayIn) : this.over(team, asking.end as TeamRequestEnd, me);
      case 'offered':
      case 'revealing':
        return this.checkers(team, asking);
      case 'comparing':
        return this.comparing(team, asking);
      case 'reviewing':
        return this.reviewing(team, asking.facts as TeamFacts, asking.isConfirmed);
      default:
        return this.waiting(team, asking, wayIn);
    }
  }

  /** Somebody or something else has to go first. */
  private waiting(team: TeamSnapshot, asking: TeamAsking | null, wayIn: TeamWayIn | null): TeamStepView {
    if (wayIn === null) {
      return teamStep({
        id: 'ask', mark: 'linking', peer: 'server', title: this.say('approveThisPhone'), notes: this.holdups(team),
        buttons: [this.notNow()],
      });
    }
    if (wayIn === 'own-phone' && !this.usesDigits && asking?.isScannable !== false && !team.needsDigits) {
      return this.showCode(team, asking);
    }
    return wayIn === 'own-phone' || wayIn === 'own-computer' ? this.startElsewhere(team, asking) :
      this.waitForPerson(team, asking);
  }

  private showCode(team: TeamSnapshot, asking: TeamAsking | null): TeamStepView {
    const now = this.host.now();
    const until = asking?.expiresAt ?? 0;
    const isFresh = until === 0 ? !this.isAway(team) : until - now > 47 * HOUR;
    return teamStep({
      id: 'code', mark: 'linking', title: this.say('scanThis'),
      text: this.say('scanThisHow', { team: this.teamName() }), hasCode: true, facts: this.ownFingerprint(asking),
      notes: [
        ...this.holdups(team, asking), ...(isFresh ? [this.say('goodFor48')] : this.timeToWait(asking)),
      ],
      buttons: [teamStepButton('use-digits', this.say('useDigits')), this.notNow('text')],
    });
  }

  /** The user begins on another device of their own, and best on a computer. */
  private startElsewhere(team: TeamSnapshot, asking: TeamAsking | null): TeamStepView {
    const isPhone = !this.oldDevices(team).some(({ kind, standing }: TeamDeviceEntry): boolean =>
      kind === 'computer' && standing === 'active');
    return teamStep({
      id: 'start', mark: 'linking', peer: isPhone ? 'phone' : 'computer',
      title: this.say(isPhone ? 'startOnPhone' : 'startOnComputer'),
      text: this.say(isPhone ? 'startOnPhoneHow' : 'startOnComputerHow', { team: this.teamName() }),
      facts: this.ownFingerprint(asking), notes: this.holdups(team, asking),
      wait: this.say('waitForDevice', { device: this.say(isPhone ? 'yourPhone' : 'yourComputer') }),
      buttons: [this.notNow(), teamStepButton('none-at-hand', this.say('noneAtHand'), 'text')],
      hasBack: this.usesDigits,
    });
  }

  private waitForPerson(team: TeamSnapshot, asking: TeamAsking | null): TeamStepView {
    const language = this.host.language();
    const now = this.host.now();
    const person = personOf(team, approverOf(team), language);
    const facts = [
      teamStepFact(this.say('team'), this.teamName()), teamStepFact(this.say('server'), this.host.server().name),
    ];
    const cameBy = asking?.cameBy ?? '';
    if (cameBy.length > 0) {
      const how: TeamStepWord = cameBy === 'app' ? 'appLink' : cameBy === 'open' ? 'openInvite' : 'webLink';
      facts.push(teamStepFact(this.say('joinedWith'), this.say(how)));
    }
    const timeLeft = this.timeToWait(asking);
    const remindedAt = this.stage.reminders.get(asking?.requestId ?? '') ?? 0;
    return teamStep({
      id: 'wait', mark: 'linking', title: this.say('waitForPerson', { person }), facts,
      text: asking?.isByLink === true ? this.say('oneTap', { person: startOfSentence(person) }) :
        this.say('agreeOnTime'),
      notes: [...this.holdups(team, asking), ...timeLeft],
      buttons: [
        {
          ...teamStepButton('remind', this.say('remind', { person }), 'primary', timeLeft.length === 0),
          icon: 'external',
        },
        this.notNow(),
      ],
      below: remindedAt === 0 ? '' :
        this.say('reminded', { ago: formatRelativeConnectedAgo(remindedAt, now, language) }),
    });
  }

  private checkers(team: TeamSnapshot, asking: TeamAsking): TeamStepView {
    const { checkers } = asking;
    const language = this.host.language();
    const checker = checkers.length === 1 ? checkers[0] :
      checkers.find(({ deviceId }: TeamChecker): boolean => deviceId === this.picked);
    if (checker === undefined) {
      return teamStep({
        id: 'choose', mark: 'still', peer: 'users', title: this.say('chooseWho'), notes: this.holdups(team),
        rows: checkers.map((one: TeamChecker): TeamStepRow => ({
          id: one.deviceId, icon: one.kind, personId: one.accountId, person: personOf(team, one.accountId, language),
          title: startOfSentence(otherSide(team, one, language)),
          detail: `${this.kindOf(one.kind)} · ${one.fingerprint.split(' ').slice(0, 2).join(' ')}`,
          act: 'pick', button: '',
        })),
        buttons: [this.notNow()],
      });
    }
    const isPicked = asking.step === 'revealing';
    const person = otherSide(team, checker, language);
    const kind = teamStepFact(checker.isMine ? this.say('kind') : this.say('theirDevice'), this.kindOf(checker.kind));
    return teamStep({
      id: `check ${checker.deviceId}`, mark: 'linking', peer: checker.kind,
      title: readyTitle(team, checker, language),
      text: checker.isMine ? this.say('inFrontOfYou') : this.say('callFirst', { person }),
      facts: [
        teamStepFact(this.say('team'), this.teamName()),
        ...(checker.isMine ? [] : [teamStepFact(this.say('checkingWith'), this.nameAndRole(team, checker))]), kind,
        teamStepFact(this.words.fingerprint, '', { fingerprint: checker.fingerprint }),
      ],
      notes: [
        ...this.holdups(team), ...this.obstacleNotes(), teamCheckTimeLeft(checker.expiresAt, this.host.now(), language),
      ],
      buttons: [
        { ...teamStepButton('show-digits', this.say('showDigits'), 'primary', isPicked || this.isBusy),
          id: checker.deviceId },
        this.notNow(),
      ],
      hasBack: checkers.length > 1 && !isPicked,
    });
  }

  /** The digits, with both answers to them from the start. It never tells what the other side has done. */
  private comparing(team: TeamSnapshot, asking: TeamAsking): TeamStepView {
    const language = this.host.language();
    const now = this.host.now();
    const [checker] = asking.checkers;
    const [title, text, movesOn, late] = DIGITS[sideOf(checker)];
    const person = otherSide(team, checker, language);
    const isLate = now >= checker.expiresAt;
    const left = teamMinutesLeft(checker.expiresAt, now, language);
    const { isConfirmed } = asking;
    return teamStep({
      id: 'digits', mark: 'linking', peer: checker.kind, title: this.say(title, { person }),
      text: this.say(text, { person: startOfSentence(person) }), digits: asking.digits?.groups() ?? [],
      wait: isConfirmed || isLate ? '' : this.say('waitForCheck', { person, left }),
      remark: isConfirmed && isLate ? '' : isConfirmed ? this.say(movesOn, { person, left }) :
        isLate ? this.say(late, { person }) : '',
      call: this.timeCall(checker.expiresAt - now),
      notes: [...this.holdups(team), ...this.obstacleNotes()],
      buttons: [
        teamStepButton('match', isConfirmed ? this.say('waitForApproval', { person }) : this.say('match'), 'primary',
          isConfirmed),
        teamStepButton('differ', this.say('differ')),
      ],
      hasBack: true,
    });
  }

  private reviewing(team: TeamSnapshot, facts: TeamFacts, isConfirmed: boolean): TeamStepView {
    const language = this.host.language();
    const content = team.content as TeamContent;
    const { recovery } = facts;
    return teamStep({
      id: 'review', mark: 'done', peer: 'users', title: this.say('confirmTeam'), text: whyReview(facts, language),
      facts: [
        teamStepFact(this.say('team'), this.teamName()), teamStepFact(this.say('server'), this.host.server().name),
        teamStepFact(this.words.owner, teamPersonName(content, facts.ownerId, language)),
        teamStepFact(this.say('approvedBy'), teamPersonName(content, facts.approverId, language)),
        this.whoCanRead(this.say('whoCanRead'), recovery),
        ...(recovery.isByCompany ? [teamStepFact(this.say('companyKey'), '', {
          fingerprint: recovery.fingerprint, note: this.say('companyKeyNote'),
        })] : []),
      ],
      notes: [...this.holdups(team), ...this.obstacleNotes()],
      buttons: [
        teamStepButton('keep', this.say('keepAccess'), 'primary', isConfirmed),
        teamStepButton('leave', this.say('notMyTeam'), 'subtle', isConfirmed),
      ],
      hasBack: true,
    });
  }

  private over(team: TeamSnapshot, end: TeamRequestEnd, me: string): TeamStepView {
    const [title, text] = endText(team, end, me, this.host.language());
    const again = teamStepButton('ask', this.say('askAgain'), 'primary');
    const toComputers = (look: TeamStepButton['look']): TeamStepButton =>
      teamStepButton('computers', yuyuInstanceCopy(this.host.language()).actionBackToMyComputer, look);
    const canLeave = this.host.hasComputers();
    const buttons = end.reason === 'changed' ? [this.gotIt()] :
      end.reason === 'invite-gone' ? [canLeave ? toComputers('primary') : this.gotIt()] :
        [again, end.reason === 'declined' && end.by !== me && canLeave ? toComputers('subtle') : this.notNow()];
    return teamStep({
      id: `over ${end.reason}`, mark: ENDS[end.reason][2], title, text, buttons, notes: this.awayNotes(team),
      facts: this.whatChanged(end),
    });
  }

  /** What is not the same as before the user joined. */
  private whatChanged({ before, now }: TeamRequestEnd): TeamStepFact[] {
    if (before === null || now === null) {
      return [];
    }
    const isWho = before.isByCompany !== now.isByCompany;
    const fact = this.say(isWho ? 'whoCanRead' : 'companyKey');
    const rowOf = (word: TeamStepWord, recovery: TeamRecovery): TeamStepFact => {
      const name = this.say(word, { fact });
      return isWho ? this.whoCanRead(name, recovery) : recovery.fingerprint.length > 0 ?
        teamStepFact(name, '', { fingerprint: recovery.fingerprint }) : teamStepFact(name, this.say('none'));
    };
    return [rowOf('before', before), rowOf('now', now)];
  }

  private whoCanRead(name: string, { isByCompany }: TeamRecovery): TeamStepFact {
    return teamStepFact(name, this.say(isByCompany ? 'alsoCompany' : 'onlyMembers'));
  }

  /** The user's own devices, to take all of them out and begin anew. */
  private lostDevices(team: TeamSnapshot): TeamStepView {
    const devices = this.oldDevices(team);
    // With nothing left but what this phone was before, there is nothing to look for.
    const isOnlyThis = devices.every(({ standing }: TeamDeviceEntry): boolean => standing === 'abandoned');
    const count = String(devices.length);
    const revoke = this.isBusy ? this.say('revoking') : devices.length === 1 ? this.say('revokeOneAndAsk') :
      this.say('revokeAllAndAsk', { count });
    const isSignInNeeded = this.obstacle?.reason === 'sign-in-again' || this.obstacle?.reason === 'sign-in';
    return teamStep({
      id: 'lost', mark: 'cut', peer: devices.some(({ kind }: TeamDeviceEntry): boolean => kind === 'computer') ?
        'computer' : 'phone',
      title: this.say(isOnlyThis ? 'listedTitle' : 'lostTitle'), text: this.say(isOnlyThis ? 'listed' : 'lost'),
      facts: devices.map(({ approvedAt, kind, model, name }: TeamDeviceEntry): TeamStepFact =>
        teamStepFact(this.kindOf(kind), withModel(model, name, this.approvedOn(approvedAt)), { icon: kind })),
      notes: [...this.holdups(team), ...this.obstacleNotes('updatingRevoke')],
      buttons: [
        isSignInNeeded ? this.signInButton() :
          teamStepButton('revoke', revoke, 'danger', this.isBusy || devices.length === 0),
        isOnlyThis ? this.notNow() : teamStepButton('keep-looking', this.say('keepLooking')),
      ],
    });
  }

  /** Nobody else lets the owner of a team in. */
  private recovery(): TeamStepView {
    return teamStep({
      id: 'recover', mark: 'still', peer: 'computer', title: this.say('recoverTitle'),
      text: this.say('recover', { team: this.teamName() }), remark: this.isUnfolded ? this.say('noCodeEither') : '',
      buttons: [
        this.gotIt(), ...(this.isUnfolded ? [] : [teamStepButton('unfold', this.say('noCode'), 'text')]),
      ],
    });
  }

  /** Why no request went out. */
  private hindered(obstacle: TeamObstacle): TeamStepView {
    const { reason } = obstacle;
    const [title, text] = this.trouble(obstacle, this.teamName());
    const isFinal = ['too-many-devices', 'paused', 'restoring', 'gone'].includes(reason);
    const first = reason === 'too-many-waiting' ? teamStepButton('requests', this.say('viewRequests'), 'primary') :
      reason === 'sign-in-again' ? this.signInButton() :
        teamStepButton('ask', yuyuInstanceCopy(this.host.language()).actionTryAgain, 'primary', this.isBusy);
    return teamStep({
      id: `hindered ${reason}`, mark: 'cut', title, text,
      buttons: isFinal ? [this.gotIt()] : [first, this.notNow()],
    });
  }

  /** The user's devices that wait, to make room for this one. */
  private ownRequests(team: TeamSnapshot, me: string): TeamStepView {
    const language = this.host.language();
    const now = this.host.now();
    const own = (team.content?.waiting ?? []).filter(({ accountId }: TeamWaitingDevice): boolean => accountId === me);
    return teamStep({
      id: 'requests', mark: 'still', title: this.say('ownWaitingTitle'), text: this.say('tooManyWaiting'),
      rows: own.map((device: TeamWaitingDevice): TeamStepRow => ({
        id: device.requestId, icon: device.kind, personId: '', person: '', title: this.kindOf(device.kind),
        detail: withModel(device.model, device.deviceName, teamAskedText(device, true, now, language)),
        act: 'withdraw', button: this.say('withdraw'),
      })),
      notes: [...this.awayNotes(team), ...this.obstacleNotes()],
      buttons: [
        teamStepButton('ask', this.say('askAgain'), 'primary', this.isBusy || own.length >= MOST_WAITING),
        this.notNow(),
      ],
    });
  }

  // What they are made of

  /** That nothing goes on right now, whatever the user does. A request that waits is still there. */
  private holdups(team: TeamSnapshot, waits: TeamAsking | null = null): string[] {
    const { restoringBody, restoringTitle } = this.words;
    return this.isAway(team) ? this.awayNotes(team, waits === null ? 'away' : 'awayAsking') :
      team.isRestoring ? [restoringTitle, restoringBody] : [];
  }

  /** How long somebody can still see to a request. Nobody knows before the server has it. */
  private timeToWait(asking: TeamAsking | null): string[] {
    const until = asking?.expiresAt ?? 0;
    return until === 0 ? [] : [teamTimeLeft(until, this.host.now(), this.host.language())];
  }

  private ownFingerprint(asking: TeamAsking | null): TeamStepFact[] {
    return asking === null ? [] :
      [teamStepFact(this.say('thisFingerprint'), '', { fingerprint: asking.fingerprint })];
  }

  private kindOf(kind: 'computer' | 'phone'): string {
    return kind === 'phone' ? this.words.phone : this.words.computer;
  }

  private approvedOn(seconds: number): string {
    const day = teamDay(seconds * 1000, this.host.now(), this.host.language());
    return this.say('approvedOn', { day });
  }

  private nameAndRole(team: TeamSnapshot, { accountId }: TeamChecker): string {
    const { content } = team;
    const name = personOf(team, accountId, this.host.language());
    const role = content?.people.find((one: TeamPerson): boolean => one.accountId === accountId)?.role;
    const { admin, owner } = this.words;
    return content?.names[accountId] === undefined || role === undefined || role === 'member' ? startOfSentence(name) :
      this.say('withRole', { person: name, role: role === 'owner' ? owner : admin });
  }
}

/** What the home of a team says of this phone's way into it. */
export interface TeamJoinCard {
  /** Something ended, or cannot be done with a phone. */
  isStopped: boolean;
  title: string;
  body: string;
  /**
   * What to do about it: `open` the pages, the same to ask `again` or to `recover` the team, `withdraw` the request,
   * go to the `computers`, or `remove` the team from this phone. The one that matters comes first.
   */
  buttons: TeamStepButton[];
}

/** How far this phone is, as a title and a text. */
function askingText(
  team: TeamSnapshot, asking: TeamAsking, me: string, server: TeamFlowServer, now: number, language: string,
): [title: string, body: string] {
  const { checkers, end, expiresAt, facts, isConfirmed, step } = asking;
  if (step === 'over' && end !== null) {
    return endText(team, end, me, language);
  }
  if (step === 'reviewing' && facts !== null) {
    return [teamStepText('confirmTeam', language), whyReview(facts, language)];
  }
  if (step === 'waiting' || checkers.length === 0) {
    const title = expiresAt === 0 ? teamStepText('waiting', language) :
      teamStepText('waitingUntil', language, { left: teamTimeLeft(expiresAt, now, language) });
    return [title, team.connection === 'offline' ?
      teamStepText('awayAsking', language, { server: server.inText }) : ''];
  }
  const [checker] = checkers;
  if (step === 'comparing') {
    const person = otherSide(team, checker, language);
    const left = teamMinutesLeft(checker.expiresAt, now, language);
    return [!isConfirmed ? teamStepText('didTheyMatch', language) :
      now < checker.expiresAt ? teamStepText('waitingFor', language, { person, left }) :
        teamStepText('waitForPerson', language, { person }), ''];
  }
  return [checkers.length > 1 ? teamStepText('chooseWho', language) : readyTitle(team, checker, language), ''];
}

/** Null when this phone is in, or as long as nobody knows. With `isHeld` nobody can ask to be let in right now. */
export function teamJoinCard(
  team: TeamSnapshot, me: string, server: TeamFlowServer, isHeld: boolean, now: number, language: string,
): TeamJoinCard | null {
  const { approval, asking, content, needsDigits } = team;
  const wayIn = wayInOf(team, me);
  const say = (word: TeamStepWord, fills: Record<string, string> = {}): string => teamStepText(word, language, fills);
  const words = yuyuTeamCopy(language);
  if (approval === 'approved' || approval === 'unknown') {
    return null;
  }
  if (asking !== null) {
    const [title, body] = askingText(team, asking, me, server, now, language);
    const { actionBackToMyComputer } = yuyuInstanceCopy(language);
    const goOn = teamStepButton('open', say('goOn'), 'primary');
    return {
      title, body, isStopped: asking.step === 'over',
      buttons: asking.end?.reason === 'invite-gone' ? [
        teamStepButton('computers', actionBackToMyComputer, 'primary'), teamStepButton('remove', words.removeFromList),
      ] : asking.step === 'over' ? [
        teamStepButton('again', say('askAgain'), asking.end?.reason === 'changed' ? 'subtle' : 'primary', isHeld),
      ] : asking.step === 'waiting' ? [goOn, teamStepButton('withdraw', say('withdraw'), 'subtle', isHeld)] : [goOn],
    };
  }
  const approve = teamStepButton('open', say('approveThisPhone'), 'primary', isHeld);
  if (approval === 'lost') {
    return { isStopped: false, title: words.newPhoneTitle, body: words.newPhoneBody, buttons: [approve] };
  }
  if (content === null || wayIn === null) {
    return null;
  }
  if (wayIn === 'recovery-code') {
    return {
      isStopped: true, title: say('recoverTitle'), body: say('recover', { team: teamTitle(team, language) }),
      buttons: [teamStepButton('recover', say('noCode'))],
    };
  }
  const hasComputer = content.devices.some(({ kind, standing }: TeamDeviceEntry): boolean =>
    kind === 'computer' && standing === 'active');
  const body = wayIn === 'own-phone' && !needsDigits ? words.approveWithPhone :
    hasComputer ? words.approveWithComputer : wayIn === 'own-phone' ? '' : say('approveWithOthers');
  return { isStopped: false, title: words.approveTitle, body, buttons: [approve] };
}
