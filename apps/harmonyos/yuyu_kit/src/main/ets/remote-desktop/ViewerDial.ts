import type { DataLaneRoute, ClientDataLane, DataLaneOptions } from './ClientDataLane';
import { CancelController } from '../transport/Transport';
import type { CancelSignal } from '../transport/Transport';
import type { ViewerTrace } from './ViewerTrace';
import { ViewerRace } from './ViewerRace';

interface Running {
  cancel: CancelController;
  lane?: ClientDataLane;
}

export interface ViewerAttempt {
  way: DataLaneRoute;
  trace?: ViewerTrace;
  signal: CancelSignal;
  retry: boolean;
  ended(error: Error): void;
  turn(): Promise<void>;
  asking(active: boolean): void;
}

// One driver per desktop. Every pending dial, including a consent prompt, is cancelled
// independently. A completed lane can still die while waiting for a preferred way.
export function raceViewer(options: DataLaneOptions, ways: DataLaneRoute[],
  open: (attempt: ViewerAttempt) => Promise<ClientDataLane>, failure: () => Error,
  cancelled: () => Error, recoverable: (error: Error) => boolean, retryNode: (error: Error) => boolean): Promise<ClientDataLane> {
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
    const start = (way: DataLaneRoute): void => {
      const path: Running = { cancel: new CancelController() };
      running.set(way, path);
      options.trace?.mark(way);
      const retry = tried.has(way);
      tried.add(way);
      const failed = (error: Error): void => {
        if (done || running.get(way) !== path) return;
        running.delete(way);
        path.cancel.abort();
        if (way === 'p2p') options.notePunch?.(false);
        race.failed(way, now(), way === 'rdRelay' && retryNode(error));
        advance();
      };
      const attempt: ViewerAttempt = {
        way, signal: path.cancel.signal, retry, trace: options.trace,
        turn: () => turn,
        asking: active => {
          race.asking = active;
          advance();
        },
        ended: error => {
          if (taken === path) {
            unsubscribe();
            options.onEnded?.(error);
          } else if (path.lane) failed(error);
        },
      };
      void open(attempt).then(lane => {
        if (done || running.get(way) !== path) { lane.close(); return; }
        if (lane.closed) { failed(failure()); return; }
        options.trace?.mark('welcome');
        path.lane = lane;
        if (way === 'p2p') options.notePunch?.(true);
        race.through(way, now());
        advance();
      }, (error: Error) => {
        if (path.cancel.signal.aborted) return;
        if (recoverable(error)) failed(error);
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
      if (step.use) finish(undefined, running.get(step.use));
      else if (step.over) finish(failure());
      else if (!done && step.again !== undefined) timer = setTimeout(advance, Math.max(0, step.again - now()));
    };
    unsubscribe = options.signal?.onCancel(() => finish(cancelled())) ?? (() => {});
    advance();
  });
}
