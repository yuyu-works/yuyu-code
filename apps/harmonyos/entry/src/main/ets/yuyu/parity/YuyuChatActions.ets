import type { UIContext } from '@kit.ArkUI';
import { allBotChats, defaultBotChat, isBotChatDefaultCandidate, isBotDefaultChat } from '@yuyu/kit';
import type { BotChat, BotView } from '@yuyu/kit';
import { Scrim } from '../../components/Scrim';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { botChatDisplayTitle, botV2Strings } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import type { ChatAction } from './YuyuBotChatsModel';
import { archiveHost, showArchiveUndo } from './YuyuArchiveUndo';

export interface ChatRename {
  title: string;
  save: (title: string) => Promise<boolean>;
}

function sessionId(host: string, chat: BotChat): string {
  const id = chat.sessionId;
  return id ? (id.startsWith(host + '/') ? id : host + '/' + id) : '';
}

interface ChatReceipt {
  id: string;
  createdAt: number;
  sessionId?: string;
}

function sameChatIdentity(a: BotChat, b: BotChat | ChatReceipt): boolean {
  return a.id === b.id && a.createdAt === b.createdAt && a.sessionId === b.sessionId;
}

function sameChat(a: BotChat, b: BotChat): boolean {
  return sameChatIdentity(a, b) && a.archived === b.archived && a.title === b.title;
}

// Capture only the visible selection. A successful earlier item can replace the entire BotView.
export class ChatSelection {
  private store: AppStore;
  private bot: BotView;
  private chats: BotChat[];
  private lang: AppLanguage;
  private hostCurrent: () => boolean;
  private active: () => boolean;

  constructor(store: AppStore, bot: BotView, chatIds: string[], lang: AppLanguage, active: () => boolean) {
    this.store = store;
    this.bot = bot;
    this.lang = lang;
    this.active = active;
    this.hostCurrent = archiveHost(store, bot.hostId);
    const selected = new Set<string>(chatIds);
    const rows = allBotChats(bot).filter(c => selected.has(c.id));
    this.chats = rows.length === selected.size ? rows : [];
  }

  private current(): boolean {
    return this.active() && this.hostCurrent();
  }

  private live(chat: BotChat): BotView | undefined {
    const bot = this.store.botById(this.bot.hostId, this.bot.id);
    if (!this.current() || !bot || this.bot.createdAt !== bot.createdAt) return undefined;
    return allBotChats(bot).some(c => sameChat(c, chat)) ? bot : undefined;
  }

  private title(chat: BotChat): string {
    const session = this.store.findSession(sessionId(this.bot.hostId, chat));
    return botChatDisplayTitle(chat, session?.title, this.lang);
  }

  rename(): ChatRename | null {
    const chat = this.chats[0];
    if (!chat || chat.archived || !this.live(chat)) return null;
    return { title: this.title(chat), save: (title: string) => this.apply('rename', title.trim()) };
  }

  confirm(ui: UIContext, palette: ThemePalette, proceed?: () => void): void {
    const chat = this.chats[0];
    if (!chat || !this.chats.every(c => !!this.live(c))) return;
    const words = botV2Strings(this.lang);
    const count = this.chats.length;
    const zh = this.lang === 'zh-CN';
    const titles = this.chats.map(c => this.title(c));
    showAppAlert(ui, {
      title: count === 1 ? words.deleteChatTitle.replace('{title}', titles[0]) :
        (zh ? '删除这 ' + count + ' 个对话？' : 'Delete ' + count + ' chats?'),
      message: words.deleteChatBody.replace('{name}', this.bot.name) + (count === 1 ? '' : '\n' + titles.join('\n')),
      primaryButton: { value: words.cancel, action: () => {} },
      secondaryButton: { value: words.deletePermanently, fontColor: palette.dangerStrong, action: () => {
        if (proceed) proceed();
        else void this.apply('confirmDelete');
      } },
    }, () => this.chats.every(c => !!this.live(c)), () => this.confirm(ui, palette, proceed));
  }

