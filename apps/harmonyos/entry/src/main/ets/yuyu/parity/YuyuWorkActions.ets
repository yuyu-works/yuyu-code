import type { UIContext } from '@kit.ArkUI';
import { effectiveSessionPinScope } from '@yuyu/kit';
import type { BotSessionRef, PinScope, SessionSummary } from '@yuyu/kit';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import { withSessionChanges } from '../../state/SessionUpdates';
import type { ThemePalette } from '../../theme/Palette';
import { pinStrings } from '../../theme/PinStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { AppLanguage } from '../../theme/Strings';
import { archiveHost, showArchiveUndo } from './YuyuArchiveUndo';
import type { ListAction } from './YuyuProjectListModel';

export function belongsToBot(store: AppStore, session: SessionSummary, host: string, bot: string): boolean {
  return session.origin === 'bot_work' && session.bot?.botId === bot &&
    store.resolveBotHomeHost(session.hostId, session.bot) === host && session.archivedAt === undefined;
}

interface WorkReceipt {
  id: string;
  hostId: string;
  bot?: BotSessionRef;
  createdAt?: number;
  pin: PinScope | null;
}

function workHost(store: AppStore, id: string): () => boolean {
  const paired = archiveHost(store, id);
  const writable = store.projectWriteGuard(id);
  return (): boolean => paired() && writable();
}

function archiveTarget(s: SessionSummary): SessionSummary {
  const bot = s.bot;
  return withSessionChanges(s, {
    bot: bot ? { botId: bot.botId, role: bot.role, homeHostId: bot.homeHostId, requestId: bot.requestId } : undefined,
  });
}

function sameAssignment(a?: BotSessionRef, b?: BotSessionRef): boolean {
  return !!a && !!b && a.botId === b.botId && a.homeHostId === b.homeHostId &&
    a.role === b.role && a.requestId === b.requestId;
}

function changedMessage(lang: AppLanguage): string {
  return lang === 'zh-CN' ? '电脑连接、Bot 或派工记录已变化，请刷新后重试。' :
    'The connection, Bot or assignment changed. Refresh and try again.';
}

// Keep a receipt for each successful archive. A failed or skipped item must never be restored.
export class WorkSelection {
  private store: AppStore;
  private sessions: SessionSummary[];
  private owner: string;
  private lang: AppLanguage;
  private active: () => boolean;
  private botId: string;
  private botCreatedAt?: number;
  private hosts: Map<string, () => boolean> = new Map();

  constructor(store: AppStore, owner: string, sessions: SessionSummary[], lang: AppLanguage, action: ListAction,
    active: () => boolean) {
    this.store = store;
    this.lang = lang;
    this.active = active;
    this.sessions = action === 'archive' ? sessions.map(archiveTarget) : sessions.slice();
    this.owner = owner;
    this.botId = sessions[0]?.bot?.botId ?? '';
    this.botCreatedAt = store.botById(owner, this.botId)?.createdAt;
    const capture = action === 'archive' ? workHost : archiveHost;
    this.hosts.set(owner, capture(store, owner));
    for (const s of sessions) {
      if (!this.hosts.has(s.hostId)) this.hosts.set(s.hostId, capture(store, s.hostId));
    }
  }

  private current(): boolean {
    return this.active() && this.botCreatedAt !== undefined &&
      this.store.botById(this.owner, this.botId)?.createdAt === this.botCreatedAt &&
      Array.from(this.hosts.values()).every(check => check());
  }

  private matches(s: SessionSummary, action: ListAction): boolean {
    const live = this.store.findSession(s.id);
    if (action === 'unpin' && (!live?.pinned || live.pinnedAt !== s.pinnedAt || live.pinScope !== s.pinScope)) return false;
    if (action === 'archive' && !sameAssignment(live?.bot, s.bot)) return false;
    return !!live && !!s.bot && live.hostId === s.hostId && live.title === s.title && live.projectPath === s.projectPath &&
      live.createdAt === s.createdAt && belongsToBot(this.store, live, this.owner, s.bot.botId);
  }

  ask(ui: UIContext, palette: ThemePalette, action: ListAction): void {
    if (!this.sessions.length) return;
    if (!this.current()) {
      if (action === 'archive') this.store.showToast(changedMessage(this.lang), '', undefined, 'alert');
      return;
    }
    if (action !== 'confirmDelete' && (action !== 'archive' || this.sessions.length === 1)) {
      void this.apply(action);
      return;
    }
    const zh = this.lang === 'zh-CN';
    const count = this.sessions.length;
    const w = sessionStrings(this.lang);
    const first = this.sessions[0];
    const removing = action === 'confirmDelete';
    const label = removing ? w.deleteButton : w.archiveAction;
    const names = this.sessions.map(s => s.hostName + ' · ' + s.title).join('\n');
    showAppAlert(ui, {
      title: count === 1 ? w.deleteConfirmTitle :
        (zh ? label + '这 ' + count + ' 个会话？' : label + ' ' + count + ' sessions?'),
      message: count === 1 ? w.deleteConfirmBody.replace('{title}', first.title).replace('{host}', first.hostName) : names,
      primaryButton: { value: w.cancelButton, action: () => {} },
      secondaryButton: { value: label, fontColor: removing ? palette.dangerStrong : palette.control,
        action: () => { void this.apply(action); } },
    }, () => {
      const valid = this.current() && this.sessions.every(s => this.matches(s, action));
      if (!valid && action === 'archive') this.store.showToast(changedMessage(this.lang), '', undefined, 'alert');
      return valid;
    }, () => this.ask(ui, palette, action));
  }

