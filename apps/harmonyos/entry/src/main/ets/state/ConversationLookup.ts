import type { ConversationSearch } from './LiveSessions';
import { conversationQueryReady } from './SearchCatalog';

// Queries can finish out of order, including after leaving Search or changing computers.
export class ConversationLookup {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private revision: number = 0;

  cancel(): void {
    clearTimeout(this.timer);
    this.revision++;
  }

  run(query: string, hosts: string[], read: (id: string, query: string) => Promise<ConversationSearch>,
    answer: (id: string, result: ConversationSearch | null) => void): void {
    this.cancel();
    if (!conversationQueryReady(query) || !hosts.length) return;
    const revision = this.revision;
    this.timer = setTimeout(() => {
      for (const id of hosts) {
        read(id, query).then((result: ConversationSearch) => {
          if (revision === this.revision) answer(id, result);
        }, () => {
          if (revision === this.revision) answer(id, null);
        });
      }
    }, 120);
  }
}
