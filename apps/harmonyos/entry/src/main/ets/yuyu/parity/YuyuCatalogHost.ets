import { isUnknownMethodError } from '@yuyu/kit';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';

type Load = 'loading' | 'ready' | 'failed' | 'unsupported';

export function catalogFailure(error: Error): Load {
  const unavailable = error instanceof HostCallError ?
    error.code === 'unknown_method' || error.code === 'method_not_found' :
    error instanceof Error && (isUnknownMethodError(error.message) || error.message.includes('method_not_found') ||
      error.message === 'projects_unsupported');
  return unavailable ? 'unsupported' : 'failed';
}

// Each list has its own lifetime. Refreshing artifacts must not invalidate a simultaneous task read.
export class CatalogHost {
  readonly id: string;
  private store: AppStore;
  private stamp: string;
  private requests: Map<string, number> = new Map();
  private serial: number = 0;

  constructor(store: AppStore, id: string) {
    this.id = id;
    this.store = store;
    this.stamp = this.identity();
  }

  private identity(): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.store.hostConnectionGeneration(this.id), this.store.hostOnline(this.id)]);
  }

  current(): boolean {
    return this.stamp === this.identity();
  }

  close(): void {
    this.requests.clear();
  }

  cancel(list: string): void {
    this.requests.delete(list);
  }

  async read<T>(list: string, read: () => Promise<T>, done: (state: Load, value?: T) => void): Promise<void> {
    const request = ++this.serial;
    this.requests.set(list, request);
    let value: T | undefined = undefined;
    let state: Load = 'ready';
    try {
      value = await read();
    } catch (error) {
      state = catalogFailure(error as Error);
    }
    if (this.requests.get(list) !== request || !this.current()) return;
    this.requests.delete(list);
    done(state, value);
  }

  artifacts(force: boolean, done: (state: Load) => void): void {
    const id = this.id;
    const store = this.store;
    if (store.artifactLoading.includes(id)) return;
    if (!force && store.artifactFailures.includes(id)) {
      done('failed');
      return;
    }
    if (!force && store.artifacts.some(a => a.hostId === id)) return;
    done('loading');
    void this.read('artifacts', () => store.refreshArtifacts(id), state => {
      done(store.artifactFailures.includes(id) ? 'failed' : state);
    });
  }
}