  async archiveOne(includeChildren: boolean): Promise<void> {
    if (this.sessions.length !== 1 || !this.current() || !this.matches(this.sessions[0], 'archive')) {
      this.store.showToast(changedMessage(this.lang), '', undefined, 'alert');
      return;
    }
    await this.apply('archive', includeChildren);
  }

  private async apply(action: ListAction, includeChildren: boolean = false): Promise<void> {
    const store = this.store;
    const zh = this.lang === 'zh-CN';
    const archived: WorkReceipt[] = [];
    const changed = changedMessage(this.lang);
    const result = await store.runBotBatchAction('home:work:' + this.sessions[0].hostId, this.sessions,
      zh ? '1 个会话未处理' : '1 session was not updated',
      zh ? '{n} 个会话未处理' : '{n} sessions were not updated', this.lang,
      async (s: SessionSummary): Promise<void> => {
        const current = (): boolean => this.current() && this.matches(s, action);
        if (!current()) throw new Error(action === 'archive' ? changed : 'Session changed');
        let ok = false;
        if (action === 'read' || action === 'unread') ok = await store.markSessionUnread(s.id, action === 'unread');
        if (action === 'unpin') ok = await store.pinSession(s.id, false);
        if (action === 'confirmDelete') ok = await store.deleteSession(s.id);
        if (action === 'archive') {
          // The child picker can outlive a pin change. Keep the values checked at confirmation,
          // since the archive itself can clear them before its reply arrives.
          const live = store.findSession(s.id);
          if (!live) throw new Error(changed);
          const pinned = live.pinned;
          const at = live.pinnedAt;
          const scope = live.pinScope;
          const samePin = (): boolean => {
            const row = store.findSession(s.id);
            return !!row && row.pinned === pinned && row.pinnedAt === at && row.pinScope === scope;
          };
          const receipt: WorkReceipt = {
            id: s.id, hostId: s.hostId, bot: s.bot, createdAt: s.createdAt,
            pin: pinned === false ? null : effectiveSessionPinScope(at, scope),
          };
          ok = await store.archiveSession(s.id, this.sessions.length === 1 && includeChildren,
            (): boolean => current() && samePin());
          if (!ok && !current()) throw new Error(changed);
          if (!ok && !samePin()) {
            throw new Error(zh ? '置顶状态已变化，请重新确认归档。' : 'The pin changed. Confirm the archive again.');
          }
          if (ok) archived.push(receipt);
        }
        if (!ok) throw new Error('Session changed');
      });
    const ownerId = this.owner;
    const botId = this.botId;
    const createdAt = this.botCreatedAt;
    if (!archived.length || createdAt === undefined) return;
    const copy = pinStrings(this.lang);
    let message = archived.length === 1 ? copy.archivedToast :
      (zh ? '已归档 ' + archived.length + ' 个会话' : 'Archived ' + archived.length + ' sessions');
    if (result.failed) message += zh ? '，另有 ' + result.failed + ' 个未完成' : ', ' + result.failed + ' incomplete';
    const hosts = this.hosts;
    const restorable = (s: WorkReceipt): boolean => {
      const owner = hosts.get(ownerId);
      const worker = hosts.get(s.hostId);
      if (!owner || !worker || !owner() || !worker() || store.botById(ownerId, botId)?.createdAt !== createdAt) return false;
      // A successful archive can remove the row before the archive list is read.
      // A record already present under that id must still be the same work.
      const live = store.findSession(s.id);
      if (live && (live.hostId !== s.hostId || live.createdAt !== s.createdAt || live.origin !== 'bot_work' ||
        !sameAssignment(live.bot, s.bot))) return false;
      const bot = live ? live.bot : s.bot;
      return bot?.botId === botId && store.resolveBotHomeHost(s.hostId, bot) === ownerId;
    };
    showArchiveUndo(store, message, copy.undoAction, 'undo', () => archived.some(restorable),
      async (): Promise<void> => {
        for (const s of archived) {
          const current = (): boolean => restorable(s);
          const ok = current() && await store.unarchiveSessionRestoringPin(s.id, s.pin, current);
          if (!ok && !current()) store.showToast(changed, '', undefined, 'alert');
        }
      });
  }
}
