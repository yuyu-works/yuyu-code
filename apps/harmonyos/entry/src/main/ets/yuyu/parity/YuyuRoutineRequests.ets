import type { OpenRequest, QuestionAnswer } from '@yuyu/kit';
import type { QuestionDraft } from '../../components/QuestionCard';
import { RequestSheet } from '../../components/RequestSheet';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import type { NeedItem } from '../../state/RequestStore';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';

// Only the route survives a covering sheet or search. Never retain a card or its send check here.
export interface RoutineQuestionDrafts {
  scope: string;
  answers: Map<string, QuestionAnswer[]>;
  current?: () => boolean;
}

interface RunRequest {
  id: string;
  key: string;
  current: () => boolean;
  draft?: QuestionDraft;
}

function questionKey(request: OpenRequest): string {
  const question = request.entry?.question;
  if (request.kind !== 'questions' || !question || question.submitted || !question.requestId) return '';
  return JSON.stringify([request.id, question.requestId, question.sessionId, question.title, question.header,
    question.prompt, question.choices, question.multiSelect, question.allowsText, question.secret, question.prompts]);
}

/** The active run owns the read. Each card owns exactly one answer, never the next item in the inbox. */
@Component
export struct YuyuRoutineRequests {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop @Watch('sync') hostId: string = '';
  @Prop @Watch('sync') routineId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('sync') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State private revision: number = 0;
  private target: string = '';
  private owner: string = '';
  routeDrafts?: RoutineQuestionDrafts;
  private drafts: RoutineQuestionDrafts = { scope: '', answers: new Map<string, QuestionAnswer[]>() };
  private previousRead: string = '';
  private stop?: () => void;
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;

