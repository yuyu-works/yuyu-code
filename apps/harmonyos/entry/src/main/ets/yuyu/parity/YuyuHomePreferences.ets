import type { BotChatOrder } from '@yuyu/kit';
import type { AppStore } from '../../state/AppStore';
import { accountSession } from '../../state/AccountState';
import { botChatOrdersRevision, hostOf, importHomeFolds, isHoldingBotChatOrders, readBotChatOrders, readModes, saveBotChatOrders, saveModes, sectionKey, validMode } from './YuyuHomeModeStore';
import { loadStoredNumberPref } from '../../state/AppearancePrefs';
import { HOME_LIST_MAX_KEY, HOME_LIST_SHORT_KEY } from './YuyuHomeCountRows';
import { homeSelection, homeView } from './YuyuHomeModel';
import type { HomeInput, HomeMode } from './YuyuHomeModel';

export class HomeModes {
  private owner: string = '';
  private hosts: Set<string> = new Set();
  private modes: Record<string, HomeMode> = {};
  // Session-only "show all" expansion per Bot/project; never persisted across launches.
  private expandedAll: Set<string> = new Set();
  // Device-local manual chat orders keyed by hostId/botId.
  private chatOrders: Record<string, BotChatOrder> = {};
  private ordersRevision: number = -1;
  private demoOnly: boolean = false;
  private temporary: boolean = false;
  private checkedFolds: boolean = false;

  private accepts(key: string): boolean {
    return sectionKey(key) || this.hosts.has(hostOf(key));
  }

  private save(): void {
    if (!this.temporary) saveModes(this.owner, this.modes);
  }

  sync(store: AppStore): boolean {
    const owner = store.workflowOwner();
    const ids = new Set<string>(store.hosts.map(h => h.id));
    const account = accountSession.state;
    const demoOnly = store.demoOnly === true;
    const temporary = demoOnly || account.status === 'loading' || account.status === 'signingIn' ||
      (account.status === 'signedOut' && account.error === 'storage');
    const ownerChanged = this.owner !== owner;
    const changed = ownerChanged || temporary !== this.temporary;
    const rev = botChatOrdersRevision();
    let reset = changed;
    this.temporary = temporary;
    this.hosts = ids;
    if (changed) {
      this.owner = owner;
      this.modes = temporary ? {} : readModes(owner);
      this.expandedAll.clear();
    }
    if (demoOnly !== this.demoOnly || ownerChanged || (!demoOnly && !temporary && rev !== this.ordersRevision) ||
      (!demoOnly && this.ordersRevision < 0)) {
      this.demoOnly = demoOnly;
      this.chatOrders = demoOnly ? {} : readBotChatOrders(owner, !temporary);
      this.ordersRevision = botChatOrdersRevision();
      reset = true;
    }
    if (store.sessionCardHostsReady) {
      if (!temporary && !this.checkedFolds) {
        this.checkedFolds = true;
        if (importHomeFolds(store, this.modes)) reset = true;
      }
      const kept: Record<string, HomeMode> = {};
      let removed = false;
      for (const key of Object.keys(this.modes)) {
        if (this.accepts(key)) kept[key] = this.modes[key];
        else removed = true;
      }
      let allRemoved = false;
      this.expandedAll.forEach((key: string): void => {
        if (!this.accepts(key)) {
          this.expandedAll.delete(key);
          allRemoved = true;
        }
      });
      // Only prune by removed computers when owning these orders (never wipe signed-in orders while signed out).
      const holdingSignedIn = isHoldingBotChatOrders(this.owner);
      const keptOrders: Record<string, BotChatOrder> = {};
      let orderRemoved = false;
      if (!holdingSignedIn) {
        for (const key of Object.keys(this.chatOrders)) {
          const slash = key.indexOf('/');
          const hostId = slash > 0 ? key.substring(0, slash) : '';
          if (!this.hosts.has(hostId)) orderRemoved = true;
          else keptOrders[key] = this.chatOrders[key];
        }
      }
      if (orderRemoved) {
        this.chatOrders = keptOrders;
        if (!this.temporary) {
          saveBotChatOrders(this.owner, this.chatOrders);
          this.ordersRevision = botChatOrdersRevision();
        }
      }
      if (removed) {
        this.modes = kept;
        this.save();
        reset = true;
      } else if (allRemoved || orderRemoved) {
        reset = true;
      }
    }
    return reset;
  }

  read(key: string): HomeMode | undefined {
    return this.accepts(key) ? this.modes[key] : undefined;
  }

  // Compute the available action only when the menu opens, not on each render.
  disclosure(input: HomeInput, max: number, short: number, apply: boolean): string {
    const keys: string[] = [];
    let open = false;
    for (const section of homeView(input).sections) {
      if (!section.blocks.length) continue;
      const closed = this.read(section.key) === 'closed';
      if (closed || section.kind === 'pinned') keys.push(section.key);
      if (!closed && section.kind === 'pinned') open = true;
      for (const block of section.blocks) {
        if (block.kind === 'pinned' || block.drilldown || !block.lines.length) continue;
        keys.push(block.key);
        const mode = homeSelection(block, this.read(block.key), max, short).mode;
        if (!closed && (mode === 'full' || mode === 'short')) open = true;
      }
    }
    if (!keys.length) return '';
    if (apply) {
      for (const key of keys) {
        const saved = this.read(key);
        const small = saved === 'short' || saved === 'closedShort';
        this.modes[key] = open ? (small ? 'closedShort' : 'closed') : (small ? 'short' : 'full');
      }
      this.save();
    }
    return open ? 'collapse' : 'expand';
  }

  write(key: string, mode: HomeMode): void {
    if (!this.accepts(key) || !validMode(mode) || mode === this.modes[key]) return;
    this.modes[key] = mode;
    this.save();
  }

  isAll(key: string): boolean {
    return this.accepts(key) && this.expandedAll.has(key);
  }

  setAll(key: string, expanded: boolean): void {
    if (!this.accepts(key)) return;
    if (expanded) this.expandedAll.add(key);
    else this.expandedAll.delete(key);
  }

  botChatOrders(): Record<string, BotChatOrder> {
    return this.chatOrders;
  }

  botChatOrder(hostId: string, botId: string): BotChatOrder | undefined {
    if (!this.hosts.has(hostId)) return undefined;
    return this.chatOrders[hostId + '/' + botId];
  }

  writeBotChatOrder(hostId: string, botId: string, order: BotChatOrder): void {
    if (!this.hosts.has(hostId) || !botId) return;
    const next: Record<string, BotChatOrder> = {};
    for (const key of Object.keys(this.chatOrders)) next[key] = this.chatOrders[key];
    next[hostId + '/' + botId] = order;
    this.chatOrders = next;
    if (!this.temporary) {
      saveBotChatOrders(this.owner, this.chatOrders);
      this.ordersRevision = botChatOrdersRevision();
    }
  }
}

export function homeCount(short: boolean): number {
  const fallback = short ? 1 : 5;
  const value = loadStoredNumberPref(short ? HOME_LIST_SHORT_KEY : HOME_LIST_MAX_KEY, fallback);
  return (short ? [1, 2, 3] : [1, 2, 3, 5, 8, 10]).includes(value) ? value : fallback;
}

// Restore a remounted list in the same shell scope, without persisting scroll events.
let previousScope = '';
let position = 0;

export function homeOffset(scope: string, offset?: number): number {
  if (scope !== previousScope) {
    previousScope = scope;
    position = 0;
  }
  if (offset !== undefined && Number.isFinite(offset)) position = Math.max(0, offset);
  return position;
}
