// How another device gets into a team with this phone, one step at a time: one of the user's own by its code or by
// digits, and that of somebody else by digits.

import type {
  OpenTeam, TeamCheck, TeamContent, TeamDesk, TeamDeviceEntry, TeamExpectedDigits, TeamHandledDevice, TeamPerson,
  TeamProject, TeamProjectPerson, TeamScan, TeamScannedCode, TeamSnapshot, TeamWaitingDevice,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { openTeamOf, teamNeedsLead, TeamObstacle } from '../../../../../yuyu_kit/src/main/ets/index';
import { yuyuInstanceCopy } from './YuyuInstanceText';
import { TeamDigitEntry } from './YuyuTeamDigits';
import type { TeamGroupResult } from './YuyuTeamDigits';
import { teamStep, teamStepButton, teamStepFact } from './YuyuTeamFlow';
import type {
  TeamFlowReading, TeamStage, TeamStepButton, TeamStepFact, TeamStepMark, TeamStepRow, TeamStepView,
} from './YuyuTeamFlow';
import { TeamRevoker } from './YuyuTeamRevoke';
import { teamCheckTimeLeft, teamMinutesLeft } from './YuyuTeamStepText';
import type { TeamStepWord } from './YuyuTeamStepText';
import {
  startOfSentence, teamActorName, teamAskedText, teamDay, teamDeviceText, teamPauseDetails, teamPersonName,
  teamProjectName, teamTime, teamTitle,
} from './YuyuTeamViewText';

const NEAR_MS = 2 * 1000;
const SOON_MS = 4 * 1000;
const MINUTE = 60 * 1000;
/** From here on the time that is left takes the place of the line about how digits are typed. */
const LITTLE_MS = 2 * MINUTE;
/** As wide as a name can be on a button, in Latin letters. Others take twice the room. */
const WIDEST_NAME = 20;

/** What becomes of a device, or what a code turns out to be. Each has a page of its own. */
type End =
  | 'approved' | 'not-mine' | 'mismatch' | 'timed-out' | 'approved-already' | 'asked-again' | 'gone' | 'not-allowed'
  | 'needs-lead' | 'checked-elsewhere' | 'check-started' | 'answered-code' | 'no-lock' | 'not-a-code' | 'old-code'
  | 'known-code' | 'not-yours' | 'another-team' | 'differs';

const ENDS: Record<End, [mark: TeamStepMark, title: TeamStepWord, text: TeamStepWord | '']> = {
  approved: ['done', 'approvedTitle', ''],
  'not-mine': ['cut', 'notMineTitle', 'notMineText'],
  mismatch: ['cut', 'differTitle', ''],
  'timed-out': ['late', 'timedOutTitle', ''],
  'approved-already': ['done', 'approvedByMe', ''],
  'asked-again': ['still', 'askedAgain', 'askedAgainHow'],
  gone: ['cut', 'goneTitle', 'gone'],
  'not-allowed': ['cut', 'notAllowedTitle', 'notAllowed'],
  'needs-lead': ['still', 'approveThatAsk', 'needsLead'],
  'checked-elsewhere': ['still', 'theyCheck', ''],
  'check-started': ['cut', 'codeOverTitle', 'codeOver'],
  'answered-code': ['cut', 'codeOnlyTitle', 'codeOnly'],
  'no-lock': ['cut', 'noLockTitle', 'noLock'],
  'not-a-code': ['cut', 'notACodeTitle', 'notACode'],
  'old-code': ['late', 'oldCodeTitle', 'oldCode'],
  'known-code': ['done', 'approvedTitle', ''],
  'not-yours': ['cut', 'notYoursTitle', 'notYours'],
  'another-team': ['still', 'codeOfTeam', ''],
  differs: ['cut', 'otherDeviceTitle', 'otherDevice'],
};

/** How wide a name is, in Latin letters. */
function widthOf(name: string): number {
  return [...name].reduce((width: number, letter: string): number => width + (letter > '\u2e7f' ? 2 : 1), 0);
}

function newestFirst(a: TeamWaitingDevice, b: TeamWaitingDevice): number {
  return b.askedAt - a.askedAt;
}

export class TeamLetInFlow extends TeamRevoker {
  /** '' until a code says which one it is. */
  private teamId: string;
  private last: OpenTeam | null = null;
  private page: 'scan' | 'lookup' | 'choose' | 'device';
  /** What the camera has read. */
  private text: string;
  /** Why there is no camera to read with. */
  private noScan: TeamFlowReading['result'] = 'read';
  private scanGeneration = 0;
  /** As the user has seen it, which is what gets signed. */
  private device: TeamWaitingDevice | null = null;
  /** Its code, or null where digits are compared. */
  private scanned: TeamScannedCode | null = null;
  /** What is not as the user has seen it any more. */
  private news: TeamStepWord[] = [];
  private outcome: End | null = null;
  /** Whoever has to do with that. */
  private by = '';
  /** What was scanned for another team than the pages are open for. */
  private elsewhere: TeamScan | null = null;
  /** The phone that the new device may have taken the place of. */
  private oldPhone: TeamDeviceEntry | null = null;
  private asksForOld = false;

  /**
   * For a device that waits, or with '' for whichever of the user's own shows its code. A `text` was read somewhere
   * else in the app, and only that says which team it is about.
   */
  constructor(stage: TeamStage, teamId: string, requestId: string, text: string = '') {
    super(stage);
    this.teamId = teamId;
    this.text = text;
    const device = this.waiting().find((one: TeamWaitingDevice): boolean => one.requestId === requestId);
    this.page = text.length > 0 ? 'lookup' : this.host.canScan() ? 'scan' : 'choose';
    if (device !== undefined) {
      this.goOnWith(device);
    } else if (requestId.length > 0) {
      this.outcome = 'gone';
    }
  }

  begin(): void {
    if (this.outcome === null && this.page === 'scan') {
      void this.scan();
    }
  }

  async look(): Promise<number> {
    const { device, page } = this;
    const desk = this.host.desk();
    const isWaiting = page === 'choose' || (page === 'device' && this.scanned === null);
    if (desk === null || this.isBusy || this.outcome !== null || !isWaiting) {
      return SOON_MS;
    }
    const step = this.check()?.step;
    if (device === null || (step !== 'started' && step !== 'entering')) {
      await desk.checkWaiting(this.teamId);
      return SOON_MS;
    }
    const obstacle = await desk.readCheck(this.teamId, device);
    if (!this.isBusy && this.outcome === null && device === this.device) {
      // What has no page of its own shows on the team, or comes again when the user goes on.
      this.heed(obstacle);
    }
    return NEAR_MS;
  }

  settle(): void {
    const { device, page } = this;
    if (page === 'lookup' && this.outcome === null && this.obstacle === null) {
      // The code may have come while the app was locked, and nothing begins before that is over.
      void this.lookUp();
      return;
    }
    const { approval, content } = this.find(this.teamId)?.team ?? { approval: 'unknown', content: null };
    if (this.isBusy || this.outcome !== null || this.scanned !== null || approval !== 'approved' || content === null) {
      return;
    }
    if (page === 'choose' && this.own().length === 1) {
      this.compareWith(this.own()[0]);
    } else if (page !== 'device' || device === null) {
      return;
    } else if (this.check()?.step === 'over') {
      this.putAside('timed-out');
    } else if (!content.waiting.some((waitingDevice: TeamWaitingDevice): boolean => waitingDevice.requestId === device.requestId)) {
      this.findOut(content, device);
    }
  }

  type(text: string): void {
    const digits = this.expected();
    if (digits !== null) {
      this.entry().type(text, digits);
    }
  }

  erase(): void {
    if (this.expected() !== null) {
      this.entry().erase();
    }
  }

  goToGroup(index: number): void {
    const digits = this.expected();
    if (digits !== null) {
      this.entry().go(index, digits);
    }
  }

  protected act(act: string, id: string): void {
    const { device } = this;
    switch (act) {
      case 'scan':
        this.scanAgain();
        break;
      case 'use-digits':
        this.useDigits();
        break;
      case 'pick':
        this.compareWith(this.waiting().find((waitingDevice: TeamWaitingDevice): boolean => waitingDevice.requestId === id));
        break;
      case 'look-up':
        void this.lookUp();
        break;
      case 'change-team':
        this.changeTeam();
        break;
      case 'start':
        void this.startCheck();
        break;
      case 'approve':
        void this.approve();
        break;
      case 'decline':
        void this.decline();
        break;
      case 'differ':
        this.putAside('mismatch');
        break;
      case 'remind':
        void this.remind(this.say('lateReminder', { team: this.teamName() }), device?.requestId ?? '');
        break;
      case 'finish':
        this.finish();
        break;
      case 'next':
        this.goToNext();
        break;
      case 'copy':
        this.copyDetails();
        break;
      case 'revoke':
        this.revokeOldPhone();
        break;
      default:
        super.act(act, id);
    }
  }

  end(): void {
    super.end();
    this.scanGeneration++;
  }

  protected stepBack(): void {
    this.scanGeneration++;
    const { device, outcome, page } = this;
    const mayScan = this.host.canScan() && (device === null || this.isMine(device));
    const isBeforeDigits = this.scanned === null && this.check() === null;
    if (outcome === 'approved') {
      this.finish();
    } else if (outcome === null && mayScan && (page === 'choose' || (page === 'device' && isBeforeDigits))) {
      this.page = 'scan';
    } else {
      this.stage.close();
    }
  }

  // Which device it is

  /** The team as it was last, for what is still to be said once it is gone. */
  private get open(): OpenTeam | null {
    this.last = this.find(this.teamId) ?? this.last;
    return this.last;
  }

  private get me(): string {
    return this.open?.server.accountId ?? '';
  }

  private waiting(): TeamWaitingDevice[] {
    return this.find(this.teamId)?.team.content?.waiting ?? [];
  }

  private isMine(waitingDevice: TeamWaitingDevice): boolean {
    return waitingDevice.accountId === this.me;
  }

  /** The user's own that wait. */
  private own(): TeamWaitingDevice[] {
    return this.waiting().filter((device: TeamWaitingDevice): boolean => this.isMine(device));
  }

  /** How far comparing digits with the device is. */
  private check(): TeamCheck | null {
    return this.find(this.teamId)?.team.checks.get(this.device?.requestId ?? '') ?? null;
  }

  /** The user's own show a code, which does no more once digits are compared. */
  private goOnWith(device: TeamWaitingDevice): void {
    this.compareWith(device);
    if (this.isMine(device) && this.check() === null && this.host.canScan()) {
      this.page = 'scan';
    }
  }

  private compareWith(device: TeamWaitingDevice | undefined): void {
    this.scanGeneration++;
    this.outcome = null;
    this.scanned = null;
    this.news = [];
    this.device = device ?? null;
    this.page = device === undefined ? 'choose' : 'device';
  }

  private scanAgain(): void {
    if (this.isBusy) return;
    this.outcome = null;
    this.scanned = null;
    this.page = 'scan';
    void this.scan();
  }

  private async scan(): Promise<void> {
    if (this.isBusy) {
      return;
    }
    const generation = ++this.scanGeneration;
    this.isBusy = true;
    const { result, text } = await this.host.scan();
    this.isBusy = false;
    if (this.isClosed) return;
    if (generation !== this.scanGeneration) {
      this.stage.update();
      return;
    }
    if (result === 'read') {
      this.text = text;
      this.page = 'lookup';
    } else if (result !== 'left') {
      this.noScan = result;
    }
    this.stage.update();
  }

  /** The device that the pages were opened for, or the only one of the user's that waits, or one to pick. */
  private useDigits(): void {
    const own = this.own();
    const asked = own.find((waitingDevice: TeamWaitingDevice): boolean => waitingDevice.requestId === this.device?.requestId);
    this.compareWith(asked ?? (own.length === 1 ? own[0] : undefined));
  }

  /** Asks whose code it is. */
  private async lookUp(): Promise<void> {
    if (this.isBusy || this.isClosed) return;
    const generation = ++this.scanGeneration;
    const text = this.text;
    await this.run(async (desk: TeamDesk): Promise<TeamObstacle | null> => {
      if (this.isClosed || generation !== this.scanGeneration) return null;
      const scan = await desk.readCode(text);
      if (this.isClosed || generation !== this.scanGeneration) return null;
      if (scan instanceof TeamObstacle) {
        return scan;
      }
      const isElsewhere = this.teamId.length > 0 && scan.teamId !== this.teamId;
      if (isElsewhere && ['device', 'other', 'not-in'].includes(scan.result)) {
        this.elsewhere = scan;
        this.outcome = 'another-team';
      } else {
        this.found(scan);
      }
      return null;
    });
  }

  private found(scan: TeamScan): void {
    if (this.teamId.length === 0 || !['expired', 'approved', 'unknown'].includes(scan.result)) {
      this.teamId = scan.teamId;
      this.last = null;
    }
    this.device = scan.device;
    switch (scan.result) {
      case 'device':
        this.scanned = scan.code;
        this.news = [];
        this.page = 'device';
        break;
      case 'other':
        this.outcome = 'not-yours';
        break;
      case 'not-in':
        // This phone has to get in itself first, which the home of the team says.
        this.stage.close();
        this.host.openTeam(scan.teamId, '');
        break;
      case 'expired':
        this.outcome = 'old-code';
        break;
      case 'approved':
        this.outcome = 'known-code';
        break;
      case 'differs':
        this.outcome = 'differs';
        break;
      case 'unknown':
        this.outcome = 'not-a-code';
        break;
    }
  }

  private changeTeam(): void {
    const scan = this.elsewhere;
    if (scan !== null) {
      this.outcome = null;
      this.elsewhere = null;
      // Before the team opens, which has the pages look how things stand.
      this.found(scan);
      if (scan.result !== 'not-in') {
        this.host.openTeam(scan.teamId, '');
      }
    }
  }

  // What the user does

  private entry(): TeamDigitEntry {
    const { entries } = this.stage;
    const requestId = this.device?.requestId ?? '';
    const entry = entries.get(requestId) ?? new TeamDigitEntry();
    entries.set(requestId, entry);
    return entry;
  }

  /** What is to be typed, or null while nothing can be. */
  private expected(): TeamExpectedDigits | null {
    return this.isBusy || this.outcome !== null || this.scanned !== null ? null : this.check()?.digits ?? null;
  }

  private async startCheck(): Promise<void> {
    const { device } = this;
    if (device !== null) {
      await this.run(async (desk: TeamDesk): Promise<TeamObstacle | null> =>
        this.heed(await desk.startCheck(this.teamId, device)));
    }
  }

  private async approve(): Promise<void> {
    const { device, scanned } = this;
    if (device === null) {
      return;
    }
    const answer = await this.confirm('approveIsYou');
    if (answer === 'no-lock') {
      this.outcome = 'no-lock';
      this.stage.update();
    }
    if (answer !== 'yes') {
      return;
    }
    await this.run(async (desk: TeamDesk): Promise<TeamObstacle | null> => {
      const obstacle = await desk.approve(this.teamId, device, scanned ?? this.entry().groups);
      if (obstacle === null) {
        this.outcome = 'approved';
        this.oldPhone = this.phoneBefore(device);
        this.stage.entries.delete(device.requestId);
      }
      return this.heed(obstacle);
    });
  }

  /** Turns the device down. One that is not the user's own matters also when somebody has seen to it before. */
  private async decline(): Promise<void> {
    const { device } = this;
    if (device === null) {
      return;
    }
    await this.run(async (desk: TeamDesk): Promise<TeamObstacle | null> => {
      const obstacle = await desk.decline(this.teamId, device);
      if (this.isClosed) {
        return obstacle;
      }
      if (this.isMine(device) && (obstacle === null || obstacle.reason === 'gone')) {
        this.outcome = 'not-mine';
        return null;
      }
      if (obstacle === null) {
        this.stage.close();
      }
      return this.heed(obstacle);
    });
  }

  /** Nobody can compare digits with this phone for the same request again. */
  private putAside(end: 'mismatch' | 'timed-out'): void {
    const requestId = this.device?.requestId ?? '';
    this.outcome = end;
    this.stage.entries.delete(requestId);
    void this.host.desk()?.putAside(this.teamId, requestId);
  }

  /** Takes in what stands in the way. What the page tells of is given back, and the rest has a page of its own. */
  private heed(obstacle: TeamObstacle | null): TeamObstacle | null {
    const { device } = this;
    const { approval, content } = this.find(this.teamId)?.team ?? { approval: 'unknown', content: null };
    if (obstacle === null || device === null || approval !== 'approved' || content === null) {
      // Once this phone is out itself the pages close, and the home of the team says why.
      return obstacle;
    }
    const { by, reason } = obstacle;
    switch (reason) {
      case 'mismatch':
        this.putAside('mismatch');
        return null;
      case 'check-over':
        this.putAside('timed-out');
        return null;
      case 'changed':
        this.lookAnew(device);
        return null;
      case 'gone':
        if (this.scanned !== null) {
          this.outcome = 'old-code';
        } else {
          this.findOut(content, device);
        }
        return null;
      case 'too-many-devices':
        // What is known to say of that is about the user's own.
        return this.isMine(device) ? obstacle : new TeamObstacle('refused');
      case 'approved-already':
      case 'answered-code':
      case 'check-started':
      case 'checked-elsewhere':
      case 'differs':
      case 'needs-lead':
      case 'not-allowed':
        this.outcome = reason;
        this.by = by;
        return null;
      default:
        return obstacle;
    }
  }

  /** Has the user look at a device once more that is not what it was when they said yes. */
  private lookAnew(seen: TeamWaitingDevice): void {
    const now = this.waiting().find((waitingDevice: TeamWaitingDevice): boolean => waitingDevice.requestId === seen.requestId);
    if (now === undefined) {
      return;
    }
    this.device = now;
    if (seen.projectId.length > 0 && now.projectId.length === 0) {
      // Only those who are in a project are told that it comes with an invitation.
      this.outcome = 'needs-lead';
      return;
    }
    this.news = [
      ...(now.projectId !== seen.projectId ? ['projectChanged' as TeamStepWord] : []),
      ...(now.isReturning && !seen.isReturning ? ['areReturning' as TeamStepWord] : []),
    ];
  }

  /** Says what became of a request that is not on the list any more. */
  private findOut(content: TeamContent, device: TeamWaitingDevice): void {
    const { accountId, askedAt, kind, requestId } = device;
    const done = content.handled.find((one: TeamHandledDevice): boolean => one.requestId === requestId && one.isApproved);
    const [newer] = content.waiting.filter((one: TeamWaitingDevice): boolean =>
      one.accountId === accountId && one.kind === kind && one.askedAt > askedAt).sort(newestFirst);
    const role = content.people.find((one: TeamPerson): boolean => one.accountId === this.me)?.role;
    this.stage.entries.delete(requestId);
    if (done !== undefined) {
      this.outcome = 'approved-already';
      this.by = done.by === this.me ? '' : done.by;
    } else if (newer !== undefined) {
      this.outcome = 'asked-again';
    } else {
      this.outcome = this.isMine(device) || role === 'owner' || role === 'admin' ? 'gone' : 'not-allowed';
    }
  }

  // Afterwards

  /** The request that takes the place of this one, or the next that this account can see to. */
  private next(): TeamWaitingDevice | null {
    const { device, open } = this;
    const content = open?.team.content ?? null;
    if (content === null || device === null) {
      return null;
    }
    const others = this.waiting().filter((one: TeamWaitingDevice): boolean =>
      one.requestId !== device.requestId && !teamNeedsLead(content, one, this.me)).sort(newestFirst);
    return others.find((waitingDevice: TeamWaitingDevice): boolean =>
      this.outcome === 'asked-again' && waitingDevice.accountId === device.accountId && waitingDevice.kind === device.kind) ?? others[0] ?? null;
  }

  /** Another phone of the user's, or this one when there is none and the new device is a phone. */
  private phoneBefore(device: TeamWaitingDevice): TeamDeviceEntry | null {
    const team = this.find(this.teamId)?.team;
    if (team === undefined || !this.isMine(device)) {
      return null;
    }
    const phones = (team.content?.devices ?? []).filter((deviceValue: TeamDeviceEntry): boolean =>
      deviceValue.kind === 'phone' && deviceValue.standing === 'active' && deviceValue.fingerprint !== device.fingerprint);
    return phones.find((device: TeamDeviceEntry): boolean => device.id !== team.deviceId) ??
      (device.kind === 'phone' && phones.length > 0 ? phones[0] : null);
  }

  private goToNext(): void {
    const next = this.next();
    if (next === null) {
      this.stage.close();
    } else if (this.outcome === 'asked-again') {
      this.compareWith(next);
    } else {
      this.goOnWith(next);
      this.begin();
    }
  }

  private finish(): void {
    if (this.oldPhone !== null) {
      this.asksForOld = true;
    } else {
      this.stage.close();
    }
  }

  private revokeOldPhone(): void {
    const { oldPhone, open } = this;
    if (open !== null && oldPhone !== null) {
      void this.revoke({ open, device: oldPhone });
    }
  }

  private copyDetails(): void {
    const pause = this.open?.team.pauses.get('');
    if (pause !== undefined) {
      this.host.copy(teamPauseDetails(this.teamId, pause));
    }
  }

  // The steps

  protected step(): TeamStepView | null {
    const open = this.find(this.teamId);
    const revoked = this.revokedStep();
    if (revoked !== null) {
      return revoked;
    }
    if (this.asksForOld && this.oldPhone !== null) {
      return this.askForOldPhone(this.oldPhone);
    }
    if (this.outcome !== null) {
      return this.over(this.outcome);
    }
    if (this.page === 'lookup') {
      return this.lookingUp();
    }
    if (this.teamId.length > 0 && open?.team.approval !== 'approved') {
      // The home of the team says why nobody can be let in from here.
      return null;
    }
    if (this.page === 'scan' || open === null) {
      return this.scanning();
    }
    if (open.team.connection === 'signed-out' || this.obstacle?.reason === 'sign-in') {
      return this.signInStep();
    }
    return this.page === 'choose' || this.device === null ? this.choosing(open.team) :
      this.deviceStep(open.team, this.device);
  }

  private scanning(): TeamStepView {
    const { isBusy, noScan } = this;
    const canScan = noScan !== 'not-possible';
    return teamStep({
      id: 'scan', mark: 'linking', title: this.say('scanNew'),
      text: this.say('scanNewHow', { team: this.teamName() }),
      notes: noScan === 'read' ? [] : [this.say(canScan ? 'noCamera' : 'cannotScan')],
      buttons: [
        ...(canScan ? [teamStepButton('scan', this.say('scan'), 'primary', isBusy)] : []),
        teamStepButton('use-digits', this.say('useDigits'), canScan ? 'subtle' : 'primary', isBusy),
      ],
      hasBack: true,
    });
  }

  private lookingUp(): TeamStepView {
    const { obstacle } = this;
    if (obstacle?.reason === 'sign-in') {
      return this.signInStep();
    }
    if (obstacle === null || this.isBusy) {
      return teamStep({
        id: 'lookup', mark: 'linking', title: this.say('lookingUp'), notes: this.awayNotes(null),
        buttons: [this.notNow()],
      });
    }
    const [title, text] = this.trouble(obstacle, this.teamName());
    const { actionTryAgain } = yuyuInstanceCopy(this.host.language());
    return teamStep({
      id: 'lookup', mark: 'cut', title, text,
      buttons: [teamStepButton('look-up', actionTryAgain, 'primary'), this.notNow()],
    });
  }

  /** Which of the user's own it is. As long as none has asked, it says how to. */
  private choosing(team: TeamSnapshot): TeamStepView {
    const own = this.own();
    const now = this.host.now();
    const language = this.host.language();
    return teamStep({
      id: 'choose', mark: own.length === 0 ? 'linking' : 'still', title: this.words.waitingDevices,
      text: own.length === 0 ? this.say('scanNewHow', { team: this.teamName() }) : '',
      rows: own.map((device: TeamWaitingDevice): TeamStepRow => ({
        id: device.requestId, icon: device.kind, personId: '', person: '',
        title: teamDeviceText(device, this.me, true, language),
        detail: [
          teamAskedText(device, true, now, language), device.fingerprint.split(' ').slice(0, 2).join(' '),
        ].join(' · '),
        act: 'pick', button: '',
      })),
      notes: this.awayNotes(team), buttons: [this.notNow()], hasBack: this.host.canScan(),
    });
  }

  private deviceStep(team: TeamSnapshot, device: TeamWaitingDevice): TeamStepView {
    const check = this.scanned === null ? this.check() : null;
    if (check?.step === 'started') {
      return this.awaiting(team, device, check);
    }
    if (check !== null) {
      return this.entering(team, device, check);
    }
    if (this.scanned === null && team.content !== null && teamNeedsLead(team.content, device, this.me)) {
      return this.over('needs-lead');
    }
    return this.asking(team, device);
  }

  /** Whether it should come in at all. */
  private asking(team: TeamSnapshot, device: TeamWaitingDevice): TeamStepView {
    const isMine = this.isMine(device);
    const isByCode = this.scanned !== null;
    const isHeld = this.isHeld(team) || this.isProjectPaused(team);
    const person = this.personOf(device);
    const kind = this.say(device.kind);
    const fills = { device: isMine ? kind : this.deviceOf(device), person, team: this.teamName() };
    const text: TeamStepWord = isByCode ? 'joinsAsYou' : isMine ? 'joinsAsYouByDigits' : 'theyJoin';
    const isNoted = device.isReturning && !isMine && !this.news.includes('areReturning');
    const hints = [
      ...(isNoted ? [this.say('areReturning', fills)] : []),
      ...(device.invite === 'app' ? [this.say('quickerThere')] : []),
    ];
    return teamStep({
      id: `device ${device.requestId}`, mark: 'linking', peer: device.kind,
      title: this.say(isMine ? 'approveThisAsk' : 'approveThatAsk', fills), text: this.say(text, fills),
      facts: this.factsOf(device), remark: hints.join('\n'),
      notes: [...this.notes(team), ...(isMine || isHeld ? [] : [this.say('startOnCall')])],
      buttons: [
        isByCode ? this.approveButton(this.say('approve'), isHeld) :
          teamStepButton('start', this.say('startCheck'), 'primary', this.isBusy || isHeld),
        teamStepButton(
          'decline', this.say(isMine ? 'notMine' : 'decline'), 'subtle', this.isBusy || this.isHeld(team)),
      ],
      hasBack: true,
    });
  }

  /** The other device has to show its digits first. */
  private awaiting(team: TeamSnapshot, device: TeamWaitingDevice, check: TeamCheck): TeamStepView {
    const isMine = this.isMine(device);
    const now = this.host.now();
    const language = this.host.language();
    const left = check.expiresAt === 0 ? '' : this.say('sentence', { text: teamMinutesLeft(check.expiresAt, now, language) });
    const fills = { device: this.say(device.kind), left, person: this.personOf(device), team: this.teamName() };
    return teamStep({
      id: 'await', mark: 'linking', peer: device.kind, title: this.say(isMine ? 'awaitOwn' : 'awaitThem', fills),
      text: this.say(isMine ? 'awaitOwnHow' : 'awaitThemHow', fills).trim(),
      call: check.expiresAt === 0 ? '' : this.timeCall(check.expiresAt - now), notes: this.notes(team), buttons: [this.notNow()],
    });
  }

  private entering(team: TeamSnapshot, device: TeamWaitingDevice, check: TeamCheck): TeamStepView {
    const isMine = this.isMine(device);
    const now = this.host.now();
    const { active, groups } = this.entry();
    const results = this.entry().results(check.digits);
    const wrong = results.indexOf('wrong');
    const isAll = results.every((result: TeamGroupResult): boolean => result === 'right');
    const isLate = check.expiresAt - now <= LITTLE_MS;
    const timeLeft = isLate ? teamCheckTimeLeft(check.expiresAt, now, this.host.language()) : '';
    const fills = { device: this.say(device.kind), group: String(wrong + 1), person: this.personOf(device) };
    const hint = wrong >= 0 ? this.say(isMine ? 'groupDiffersOwn' : 'groupDiffers', fills) :
      isAll ? this.say('allMatch') : isLate ? timeLeft : this.say('matchMovesOn');
    const isShort = isMine || widthOf(device.name) > WIDEST_NAME;
    const approve = isShort ? this.say('approveThis', fills) :
      this.say('approveThat', { device: this.deviceOf(device) });
    return teamStep({
      id: 'enter', mark: 'none', peer: device.kind, title: this.say(isMine ? 'typeOwn' : 'typeTheirs', fills),
      text: this.say(isMine ? 'typeOwnHow' : 'typeTheirsHow'),
      entry: {
        groups: [...groups], active, results, hint, isHintWrong: wrong >= 0,
        timeLeft: hint === timeLeft ? '' : timeLeft, isOff: this.isBusy,
      },
      facts: this.news.includes('projectChanged') ? this.projectFacts(device) : [],
      call: wrong >= 0 || isAll ? hint : this.timeCall(check.expiresAt - now), notes: this.notes(team),
      buttons: [
        this.approveButton(approve, !isAll || this.isHeld(team) || this.isProjectPaused(team)),
        teamStepButton('differ', this.say('reallyDiffer'), 'text', this.isBusy),
      ],
      hasBack: true,
    });
  }

  private over(end: End): TeamStepView {
    const { device, elsewhere } = this;
    const [mark, title, text] = ENDS[end];
    const isMine = device !== null && this.isMine(device);
    const kind = device?.kind ?? 'phone';
    const person = device === null ? '' : this.personOf(device);
    const by = this.actorOf(this.by);
    const lead = end === 'needs-lead' ? this.leadOf(device) : '';
    const other = elsewhere === null ? null : this.find(elsewhere.teamId);
    const team = other === null ? this.teamName() : teamTitle(other.team, this.host.language());
    const fills = {
      device: end === 'needs-lead' && device !== null ? this.deviceOf(device) : this.say(kind), team,
      person: lead.length > 0 ? lead : person, who: device === null ? '' : this.ownerOrDevice(device),
    };
    const words: Partial<Record<End, TeamStepWord>> = {
      approved: this.scanned !== null ? 'approvedByCode' : isMine ? 'approvedOwn' : 'approvedTheirs',
      mismatch: isMine ? 'differOwn' : 'differTheirs', 'timed-out': isMine ? 'lateOwn' : 'lateTheirs',
    };
    const said = words[end] ?? text;
    return teamStep({
      id: `over ${end}`, mark, peer: kind, text: said === '' ? '' : this.say(said, fills),
      title: end === 'approved-already' && by.length > 0 ? this.wasFaster(by) :
        end === 'checked-elsewhere' ? this.whoChecks(by, person, isMine) : this.say(title, fills),
      facts: end === 'needs-lead' && device !== null ? this.factsOf(device) : [],
      buttons: this.outcomeButtons(end, isMine, person, team),
      below: end === 'timed-out' && !isMine ? this.reminded(device?.requestId ?? '') : '',
      hasBack: ['not-a-code', 'old-code', 'not-yours', 'another-team'].includes(end),
    });
  }

  private outcomeButtons(end: End, isMine: boolean, person: string, team: string): TeamStepButton[] {
    const done = teamStepButton('close', this.say('done'), 'primary');
    const canScan = this.open !== null && this.host.canScan();
    switch (end) {
      case 'approved': {
        const hasNext = this.oldPhone === null && this.next() !== null;
        return [
          teamStepButton('finish', this.say('done'), 'primary'),
          ...(hasNext ? [teamStepButton('next', this.say('nextDevice'))] : []),
        ];
      }
      case 'timed-out':
        return isMine ? [done] : [
          teamStepButton('remind', this.say('remind', { person }), 'primary', false, '', 'external'),
          teamStepButton('close', this.say('done')),
        ];
      case 'asked-again':
        return [teamStepButton('next', this.say('openNewRequest'), 'primary'), this.notNow()];
      case 'approved-already':
      case 'gone':
      case 'known-code':
      case 'mismatch':
        return [done];
      case 'answered-code':
        return canScan ? [teamStepButton('scan', this.say('scan'), 'primary'), this.notNow()] : [this.gotIt()];
      case 'not-a-code':
      case 'old-code':
        return canScan ? [teamStepButton('scan', this.say('scanAgain'), 'primary')] : [this.gotIt()];
      case 'not-yours':
        return this.device === null ? [this.gotIt()] :
          [teamStepButton('pick', this.say('checkDigits'), 'primary', false, this.device.requestId)];
      case 'another-team':
        return [teamStepButton('change-team', this.say('switchTo', { team }), 'primary')];
      case 'differs':
        return [
          teamStepButton('copy', yuyuInstanceCopy(this.host.language()).actionCopyDetails, 'primary'),
          teamStepButton('close', this.say('done')),
        ];
      default:
        return [this.gotIt()];
    }
  }

  private askForOldPhone(phone: TeamDeviceEntry): TeamStepView {
    const team = this.open?.team;
    const isThis = phone.id === team?.deviceId;
    const day = teamDay(phone.approvedAt * 1000, this.host.now(), this.host.language());
    const name = isThis ? this.words.thisPhone : phone.model.length > 0 ? phone.model : this.words.phone;
    return teamStep({
      id: 'old', mark: 'still', title: this.say('oldPhoneTitle'),
      text: this.say('oldPhone', { team: this.teamName() }),
      facts: [teamStepFact(name, this.say('approvedOn', { day }), { icon: 'phone' })],
      notes: team === undefined ? [] :
        [...this.awayNotes(team), ...this.heldNotes(team), ...this.obstacleNotes(team)],
      buttons: [
        this.revokeButton(this.say(isThis ? 'revokeThisPhone' : 'revokeOldPhone'),
          team === undefined || this.isHeld(team)),
        teamStepButton('close', this.say('stillInUse')),
      ],
    });
  }

  // What they are made of

  private teamName(): string {
    const open = this.open ?? openTeamOf(this.host.desk()?.state() ?? null);
    return open === null ? this.say('yourTeam') : teamTitle(open.team, this.host.language());
  }

  private approveButton(label: string, isOff: boolean): TeamStepButton {
    const { actionTryAgain } = yuyuInstanceCopy(this.host.language());
    return teamStepButton('approve', this.isBusy ? this.say('approving') :
      this.obstacle?.reason === 'overtaken' ? actionTryAgain : label, 'primary', this.isBusy || isOff);
  }

  /** What the user has to know before they go on. */
  private notes(team: TeamSnapshot): string[] {
    const person = this.device === null ? '' : this.personOf(this.device);
    return [...new Set([
      ...this.awayNotes(team), ...this.heldNotes(team),
      ...(this.isProjectPaused(team) ? [this.words.projectPausedTitle] : []),
      ...this.news.map((word: TeamStepWord): string => this.say(word, { person })),
      ...this.obstacleNotes(team, 'updatingApprove', this.teamName()),
    ])];
  }

  /** Whether nobody can get into the project that comes with the device, while the rest of the team goes on. */
  private isProjectPaused(team: TeamSnapshot): boolean {
    return !this.isHeld(team) && team.pauses.has(this.device?.projectId ?? '');
  }

  /** Within a sentence. */
  private personOf(waitingDevice: TeamWaitingDevice): string {
    return waitingDevice.name.length > 0 ? waitingDevice.name : this.words.theNewMember;
  }

  private deviceOf(device: TeamWaitingDevice): string {
    return teamDeviceText(device, this.me, false, this.host.language());
  }

  /** Whoever has asked once more, and for the user's own the device. */
  private ownerOrDevice(device: TeamWaitingDevice): string {
    return this.isMine(device) ? teamDeviceText(device, this.me, true, this.host.language()) :
      startOfSentence(this.personOf(device));
  }

  /** Somebody else who has to do with it, or '' for the user. */
  private actorOf(accountId: string): string {
    const content = this.open?.team.content ?? null;
    return accountId.length === 0 || content === null ? '' :
      startOfSentence(teamActorName(content, accountId, this.host.language(), this.host.server().isHosted));
  }

  private wasFaster(person: string): string {
    return this.words.overviewWasFaster.replace('{person}', person);
  }

  private whoChecks(by: string, person: string, isMine: boolean): string {
    return by.length > 0 ? this.say('theyCheck', { who: by, person }) :
      isMine ? this.say('youCheckIt') : this.say('youCheckWith', { person });
  }

  /** Whoever can let a device into the project that comes with it. */
  private leadOf(device: TeamWaitingDevice | null): string {
    const content = this.open?.team.content ?? null;
    const people = content?.projects.find((project: TeamProject): boolean => project.id === device?.projectId)?.people ?? [];
    const leads = people.filter((person: TeamProjectPerson): boolean => person.isLead);
    const inviterId = this.by.length > 0 ? this.by : device?.inviterId ?? '';
    const isInviter = leads.length === 0 || leads.some((person: TeamProjectPerson): boolean =>
      person.accountId === inviterId);
    const id = isInviter ? inviterId : leads[0].accountId;
    return id === this.me ? this.say('itsLead') : content?.names[id] ?? this.say('itsLead');
  }

  private factsOf(device: TeamWaitingDevice): TeamStepFact[] {
    const { askedAt, fingerprint, invite, kind } = device;
    const content = this.open?.team.content ?? null;
    const language = this.host.language();
    const isMine = this.isMine(device);
    const facts = [teamStepFact(this.say('kind'), kind === 'phone' ? this.words.phone : this.words.computer)];
    if (isMine || invite === '') {
      const person = content === null ? device.name : teamPersonName(content, device.accountId, language, this.host.server().isHosted);
      facts.push(teamStepFact(this.say('account'),
        isMine ? this.say('accountIsYou', { person, you: this.words.you }) : person));
    } else {
      const how: TeamStepWord = invite === 'app' ? 'appLink' : invite === 'open' ? 'openInvite' : 'webLink';
      facts.push(teamStepFact(this.say('joinedWith'), this.say(how)));
    }
    const note = this.scanned !== null ? this.say('sameByCode') : '';
    return [
      ...facts, ...this.projectFacts(device), teamStepFact(this.say('requestedAt'), this.timeOf(askedAt)),
      teamStepFact(this.words.fingerprint, '', { fingerprint, note }),
    ];
  }

  /** The project that comes with an invitation, as far as this account may know. */
  private projectFacts(waitingDevice: TeamWaitingDevice): TeamStepFact[] {
    const project = this.open?.team.content?.projects.find((project: TeamProject): boolean => project.id === waitingDevice.projectId);
    return project === undefined ? [] :
      [teamStepFact(this.say('invitedProject'), teamProjectName(project, this.host.language()))];
  }

  /** `Today 9:31`, or `Dec 18 9:31`. */
  private timeOf(at: number): string {
    const language = this.host.language();
    const now = this.host.now();
    const time = teamTime(at);
    const day = teamDay(at, now, language);
    return day === teamDay(now, now, language) ? this.say('today', { time }) : `${day} ${time}`;
  }
}