  aboutToAppear(): void {
    if (this.routeDrafts) this.drafts = this.routeDrafts;
    this.owner = this.identity();
    this.stop = this.store.onHostConnectionChange((id: string): void => {
      if (id === this.hostId) this.sync();
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.stop?.();
    this.stop = undefined;
    this.target = '';
    if (!this.routeDrafts) this.drafts.answers.clear();
  }

  private identity(): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.hostId, this.store.hostPairingKey(this.hostId)]);
  }

  private session(): string {
    const run = this.store.routineFor(this.hostId, this.routineId)?.activeRun;
    if (run?.status !== 'waiting' || !run.sessionId) return '';
    return run.sessionId.startsWith(this.hostId + '/') ? run.sessionId : this.hostId + '/' + run.sessionId;
  }

  // Answers belong to the run. Permission to send one also belongs to the live connection.
  private runScope(): string {
    const id = this.session();
    if (!this.stop || !id || this.security.locked || securityLock.isLocked || this.owner !== this.identity()) return '';
    return JSON.stringify([this.owner, this.routineId, this.store.routineFor(this.hostId, this.routineId)?.activeRun?.id,
      id, securityLock.lockCount]);
  }

  private stamp(): string {
    const scope = this.runScope();
    if (!scope || !this.store.isHostConnected(this.hostId)) return '';
    return JSON.stringify([scope, this.store.hostConnectionGeneration(this.hostId)]);
  }

  sync(): void {
    const scope = this.runScope();
    if (scope !== this.drafts.scope) {
      this.drafts.answers.clear();
      this.drafts.scope = scope;
    }
    const stamp = this.stamp();
    const id = this.session();
    if (stamp !== this.target) {
      this.target = stamp;
      this.revision++;
      const prior = this.store.pendingAsksBySession[id];
      // The global sheet can accept a reply while the inline card is absent.
      prior?.answeredRequests?.forEach(request => this.drafts.answers.delete(questionKey(request)));
      this.previousRead = this.drafts.answers.size ? prior?.readKey ?? '' : '';
      if (stamp) this.store.requestsCameUp(id);
    }
    const state = this.store.pendingAsksBySession[id];
    if (!stamp || !state || this.failed() || this.reading(id)) return;
    this.previousRead = '';
    this.drafts.answers.forEach((_answers, key) => {
      if (!state.requests.some(request => questionKey(request) === key)) this.drafts.answers.delete(key);
    });
  }

  private reading(id: string): boolean {
    return this.store.readingPendingAsks(id) ||
      (this.previousRead.length > 0 && this.store.pendingAsksBySession[id]?.readKey === this.previousRead);
  }

  private draftFor(request: OpenRequest, current: () => boolean): QuestionDraft | undefined {
    const key = questionKey(request);
    if (!key) return undefined;
    const scope = this.drafts.scope;
    const drafts = this.drafts;
    return {
      read: (): QuestionAnswer[] => current() ? drafts.answers.get(key) ?? [] : [],
      write: (answers: QuestionAnswer[]): void => {
        if (!current()) return;
        if (answers.length) drafts.answers.set(key, answers);
        else drafts.answers.delete(key);
      },
      discard: (): void => {
        if (drafts.scope === scope) drafts.answers.delete(key);
      },
    };
  }

  private failed(): boolean {
    const data = this.store.pendingAsksBySession[this.session()];
    return data !== undefined && (data.failure !== undefined || (!data.loading && !data.readKey));
  }

  private question(item: NeedItem): string {
    return JSON.stringify([item.sessionId, item.id, item.askedAt, item.kind, item.request]);
  }

  private cards(): RunRequest[] {
    const key = this.target;
    const revision = this.revision;
    const id = this.session();
    const state = this.store.pendingAsksBySession[id];
    if (!key || this.stamp() !== key || !state || state.loading || this.failed() || !state.requests.length) return [];
    const cards: RunRequest[] = [];
    for (const item of this.store.globalNeedItems([this.hostId])) {
      if (item.hostId !== this.hostId || item.sessionId !== id || !item.request || !item.hostOnline) continue;
      if (item.request.kind === 'questions' && (this.store.inForeground === false || this.reading(id))) continue;
      const question = this.question(item);
      const current = (): boolean => {
        if (this.drafts.current?.() === false || this.revision !== revision || this.stamp() !== key ||
          this.store.inForeground === false || this.reading(id) || this.failed()) return false;
        const rows = this.store.globalNeedItems([this.hostId]).filter(row =>
          row.hostId === this.hostId && row.id === item.id);
        return rows.length === 1 && rows[0].hostOnline && this.question(rows[0]) === question;
      };
      cards.push({ id: item.id, key: String(revision) + ':' + question, current, draft: this.draftFor(item.request, current) });
    }
    return cards;
  }

  private message(): string {
    const words = projectStrings(this.lang);
    const state = this.store.pendingAsksBySession[this.session()];
    if (!this.store.isHostConnected(this.hostId)) return words.offline;
    if (!state || state.loading || this.reading(this.session())) return words.readingRequest;
    if (this.failed()) return this.lang === 'zh-CN' ? '没读到请求' : 'Couldn’t read requests';
    return this.lang === 'zh-CN' ? '本次运行没有待处理的请求' : 'No pending requests for this run';
  }

  build() {
    Column({ space: 10 }) {
      if (this.owner === this.identity() && this.session() && !this.security.locked) {
        if (this.cards().length === 0) {
          Text(this.message())
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2);
          if (this.target && this.failed()) {
            Button(projectStrings(this.lang).retry)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => {
                if (this.target && this.stamp() === this.target && !this.store.readingPendingAsks(this.session())) {
                  this.store.requestsCameUp(this.session());
                }
              });
          }
        } else {
          ForEach(this.cards(), (card: RunRequest) => {
            RequestSheet({
              store: this.store, scopeHostId: this.hostId, initialItemId: card.id, inlineCurrent: card.current,
              inlineLinkVisible: this.drafts.current,
              questionDraft: card.draft,
              palette: this.palette, lang: this.lang, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
              onOpenItem: (item: NeedItem): void => {
                if (card.current() && item.sessionId === this.session()) this.onOpenSession(this.session());
              },
              onOpenSession: (id: string): void => {
                if (card.current() && id === this.session()) this.onOpenSession(id);
              },
              onOpenArtifactLink: (url: string, host: string): void => {
                if (host === this.hostId && !this.store.requestSheetOpen && card.current()) {
                  this.onOpenArtifactLink?.(url, host);
                }
              },
            });
          }, (card: RunRequest): string => card.key);
        }
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.palette.card);
  }
}
