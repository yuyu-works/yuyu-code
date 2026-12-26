import type { DataLaneRoute } from './ClientDataLane';

interface Attempt {
  state: 'trying' | 'through' | 'failed';
  since: number;
  tries: number;
  broke: boolean;
}

interface Step {
  start: DataLaneRoute[];
  use?: DataLaneRoute;
  ask: boolean;
  again?: number;
  over: boolean;
}

const HEAD_START = 300;
const DIRECT_FIRST = 1500;
const PUNCH_FIRST = 3000;

// All times are milliseconds since this opening started. A prior failure only removes
// the wait for a punch, never the punch itself.
export class ViewerRace {
  private readonly ways: DataLaneRoute[];
  private readonly last?: DataLaneRoute;
  private readonly first?: DataLaneRoute;
  private readonly failedHere: boolean;
  private readonly attempts = new Map<DataLaneRoute, Attempt>();
  asking = false;

  constructor(ways: DataLaneRoute[], relayed: boolean, failedHere: boolean, last?: DataLaneRoute) {
    this.ways = ways;
    this.failedHere = failedHere;
    this.last = last;
    const first = last ?? 'direct';
    if (ways.includes(first) && !(relayed && first === 'direct')) this.first = first;
  }

  through(way: DataLaneRoute, now: number): void {
    const attempt = this.attempts.get(way);
    if (attempt) {
      attempt.state = 'through';
      attempt.since = now;
    }
  }

  failed(way: DataLaneRoute, now: number, broke = false): void {
    const attempt = this.attempts.get(way);
    if (attempt) {
      attempt.state = 'failed';
      attempt.since = now;
      attempt.broke = broke;
    }
  }

  late(now: number): boolean {
    const punch = this.attempts.get('p2p');
    return punch?.state === 'trying' && now >= punch.since + PUNCH_FIRST;
  }

  private retry(way: DataLaneRoute, attempt: Attempt): number | undefined {
    if (attempt.state !== 'failed') return undefined;
    if (way === 'p2p' && this.asking) return attempt.since + 10000;
    if (way === 'rdRelay' && attempt.broke && attempt.since < 20000) {
      return attempt.since + 1000 * Math.pow(2, attempt.tries - 1);
    }
    return undefined;
  }

  step(now: number): Step {
    const step: Step = { start: [], ask: false, over: true };
    const first = this.first && this.attempts.get(this.first);
    const alone = this.first && (!first || first.state === 'through' ||
      (first.state === 'trying' && now < first.since + HEAD_START));
    const wake = (at: number): void => {
      if (at > now && (step.again === undefined || at < step.again)) step.again = at;
    };
    for (const way of this.ways) {
      let attempt = this.attempts.get(way);
      const retry = attempt && this.retry(way, attempt);
      if (!attempt ? !alone || way === this.first : retry !== undefined && retry <= now) {
        step.start.push(way);
        attempt = { state: 'trying', tries: (attempt?.tries ?? 0) + 1, since: now, broke: false };
        this.attempts.set(way, attempt);
      }
      if (attempt?.state !== 'failed' || retry !== undefined) step.over = false;
      if (retry !== undefined) wake(retry);
      if (attempt?.state !== 'trying') continue;
      if (way === this.first) wake(attempt.since + HEAD_START);
      if (way === this.first && way === 'direct') wake(attempt.since + DIRECT_FIRST);
      if (way === 'p2p') wake(attempt.since + PUNCH_FIRST);
    }
    const direct = this.attempts.get('direct');
    const punch = this.attempts.get('p2p');
    const relay = this.attempts.get('ownRelay');
    const node = this.attempts.get('rdRelay');
    if (direct?.state === 'through') step.use = 'direct';
    else if (this.first === 'direct' && direct?.state === 'trying' && now < direct.since + DIRECT_FIRST) return step;
    else if (punch?.state === 'through') step.use = 'p2p';
    else {
      const wait = punch ? !this.failedHere && punch.state === 'trying' && !this.late(now) : this.ways.includes('p2p');
      step.ask = !wait && this.attempts.size === this.ways.length && (!relay || relay.state === 'failed');
      if (relay?.state === 'through' && (!wait || this.last === 'ownRelay')) step.use = 'ownRelay';
      else if (node?.state === 'through' && (!wait || this.last === 'rdRelay')) step.use = 'rdRelay';
    }
    return step;
  }
}