  async apply(action: ChatAction, name: string = ''): Promise<boolean> {
    if (!this.chats.length || !this.current()) return false;
    const id = this.bot.hostId;
    const bot = this.bot.id;
    const store = this.store;
    const zh = this.lang === 'zh-CN';
    const words = botV2Strings(this.lang);
    const archived: ChatReceipt[] = [];
    let closed = 0;
    let message = '';
    const result = await store.runBotBatchAction('home:chat:' + id + '/' + bot, this.chats,
      zh ? '1 个对话未处理' : '1 chat was not updated',
      zh ? '{n} 个对话未处理' : '{n} chats were not updated', this.lang,
      async (chat: BotChat): Promise<void> => {
        const current = this.live(chat);
        if (!current || (action !== 'confirmDelete' && chat.archived !== (action === 'restore'))) {
          throw new Error('Chat changed');
        }
        if (action === 'rename') await store.renameBotChat(id, bot, chat.id, name);
        else if (action === 'makeMain') {
          if (isBotChatDefaultCandidate(chat) && !isBotDefaultChat(current, chat)) {
            await store.setBotDefaultChat(id, bot, chat.id);
          }
        } else if (action === 'archive') {
          const title = this.title(chat);
          const wasDefault = isBotDefaultChat(current, chat);
          const updated = await store.archiveBotChat(id, bot, chat.id);
          if (updated.hostId !== id || updated.id !== bot || updated.createdAt !== this.bot.createdAt || !updated.chats) {
            throw new Error('Bot changed');
          }
          // Empty chats disappear, while the last blank slot can be returned unchanged.
          // Only an archived record in the response can be restored.
          const receipt = updated.chats.find(c => c.id === chat.id);
          if (!receipt && current.chats?.some(c => sameChatIdentity(c, chat))) {
            closed++;
            message = (zh ? '已关闭“' : 'Closed “') + title + '”';
            return;
          }
          if (!receipt?.archived || !sameChatIdentity(receipt, chat)) throw new Error('Chat changed');
          archived.push({ id: receipt.id, createdAt: receipt.createdAt, sessionId: receipt.sessionId });
          const next = defaultBotChat(updated);
          message = wasDefault && next && next.id !== chat.id ?
            words.archivedDefaultToast.replace('{title}', title).replace('{next}', this.title(next)) :
            words.archivedToast.replace('{title}', title);
        } else if (action === 'restore') await store.restoreBotChat(id, bot, chat.id);
        else if (action === 'confirmDelete') await store.deleteBotChat(id, bot, chat.id);
        else {
          const fullId = sessionId(id, chat);
          if (!fullId || store.findSession(fullId)?.hostId !== id ||
            !await store.markSessionUnread(fullId, action === 'unread')) throw new Error('Chat changed');
        }
      });
    if (this.hostCurrent() && (archived.length || closed)) {
      if (archived.length + closed > 1) {
        const count = archived.length;
        message = count ? (zh ? '已归档 ' + count + ' 个对话' : 'Archived ' + count + (count === 1 ? ' chat' : ' chats')) : '';
        if (closed) {
          if (zh) message += (count ? '，' : '') + '已关闭 ' + closed + ' 个空白对话';
          else message += (count ? ', closed ' : 'Closed ') + closed + (closed === 1 ? ' empty chat' : ' empty chats');
        }
      }
      if (result.failed) message += zh ? '，另有 ' + result.failed + ' 个未完成' : ', ' + result.failed + ' incomplete';
      if (archived.length) {
        const hostCurrent = this.hostCurrent;
        const createdAt = this.bot.createdAt;
        const lang = this.lang;
        const restorable = (receipt: ChatReceipt): boolean => {
          const current = store.botById(id, bot);
          return !!current && current.createdAt === createdAt &&
            !!current.chats?.some(c => c.archived && sameChatIdentity(c, receipt));
        };
        showArchiveUndo(store, message, words.undo, 'archive', () => hostCurrent() && archived.some(restorable),
          async (): Promise<void> => {
            for (const receipt of archived) {
              if (!hostCurrent()) return;
              if (restorable(receipt)) await store.restoreBotChatAction(id, bot, receipt.id, lang);
            }
          });
      } else store.showToast(message);
    }
    return !result.skipped && !result.failed;
  }
}

@Component
export struct YuyuChatRename {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('lockChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  edit: ChatRename = { title: '', save: async () => false };
  onDismiss: () => void = () => {};
  @State private draft: string = '';
  @State private busy: boolean = false;

  aboutToAppear(): void {
    this.draft = this.edit.title;
  }

  private lockChanged(): void {
    if (this.security.locked) this.onDismiss();
  }

  private async save(): Promise<void> {
    if (this.busy || !this.draft.trim()) return;
    this.busy = true;
    try {
      if (await this.edit.save(this.draft)) this.onDismiss();
    } finally {
      this.busy = false;
    }
  }

  build() {
    Stack() {
      Scrim({ tint: '#55000000', onBack: () => { if (!this.busy) this.onDismiss(); } });
      Column({ space: 14 }) {
        Text(botV2Strings(this.language).renameChat).fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        TextInput({ text: this.draft, placeholder: botV2Strings(this.language).chatTitlePlaceholder })
          .fontSize(scaledFont(15, this.textSizeIndex)).placeholderColor(this.palette.faint)
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).enabled(!this.busy)
          .onChange((text: string) => { this.draft = text; }).onSubmit(() => { void this.save(); });
        Row({ space: 12 }) {
          Button(botV2Strings(this.language).cancel).fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .enabled(!this.busy).onClick(() => this.onDismiss());
          Button(botV2Strings(this.language).save).fontSize(scaledFont(15, this.textSizeIndex))
            .enabled(!this.busy && !!this.draft.trim()).onClick(() => { void this.save(); });
        }.width('100%').justifyContent(FlexAlign.End);
      }.width('90%').constraintSize({ maxWidth: 420 }).backgroundColor(this.palette.card).borderRadius(22).padding(18);
    }.width('100%').height('100%');
  }
}
