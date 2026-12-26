import type { DataLaneRoute, ClientDataLane, DataLaneOptions } from './ClientDataLane';
import { CancelController } from '../transport/Transport';
import type { CancelSignal } from '../transport/Transport';
import type { ViewerTrace } from './ViewerTrace';
import { ViewerRace } from './ViewerRace';

// Keep transport losses and stream timeouts distinct from a node declining its own route.
export class ViewerPathLost extends Error {
  readonly problem: Error;

  constructor(problem: Error) {
    super('Desktop path lost during setup');
    this.problem = problem;
  }
}

interface Running {
  cancel: CancelController;
  lane?: ClientDataLane;
  ended?: Error;
}

export interface ViewerAttempt {
  way: DataLaneRoute;
  trace?: ViewerTrace;
  signal: CancelSignal;
  retry: boolean;
  ended(error: Error, refused: boolean): void;
  turn(): Promise<void>;
  asking(active: boolean): void;
}

// One driver per desktop. Every pending dial, including a consent prompt, is cancelled
// independently. A completed lane can still die while waiting for a preferred way.
export function raceViewer(options: DataLaneOptions, ways: DataLaneRoute[],
  open: (attempt: ViewerAttempt) => Promise<ClientDataLane>, failure: (lost?: ViewerPathLost) => Error,
  cancelled: () => Error, recoverable: (error: Error, way: DataLaneRoute, connected: boolean) => boolean,
  retryNode: (error: Error) => boolean,
  attach?: (lane: ClientDataLane) => Promise<void>): Promise<ClientDataLane> {
  const clock = options.now ?? Date.now;
  const started = clock();
  const now = (): number => clock() - started;
  const race = new ViewerRace(ways, options.relayed === true, options.punchFailed === true, options.lastRoute);
  const running = new Map<DataLaneRoute, Running>();
  const tried = new Set<DataLaneRoute>();
  let release = (): void => {};
  const turn = new Promise<void>(resolve => { release = resolve; });
  return new Promise<ClientDataLane>((resolve, reject) => {
    let done = false;
    let taken: Running | undefined;
    let opening: Running | undefined;
    let lost: ViewerPathLost | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = (): void => {};
    const finish = (error?: Error, winner?: Running): void => {
      if (done) return;
      done = true;
      taken = winner;
      clearTimeout(timer);
      unsubscribe();
      for (const path of running.values()) {
        if (path === winner) continue;
        path.cancel.abort();
        path.lane?.close();
      }
      running.clear();
      release();
      if (winner?.lane) {
        const lane = winner.lane;
        if (race.late(now())) options.notePunch?.(false);
        unsubscribe = options.signal?.onCancel(() => {
          winner.cancel.abort();
          lane.close(cancelled());
        }) ?? (() => {});
        options.trace?.mark('picked');
        options.selected?.(lane.route);
        if (options.signal?.aborted || lane.closed) {
          lane.close();
          reject(cancelled());
        } else resolve(lane);
      } else reject(error ?? failure());
    };
    const failed = (way: DataLaneRoute, path: Running, error: Error): void => {
      if (done || running.get(way) !== path) return;
      running.delete(way);
      path.cancel.abort();
      path.lane?.close();
      if (way === 'p2p') options.notePunch?.(false);
      race.failed(way, now(), way === 'rdRelay' && retryNode(error));
      advance();
    };
    const use = (way: DataLaneRoute): void => {
      const path = running.get(way);
      if (opening || !path?.lane) return;
      if (!attach) { finish(undefined, path); return; }
      opening = path;
      void attach(path.lane).then(() => {
        if (done) return;
        if (path.ended) finish(path.ended);
        else finish(undefined, path);
      }, (error: Error) => {
        if (done) return;
        opening = undefined;
        if (error instanceof ViewerPathLost) {
          lost = error;
          options.trace?.failed(way, 'lost');
          failed(way, path, error.problem);
        } else if (way === 'rdRelay' && recoverable(error, way, true)) {
          failed(way, path, error);
        } else finish(error);
      });
    };
    const start = (way: DataLaneRoute): void => {
      const path: Running = { cancel: new CancelController() };
      running.set(way, path);
      options.trace?.mark(way);
      const retry = tried.has(way);
      tried.add(way);
      const attempt: ViewerAttempt = {
        way, signal: path.cancel.signal, retry, trace: options.trace,
        turn: () => turn,
        asking: active => {
          race.asking = active;
          advance();
        },
        ended: (error, refused) => {
          if (taken === path) {
            unsubscribe();
            options.onEnded?.(error);
          } else if (!done && running.get(way) === path) {
            path.ended = error;
            // While opening, the stream reader may have a more specific reason.
            if (opening === path) return;
            if (refused) { finish(error); return; }
            // A node can refuse its own route even before it gets a turn.
            if (way === 'rdRelay') recoverable(error, way, true);
            if (path.lane) failed(way, path, error);
          }
        },
      };
      void open(attempt).then(lane => {
        if (done || running.get(way) !== path) { lane.close(); return; }
        if (lane.closed) { failed(way, path, path.ended ?? failure()); return; }
        options.trace?.mark('welcome');
        path.lane = lane;
        if (way === 'p2p') options.notePunch?.(true);
        race.through(way, now());
        advance();
      }, (error: Error) => {
        if (path.cancel.signal.aborted) return;
        if (recoverable(error, way, false)) failed(way, path, error);
        else finish(error);
      });
    };
    const advance = (): void => {
      if (done) return;
      clearTimeout(timer);
      const step = race.step(now());
      for (const way of step.start) {
        if (done) return;
        start(way);
      }
      if (step.ask) release();
      if (step.use) use(step.use);
      if (step.over) finish(failure(lost));
      else if (!done && step.again !== undefined) timer = setTimeout(advance, Math.max(0, step.again - now()));
    };
    unsubscribe = options.signal?.onCancel(() => finish(cancelled())) ?? (() => {});
    advance();
  });
}
