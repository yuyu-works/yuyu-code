// Inline GenUI cards (Tier-1 declarative spec & Tier-2 HTML Web), ported from Kettu for iOS
// GenUiCardView.swift.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  GENUI_HTML_STATE_SAVE_DEBOUNCE_MS,
  GENUI_STATE_SAVE_DEBOUNCE_MS,
  genUiDraftKey,
  genUiStateValues,
  parseGenUiStateJson,
  parseMarkdown,
  sharedGenUiStateCoordinator,
  stableGenUiStateJson,
} from '@yuyu/kit';
import type {
  GenUiChartPoint,
  GenUiEntry,
  GenUiFooterAction,
  GenUiKvItem,
  GenUiNode,
  GenUiOption,
  GenUiStateMap,
  GenUiStateScalar,
  GenUiStateSession,
  GenUiTabItem,
  GenUiTableColumn,
} from '@yuyu/kit';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { webview } from '@kit.ArkWeb';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { MarkdownText } from './MarkdownText';
import { showAppToast } from './ToastOverlay';
import {
  RequestAgentHeading,
  RequestChoiceMark,
  RequestDoneLine,
} from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

// MARK: Inline GenUI Card (Tier-1 Spec + Tier-2 Sandboxed HTML Web)

const GENUI_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

const GENUI_CHART_COLORS: string[] = [
  '#D97706', '#2563EB', '#16A34A', '#9333EA', '#E11D48', '#0891B2', '#CA8A04', '#4F46E5',
];

interface GenUiBridgeMessage {
  type?: string;
  state?: Record<string, GenUiStateScalar>;
  action?: string;
  label?: string;
  summary?: string;
  height?: number;
}

function interpolateGenUiTemplate(template: string | undefined, state: GenUiStateMap): string | undefined {
  if (template === undefined || template.length === 0) return undefined;
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m: string, key: string): string => {
    const val: GenUiStateScalar | undefined = state[key];
    if (val === undefined || val === null) return '';
    if (Array.isArray(val)) return val.join(', ');
    return String(val);
  });
}

function parseIsoDate(raw: string | undefined): Date | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  if (m === null) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(year, month, day);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${y}-${m < 10 ? '0' : ''}${m}-${day < 10 ? '0' : ''}${day}`;
}

function buildGenUiHtmlDocument(
  rawHtml: string,
  stateJson: string,
  readOnly: boolean,
  palette: ThemePalette,
  isDark: boolean,
): string {
  const safeStateJson = stateJson.replace(/</g, '\\u003c');
  const themeName = isDark ? 'dark' : 'light';
  const styleBlock = `<style>:root{color-scheme:${themeName};--kettu-bg:${palette.card};--kettu-fg:${palette.ink};--kettu-muted:${palette.ink3};--kettu-subtle:${palette.subtle};--kettu-border:${palette.line};--kettu-accent:${palette.control};--kettu-danger:${palette.danger};}body{margin:0;padding:8px;background:var(--kettu-bg);color:var(--kettu-fg);font-family:-apple-system,BlinkMacSystemFont,sans-serif;}</style>`;
  const bridgeScript = `<script>(function(){
var state={};try{state=JSON.parse(${JSON.stringify(safeStateJson)})||{};}catch(e){state={};}
var readOnly=${readOnly ? 'true' : 'false'};
var theme=${JSON.stringify(themeName)};
var port=null;
var queue=[];
var stateListeners=[];
var themeListeners=[];
function send(msg){
  var raw=JSON.stringify(msg);
  if(port){try{port.postMessage(raw);}catch(e){}}else{queue.push(raw);}
}
function flush(){
  if(!port||queue.length===0)return;
  var items=queue.slice();queue=[];
  for(var i=0;i<items.length;i++){try{port.postMessage(items[i]);}catch(e){}}
}
function measure(){
  try{
    var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);
    if(h>0)send({type:'resize',height:Math.ceil(h)});
  }catch(e){}
}
window.addEventListener('message',function(ev){
  if(ev.data==='__kettu_genui_port__'&&ev.ports&&ev.ports[0]){
    port=ev.ports[0];
    port.onmessage=function(pe){
      try{
        var msg=typeof pe.data==='string'?JSON.parse(pe.data):pe.data;
        if(msg&&msg.type==='state'&&msg.state&&typeof msg.state==='object'){
          state=msg.state;
          api.state=state;
          for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](state);}catch(e){}}
        }else if(msg&&msg.type==='theme'&&typeof msg.theme==='string'){
          theme=msg.theme;
          api.theme=theme;
          for(var j=0;j<themeListeners.length;j++){try{themeListeners[j](theme);}catch(e){}}
        }
      }catch(e){}
    };
    flush();
    measure();
    return;
  }
  if(ev.data&&typeof ev.data==='object'&&ev.data.channel==='kettu-genui'){
    send(ev.data);
  }
});
var origPost=window.postMessage.bind(window);
var api={
  theme:theme,
  readOnly:readOnly,
  state:state,
  getState:function(){return state;},
  setState:function(patch){
    if(readOnly||!patch||typeof patch!=='object')return;
    state=Object.assign({},state,patch);
    api.state=state;
    send({type:'saveState',state:state});
    for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](state);}catch(e){}}
  },
  submit:function(action,label,summary){
    if(readOnly)return;
    send({type:'submit',action:typeof action==='string'&&action?action:'submit',state:state,label:label,summary:summary});
  },
  dismiss:function(){
    if(readOnly)return;
    send({type:'dismiss'});
  },
  resize:function(h){
    if(typeof h==='number'&&isFinite(h)&&h>0)send({type:'resize',height:Math.ceil(h)});
  },
  onStateChange:function(fn){
    if(typeof fn==='function')stateListeners.push(fn);
    return function(){stateListeners=stateListeners.filter(function(f){return f!==fn;});};
  },
  onThemeChange:function(fn){
    if(typeof fn==='function')themeListeners.push(fn);
    return function(){themeListeners=themeListeners.filter(function(f){return f!==fn;});};
  }
};
window.kettuGenUi=api;
window.kettu=api;
if(window.parent===window){
  window.postMessage=function(data,targetOrigin,transfer){
    if(data&&typeof data==='object'&&data.channel==='kettu-genui'){send(data);return;}
    return origPost(data,targetOrigin,transfer);
  };
}
if(typeof ResizeObserver!=='undefined'){
  window.addEventListener('DOMContentLoaded',function(){
    measure();
    try{new ResizeObserver(measure).observe(document.documentElement);}catch(e){}
  });
}else{
  window.addEventListener('load',measure);
}
})();</script>`;
  const inject = styleBlock + bridgeScript;
  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (head: string): string => head + inject);
  }
  if (/<html[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<html[^>]*>/i, (html: string): string => html + `<head>${inject}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${inject}</head><body>${rawHtml}</body></html>`;
}

function chunkGenUiChildren(children: GenUiNode[], cols: number): GenUiNode[][] {
  const safeCols = Math.max(1, Math.min(4, cols));
  const rows: GenUiNode[][] = [];
  for (let i = 0; i < children.length; i += safeCols) {
    rows.push(children.slice(i, i + safeCols));
  }
  return rows;
}

interface BoundDraftMeta {
  readonly sessionId: string;
  readonly hostId: string;
  readonly entryId: string;
  readonly store: AppStore | undefined;
  fallbackEntry: GenUiEntry;
  onlineProp: boolean;
  save: (entryId: string, state: GenUiStateMap) => Promise<boolean | void>;
  readLiveEntry: ((sessionId: string, entryId: string) => GenUiEntry | undefined) | undefined;
}

interface BoundDraft {
  readonly meta: BoundDraftMeta;
  readonly session: GenUiStateSession;
}

@Component
export struct GenUiCard {
  store?: AppStore;
  @Prop hostId: string = '';
  @Prop @Watch('syncFromEntry') sessionId: string = '';
  @Prop @Watch('syncFromEntry') entry: GenUiEntry;
  readLiveEntry?: (sessionId: string, entryId: string) => GenUiEntry | undefined;
  onOpenArtifactLink?: (url: string) => void;
  @Prop @Watch('onOnlineChanged') online: boolean = true;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('onForegroundChanged') appInactive: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State stateJson: string = '{}';
  @State activeTabByNode: Record<string, number> = {};
  @State private pendingTick: number = 0;
  @State private terminalLocked: boolean = false;
  @State promotedId: string = '';
  @State htmlDynamicHeight: number = 0;
  private boundKey: string = '';
  private boundDraft: BoundDraft | undefined = undefined;
  private draftSession: GenUiStateSession | undefined = undefined;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  private webController: webview.WebviewController = new webview.WebviewController();
  private hostPort: webview.WebMessagePort | null = null;
  private lastWebStateJson: string = '';
  private inBackground: boolean = false;
  onSaveState: (entryId: string, state: GenUiStateMap) => Promise<boolean | void> = async (): Promise<boolean> => true;
  onSubmitAction: (entryId: string, action: string, state: GenUiStateMap, label?: string, summary?: string) => Promise<boolean | void> = async (): Promise<boolean> => true;
  onDismiss: (entryId: string) => Promise<boolean | void> = async (): Promise<boolean> => true;
  onPromote: (entryId: string) => Promise<string | undefined> = async () => undefined;
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private genUiFieldId(node: GenUiNode): string {
    if (this.fieldAnchorPrefix.length === 0) return '';
    const key = node.id ?? node.bind ?? node.label ?? node.type;
    return `${this.fieldAnchorPrefix}:genui:${key}`;
  }

  private isHostOnlineFor(meta: BoundDraftMeta): boolean {
    if (!meta.onlineProp) return false;
    const store = meta.store;
    if (store === undefined) return true;
    if (meta.hostId.length === 0) return false;
    return store.isHostConnected(meta.hostId);
  }

  private latestEntryFor(meta: BoundDraftMeta, fallbackToProp: boolean): GenUiEntry | undefined {
    if (meta.sessionId.length > 0 && meta.entryId.length > 0) {
      const store = meta.store;
      if (store !== undefined) {
        const fromThread = store.liveThreadGenUiEntry(meta.sessionId, meta.entryId);
        if (fromThread !== undefined) {
          return fromThread;
        }
      }
      if (meta.readLiveEntry !== undefined) {
        const live = meta.readLiveEntry(meta.sessionId, meta.entryId);
        if (live !== undefined) return live;
        if (!fallbackToProp) return undefined;
      }
    }
    return fallbackToProp ? meta.fallbackEntry : undefined;
  }

  private latestEntry(fallbackToProp: boolean): GenUiEntry | undefined {
    const entryId = this.entry?.id ?? '';
    if (this.sessionId.length > 0 && entryId.length > 0) {
      const store = this.store;
      if (store !== undefined) {
        const fromThread = store.liveThreadGenUiEntry(this.sessionId, entryId);
        if (fromThread !== undefined) {
          return fromThread;
        }
      }
      if (this.readLiveEntry !== undefined) {
        const live = this.readLiveEntry(this.sessionId, entryId);
        if (live !== undefined) return live;
        if (!fallbackToProp) return undefined;
      }
    }
    return fallbackToProp ? this.entry : undefined;
  }

  private settledEntry(): GenUiEntry {
    return this.latestEntry(true) ?? this.entry;
  }

  private canSaveStateFor(meta: BoundDraftMeta): boolean {
    const current = this.latestEntryFor(meta, true);
    return meta.onlineProp && current !== undefined &&
      (current.status === 'waiting' || current.status === 'active');
  }

  private syncLiveEntryFor(meta: BoundDraftMeta, session: GenUiStateSession): boolean {
    const store = meta.store;
    const reader = meta.readLiveEntry;
    if (store === undefined && reader === undefined) return true;
    if (meta.entryId.length === 0 || meta.sessionId.length === 0) return false;
    const live = this.latestEntryFor(meta, reader === undefined);
    if (live === undefined) return false;
    session.syncRemote(parseGenUiStateJson(live.stateJson), live.status);
    if (live.status !== 'waiting' && live.status !== 'active') return false;
    if (reader !== undefined) {
      const bound = reader(meta.sessionId, meta.entryId);
      if (bound === undefined) return false;
      if (bound.status !== 'waiting' && bound.status !== 'active') {
        session.syncRemote(parseGenUiStateJson(bound.stateJson), bound.status);
        return false;
      }
    }
    return true;
  }

  private pushStateToWeb(state: GenUiStateMap): void {
    if (this.hostPort === null) return;
    const canonical = stableGenUiStateJson(state);
    if (canonical === this.lastWebStateJson) return;
    try {
      this.hostPort.postMessageEvent(JSON.stringify({ type: 'state', state }));
      this.lastWebStateJson = canonical;
    } catch { /* ignore */ }
  }

  private disposeBoundDraft(flush: boolean): void {
    const prev = this.boundDraft;
    this.boundDraft = undefined;
    this.draftSession = undefined;
    if (prev !== undefined) {
      if (prev.session.isCleared()) {
        prev.session.dispose(false);
        return;
      }
      const nowOnline = this.isHostOnlineFor(prev.meta);
      prev.session.setOnline(nowOnline, false);
      const canFlush = flush && nowOnline && this.canSaveStateFor(prev.meta) &&
        this.syncLiveEntryFor(prev.meta, prev.session);
      prev.session.dispose(canFlush);
    }
  }

  private ensureActiveDraftSession(syncWeb: boolean = true): BoundDraft | undefined {
    const existing = this.boundDraft;
    if (existing === undefined || !existing.session.isCleared()) {
      return existing;
    }
    existing.session.dispose(false);
    this.boundDraft = undefined;
    this.draftSession = undefined;
    this.pendingActions.reset();
    this.openDraftSession(syncWeb);
    return this.boundDraft;
  }

  private openDraftSession(syncWeb: boolean = false): void {
    const entryId = this.entry?.id ?? '';
    const nextKey = entryId.length > 0 ? genUiDraftKey(this.sessionId, entryId) : '';
    this.boundKey = nextKey;
    this.promotedId = this.entry?.artifactId ?? '';
    if (nextKey.length === 0) {
      this.boundDraft = undefined;
      this.draftSession = undefined;
      this.terminalLocked = false;
      this.stateJson = this.entry?.stateJson ?? '{}';
      this.lastWebStateJson = stableGenUiStateJson(parseGenUiStateJson(this.stateJson));
      return;
    }
    const boundSessionId = this.sessionId;
    const boundHostId = this.hostId.length > 0 ? this.hostId : boundSessionId.split('/')[0];
    const meta: BoundDraftMeta = {
      sessionId: boundSessionId,
      hostId: boundHostId,
      entryId,
      store: this.store,
      fallbackEntry: this.entry,
      onlineProp: this.online,
      save: this.onSaveState,
      readLiveEntry: this.readLiveEntry,
    };
    const current = this.latestEntryFor(meta, true) ?? this.entry;
    const delayMs = this.entry.mode === 'html'
      ? GENUI_HTML_STATE_SAVE_DEBOUNCE_MS
      : GENUI_STATE_SAVE_DEBOUNCE_MS;
    let openedSession: GenUiStateSession | undefined = undefined;
    const session = sharedGenUiStateCoordinator.open({
      key: nextKey,
      initialState: parseGenUiStateJson(current.stateJson),
      status: current.status,
      delayMs,
      online: this.isHostOnlineFor(meta),
      save: (state: GenUiStateMap): Promise<boolean | void> => meta.save(meta.entryId, state),
      canSave: (): boolean => openedSession !== undefined &&
        this.isHostOnlineFor(meta) &&
        this.canSaveStateFor(meta) &&
        this.syncLiveEntryFor(meta, openedSession),
      onChange: (draft: GenUiStateMap): void => {
        if (openedSession === undefined || this.draftSession !== openedSession) return;
        const nextJson = JSON.stringify(draft);
        if (nextJson !== this.stateJson) {
          this.stateJson = nextJson;
        }
        this.pushStateToWeb(draft);
      },
    });
    openedSession = session;
    this.boundDraft = { meta, session };
    this.draftSession = session;
    this.terminalLocked = session.isTerminalSettled();
    const initialDraft = session.currentDraft();
    this.stateJson = JSON.stringify(initialDraft);
    if ((syncWeb || this.terminalLocked) && this.hostPort !== null) {
      this.pushStateToWeb(initialDraft);
    } else {
      this.lastWebStateJson = stableGenUiStateJson(initialDraft);
    }
    session.attach();
  }

  private applyHtmlBridgeState(nextValues: GenUiStateMap, forSubmit: boolean): void {
    const bound = this.ensureActiveDraftSession(false);
    if (this.isLocked()) return;
    const canonical = stableGenUiStateJson(nextValues);
    if (bound !== undefined) {
      bound.meta.onlineProp = this.online;
      const nowOnline = this.isHostOnlineFor(bound.meta);
      bound.session.setOnline(nowOnline, !forSubmit);
      this.lastWebStateJson = canonical;
      const next = bound.session.replaceState(nextValues, GENUI_HTML_STATE_SAVE_DEBOUNCE_MS);
      if (next !== null) {
        this.stateJson = JSON.stringify(next);
      }
      return;
    }
    this.lastWebStateJson = canonical;
    this.stateJson = JSON.stringify(nextValues);
  }

  onOnlineChanged(): void {
    const entryId = this.entry?.id ?? '';
    const currentKey = entryId.length > 0 ? genUiDraftKey(this.sessionId, entryId) : '';
    if (currentKey.length === 0 || currentKey !== this.boundKey) return;
    const bound = this.ensureActiveDraftSession(true);
    if (bound === undefined) return;
    bound.meta.onlineProp = this.online;
    const nowOnline = this.isHostOnlineFor(bound.meta);
    if (nowOnline) {
      this.syncLiveEntryFor(bound.meta, bound.session);
    }
    bound.session.setOnline(nowOnline);
  }

  onForegroundChanged(): void {
    const leavingForeground = !this.hostForeground || this.appInactive;
    if (leavingForeground === this.inBackground) return;
    this.inBackground = leavingForeground;
    if (!leavingForeground) return;
    const bound = this.boundDraft;
    if (bound === undefined || bound.session.isCleared()) return;
    const entryId = this.entry?.id ?? '';
    const currentKey = entryId.length > 0 ? genUiDraftKey(this.sessionId, entryId) : '';
    if (currentKey === this.boundKey) {
      bound.meta.onlineProp = this.online;
    }
    const nowOnline = this.isHostOnlineFor(bound.meta);
    bound.session.setOnline(nowOnline, false);
    void bound.session.flushPendingOrOwed();
  }

  aboutToAppear(): void {
    this.inBackground = !this.hostForeground || this.appInactive;
    this.openDraftSession();
  }

  aboutToDisappear(): void {
    this.disposeBoundDraft(true);
    this.boundKey = '';
    this.pendingActions.dispose();
    if (this.hostPort !== null) {
      try { this.hostPort.close(); } catch { /* ignore */ }
      this.hostPort = null;
    }
    this.lastWebStateJson = '';
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('genui');
  }

  private isSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`genui:${key}`);
  }

  syncFromEntry(): void {
    const entryId = this.entry?.id ?? '';
    const nextKey = entryId.length > 0 ? genUiDraftKey(this.sessionId, entryId) : '';
    if (nextKey !== this.boundKey) {
      this.disposeBoundDraft(true);
      this.pendingActions.reset();
      this.activeTabByNode = {};
      this.htmlDynamicHeight = 0;
      if (this.hostPort !== null) {
        try { this.hostPort.close(); } catch { /* ignore */ }
        this.hostPort = null;
      }
      this.lastWebStateJson = '';
      this.openDraftSession();
      if (this.entry?.mode === 'html' && (this.entry.html?.length ?? 0) > 0) {
        try { this.webController.loadUrl('https://genui.invalid/'); } catch { /* ignore */ }
      }
      return;
    }
    const bound = this.ensureActiveDraftSession(true);
    if (bound !== undefined) {
      bound.meta.fallbackEntry = this.entry;
      bound.meta.onlineProp = this.online;
      bound.meta.save = this.onSaveState;
      bound.meta.readLiveEntry = this.readLiveEntry;
      const current = this.latestEntryFor(bound.meta, true) ?? this.entry;
      bound.session.syncRemote(parseGenUiStateJson(current.stateJson), current.status);
      const nextDraft = bound.session.currentDraft();
      const nextJson = JSON.stringify(nextDraft);
      if (nextJson !== this.stateJson) {
        this.stateJson = nextJson;
      }
      this.pushStateToWeb(nextDraft);
      this.terminalLocked = bound.session.isTerminalSettled();
      bound.session.setOnline(this.isHostOnlineFor(bound.meta));
    }
    if (this.entry.artifactId !== undefined && this.entry.artifactId.length > 0) {
      this.promotedId = this.entry.artifactId;
    }
  }

  private attachGenUiPort(): void {
    try {
      if (this.hostPort !== null) {
        try { this.hostPort.close(); } catch { /* ignore */ }
      }
      const ports = this.webController.createWebMessagePorts();
      const port = ports[0];
      this.hostPort = port;
      port.onMessageEvent((msg: webview.WebMessage): void => {
        if (this.hostPort !== port) return;
        if (typeof msg === 'string') {
          this.handleBridgeMessage(msg);
        }
      });
      this.webController.postMessage('__kettu_genui_port__', [ports[1]], '*');
      this.pushStateToWeb(parseGenUiStateJson(this.stateJson));
    } catch {
      // Non-fatal if ArkWeb message port is unavailable.
    }
  }

  private handleBridgeMessage(rawJson: string): void {
    let parsed: GenUiBridgeMessage = {};
    try {
      parsed = JSON.parse(rawJson) as GenUiBridgeMessage;
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    if (parsed.type === 'resize' && typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
      const clamped = Math.max(160, Math.min(600, Math.ceil(parsed.height)));
      if (clamped !== this.htmlDynamicHeight) {
        this.htmlDynamicHeight = clamped;
      }
      return;
    }
    if (parsed.type !== 'saveState' && parsed.type !== 'submit' && parsed.type !== 'dismiss') return;
    const syncWebOnReopen = parsed.type === 'dismiss' || (parsed.type === 'submit' && parsed.state === undefined);
    this.ensureActiveDraftSession(syncWebOnReopen);
    if (this.isLocked()) return;
    if (this.pendingActions.isGroupPending('genui')) return;
    if (parsed.type === 'saveState') {
      if (parsed.state === undefined || parsed.state === null || typeof parsed.state !== 'object' || Array.isArray(parsed.state)) {
        return;
      }
      this.applyHtmlBridgeState(genUiStateValues(parsed.state), false);
      return;
    }
    if (parsed.type === 'submit') {
      if (parsed.state === null) {
        // Older cards use null to submit an empty form.
        this.applyHtmlBridgeState({}, true);
      } else if (parsed.state !== undefined) {
        if (typeof parsed.state !== 'object' || Array.isArray(parsed.state)) return;
        this.applyHtmlBridgeState(genUiStateValues(parsed.state), true);
      }
      const act = typeof parsed.action === 'string' && parsed.action.length > 0 ? parsed.action : 'submit';
      void this.triggerSubmit(act, parsed.label, parsed.summary);
      return;
    }
    if (parsed.type === 'dismiss') {
      void this.triggerDismiss();
    }
  }

  private preparedHtml(): string {
    this.lastWebStateJson = stableGenUiStateJson(parseGenUiStateJson(this.stateJson));
    return buildGenUiHtmlDocument(
      this.entry.html ?? '',
      this.stateJson,
      !this.online || this.isLocked(),
      this.palette,
      this.isDark,
    );
  }

  private gapPx(node: GenUiNode): number {
    if (node.gap !== undefined) return node.gap;
    if (node.gapSize === 'sm') return 6;
    if (node.gapSize === 'lg') return 14;
    if (node.gapSize === 'md') return 10;
    return 8;
  }

  private badgeFg(tone?: string): string {
    if (tone === 'danger') return this.palette.dangerStrong;
    if (tone === 'success' || tone === 'ok') return this.palette.success;
    if (tone === 'warning' || tone === 'warn') return this.palette.warning;
    if (tone === 'fox' || tone === 'accent' || tone === 'info') return this.palette.control;
    return this.palette.ink2;
  }

  private badgeBg(tone?: string): string {
    if (tone === 'danger') return this.palette.dangerTint;
    if (tone === 'success' || tone === 'ok') return this.palette.successTint;
    if (tone === 'warning' || tone === 'warn') return this.palette.warningTint;
    if (tone === 'fox' || tone === 'accent' || tone === 'info') return this.palette.controlTint;
    return this.palette.subtle;
  }

  private copyGenUiText(text: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
      showAppToast(requestStrings(this.lang).copied, '', undefined, 'check', 1.6);
    } catch { /* ignore */ }
  }

  private handleGenUiAction(
    actionId: string,
    label?: string,
    summary?: string,
    summaryTemplate?: string,
    behavior?: string,
    copyText?: string,
  ): void {
    if (behavior === 'reset') {
      this.resetState();
      return;
    }
    if (behavior === 'copy') {
      const txt = interpolateGenUiTemplate(copyText, this.stateMap()) ?? copyText ?? '';
      if (txt.length > 0) this.copyGenUiText(txt);
      return;
    }
    const resolvedSummary = summary ?? interpolateGenUiTemplate(summaryTemplate, this.stateMap());
    void this.triggerSubmit(actionId, label, resolvedSummary);
  }

  private openDatePickerFor(node: GenUiNode): void {
    if (!this.online || this.isLocked() || node.disabled === true || node.bind === undefined) return;
    const bindKey = node.bind;
    const selected = parseIsoDate(this.readString(bindKey)) ?? new Date();
    const start = parseIsoDate(node.minDate) ?? new Date(1970, 0, 1);
    const end = parseIsoDate(node.maxDate) ?? new Date(2100, 11, 31);
    DatePickerDialog.show({
      start,
      end,
      selected,
      onDateAccept: (value: Date): void => {
        this.writeKey(bindKey, formatIsoDate(value));
      },
    });
  }

  private chartMax(points: GenUiChartPoint[]): number {
    let maxVal = 0;
    for (let i = 0; i < points.length; i++) {
      const v = Math.abs(points[i].value);
      if (v > maxVal) maxVal = v;
    }
    return maxVal > 0 ? maxVal : 1;
  }

  private chartTotal(points: GenUiChartPoint[]): number {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
      if (points[i].value > 0) sum += points[i].value;
    }
    return sum > 0 ? sum : 1;
  }

  private chartColor(pt: GenUiChartPoint, idx: number): string {
    if (pt.color !== undefined && pt.color.length > 0) return pt.color;
    if (pt.tone === 'ok' || pt.tone === 'success') return this.palette.ok;
    if (pt.tone === 'warn' || pt.tone === 'warning') return this.palette.warning;
    if (pt.tone === 'danger') return this.palette.danger;
    if (pt.tone === 'fox' || pt.tone === 'accent') return this.palette.control;
    return GENUI_CHART_COLORS[idx % GENUI_CHART_COLORS.length];
  }

  private stateMap(): GenUiStateMap {
    return parseGenUiStateJson(this.stateJson);
  }

  private readString(key?: string, fallback: string = ''): string {
    if (key === undefined || key.length === 0) return fallback;
    const val: GenUiStateScalar | undefined = this.stateMap()[key];
    if (val === undefined || val === null) return fallback;
    return String(val);
  }

  private readBool(key?: string): boolean {
    if (key === undefined || key.length === 0) return false;
    return this.stateMap()[key] === true;
  }

  private readNumber(key?: string, fallback: number = 0): number {
    if (key === undefined || key.length === 0) return fallback;
    const val: GenUiStateScalar | undefined = this.stateMap()[key];
    return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  }

  private readList(key?: string): string[] {
    if (key === undefined || key.length === 0) return [];
    const val: GenUiStateScalar | undefined = this.stateMap()[key];
    if (!Array.isArray(val)) return [];
    const out: string[] = [];
    for (let i = 0; i < val.length; i++) {
      if (typeof val[i] === 'string') out.push(val[i]);
    }
    return out;
  }

  private writeKey(key: string, value: GenUiStateScalar): void {
    const bound = this.ensureActiveDraftSession(true);
    if (this.isLocked()) return;
    if (bound !== undefined) {
      bound.meta.onlineProp = this.online;
      bound.session.setOnline(this.isHostOnlineFor(bound.meta), false);
      const next = bound.session.editField(key, value);
      if (next !== null) {
        this.stateJson = JSON.stringify(next);
      }
      return;
    }
    const next = this.stateMap();
    next[key] = value;
    this.stateJson = JSON.stringify(next);
  }

  private isSettled(): boolean {
    const status = this.settledEntry().status;
    return status === 'submitted' || status === 'dismissed' ||
      status === 'expired' || status === 'error';
  }

  private isLocked(): boolean {
    const session = this.draftSession;
    return this.isSettled() || this.terminalLocked ||
      (session !== undefined && !session.isCleared() && session.isTerminalSettled());
  }

  private async triggerSubmit(action: string, label?: string, summary?: string): Promise<void> {
    const bound = this.ensureActiveDraftSession(true);
    if (bound !== undefined) {
      bound.meta.onlineProp = this.online;
    }
    if (!this.online || this.isLocked() || this.pendingActions.isGroupPending('genui')) return;
    const session = bound?.session;
    const boundMeta = bound?.meta;
    const actionBoundKey = this.boundKey;
    const submitEntryId = boundMeta?.entryId ?? this.entry.id;
    const submitState = session !== undefined ? session.currentDraft() : this.stateMap();
    const submitAction = this.onSubmitAction;
    const stillCurrent = (): boolean =>
      this.draftSession === session && this.boundKey === actionBoundKey && !(session?.isCleared() ?? false);
    session?.beginTerminalAction();
    if (session !== undefined && boundMeta !== undefined) {
      session.setOnline(this.isHostOnlineFor(boundMeta), false);
    }
    let succeeded = false;
    let ended = false;
    const res = await this.pendingActions.run(
      `genui:submit:${action}`,
      async (): Promise<void> => {
        const result = await submitAction(submitEntryId, action, submitState, label, summary);
        succeeded = result !== false;
        if (succeeded) {
          if (stillCurrent()) {
            this.terminalLocked = true;
          }
          if (ended && !(session?.isCleared() ?? false)) {
            session?.endTerminalAction(true);
          }
        }
      },
      {
        groupKey: 'genui',
        onError: (err: Error, timedOut: boolean): void => {
          if (stillCurrent()) {
            showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
          }
        },
      },
    );
    if (res.status !== 'deduped') {
      ended = true;
      if (succeeded && stillCurrent()) {
        this.terminalLocked = true;
      }
      if (session !== undefined && boundMeta !== undefined && !session.isCleared()) {
        if (this.boundDraft?.meta === boundMeta) {
          boundMeta.onlineProp = this.online;
        }
        session.setOnline(this.isHostOnlineFor(boundMeta), false);
      }
      session?.endTerminalAction(succeeded);
    }
  }

  private async triggerDismiss(): Promise<void> {
    const bound = this.ensureActiveDraftSession(true);
    if (bound !== undefined) {
      bound.meta.onlineProp = this.online;
    }
    if (!this.online || this.isLocked() || this.pendingActions.isGroupPending('genui')) return;
    const session = bound?.session;
    const boundMeta = bound?.meta;
    const actionBoundKey = this.boundKey;
    const dismissEntryId = boundMeta?.entryId ?? this.entry.id;
    const dismissAction = this.onDismiss;
    const stillCurrent = (): boolean =>
      this.draftSession === session && this.boundKey === actionBoundKey && !(session?.isCleared() ?? false);
    session?.beginTerminalAction();
    if (session !== undefined && boundMeta !== undefined) {
      session.setOnline(this.isHostOnlineFor(boundMeta), false);
    }
    let succeeded = false;
    let ended = false;
    const res = await this.pendingActions.run(
      'genui:dismiss',
      async (): Promise<void> => {
        const result = await dismissAction(dismissEntryId);
        succeeded = result !== false;
        if (succeeded) {
          if (stillCurrent()) {
            this.terminalLocked = true;
          }
          if (ended && !(session?.isCleared() ?? false)) {
            session?.endTerminalAction(true);
          }
        }
      },
      {
        groupKey: 'genui',
        onError: (err: Error, timedOut: boolean): void => {
          if (stillCurrent()) {
            showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
          }
        },
      },
    );
    if (res.status !== 'deduped') {
      ended = true;
      if (succeeded && stillCurrent()) {
        this.terminalLocked = true;
      }
      if (session !== undefined && boundMeta !== undefined && !session.isCleared()) {
        if (this.boundDraft?.meta === boundMeta) {
          boundMeta.onlineProp = this.online;
        }
        session.setOnline(this.isHostOnlineFor(boundMeta), false);
      }
      session?.endTerminalAction(succeeded);
    }
  }

  private async triggerPromote(): Promise<void> {
    if (!this.online) return;
    const session = this.draftSession;
    const actionBoundKey = this.boundKey;
    const promoteEntryId = this.boundDraft?.meta.entryId ?? this.entry.id;
    const promoteAction = this.onPromote;
    const stillCurrent = (): boolean =>
      this.draftSession === session && this.boundKey === actionBoundKey && !(session?.isCleared() ?? false);
    await this.pendingActions.run(
      'genui:promote',
      async (): Promise<void> => {
        const id = await promoteAction(promoteEntryId);
        if (id !== undefined && id.length > 0 && stillCurrent()) {
          this.promotedId = id;
        }
      },
      {
        groupKey: 'genui',
        onError: (err: Error, timedOut: boolean): void => {
          if (stillCurrent()) {
            showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
          }
        },
      },
    );
  }

  private resetState(): void {
    const bound = this.ensureActiveDraftSession(true);
    if (this.isLocked()) return;
    const initial = parseGenUiStateJson(this.settledEntry().initialStateJson);
    if (bound !== undefined) {
      bound.meta.onlineProp = this.online;
      bound.session.setOnline(this.isHostOnlineFor(bound.meta), false);
      const next = bound.session.resetState(initial);
      if (next !== null) {
        this.stateJson = JSON.stringify(next);
      }
      return;
    }
    this.stateJson = JSON.stringify(initial);
    if (this.online) {
      void this.onSaveState(this.entry.id, initial);
    }
  }

  private displayTitle(): string {
    return this.entry.title.length > 0 ? this.entry.title : yuyuUiCopy(this.lang).genUiFallbackTitle;
  }

  private settledLineText(): string {
    const s = requestStrings(this.lang);
    const current = this.settledEntry();
    const title = this.displayTitle();
    if (current.status === 'dismissed') return `${title} · ${s.genUiDismissed}`;
    if (current.status === 'expired') return `${title} · ${s.genUiExpired}`;
    if (current.status === 'error') {
      return current.error !== undefined && current.error.length > 0
        ? `${title} · ${current.error}`
        : `${title} · ${s.genUiError}`;
    }
    const summary = current.submission?.summary ?? current.submission?.label ?? '';
    return summary.length > 0 ? `${title} · ${summary}` : `${title} · ${s.genUiSubmitted}`;
  }

  private htmlHeight(): number {
    const raw = this.htmlDynamicHeight > 0 ? this.htmlDynamicHeight : (this.entry.height ?? 300);
    return Math.max(160, Math.min(600, raw));
  }

  @Builder
  private SpecNode(node: GenUiNode, pathKey: string) {
    if (node.type === 'stack' && node.direction === 'horizontal') {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
        ForEach(node.children ?? [], (child: GenUiNode, idx: number) => {
          Column() {
            this.SpecNode(child, `${pathKey}.h${idx}`);
          }
          .margin({ right: this.gapPx(node), bottom: 6 });
        }, (_c: GenUiNode, idx: number): string => `${pathKey}.h${idx}`);
      }
      .width('100%');
    } else if (node.type === 'stack' || node.type === 'vstack' || node.type === 'column' || node.type === 'section') {
      Column({ space: this.gapPx(node) }) {
        if (node.title !== undefined && node.title.length > 0) {
          Text(node.title)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .width('100%');
        }
        ForEach(node.children ?? [], (child: GenUiNode, idx: number) => {
          this.SpecNode(child, `${pathKey}.${idx}`);
        }, (_c: GenUiNode, idx: number): string => `${pathKey}.${idx}`);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'grid') {
      Column({ space: this.gapPx(node) }) {
        ForEach(chunkGenUiChildren(node.children ?? [], node.columns ?? 2), (rowNodes: GenUiNode[], rIdx: number) => {
          Row({ space: this.gapPx(node) }) {
            ForEach(rowNodes, (child: GenUiNode, cIdx: number) => {
              Column() {
                this.SpecNode(child, `${pathKey}.g${rIdx}_${cIdx}`);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
            }, (_c: GenUiNode, cIdx: number): string => `${pathKey}.g${rIdx}_${cIdx}`);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }, (_r: GenUiNode[], rIdx: number): string => `${pathKey}.gr${rIdx}`);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'row' || node.type === 'hstack') {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
        ForEach(node.children ?? [], (child: GenUiNode, idx: number) => {
          Column() {
            this.SpecNode(child, `${pathKey}.r${idx}`);
          }
          .margin({ right: this.gapPx(node), bottom: 6 });
        }, (_c: GenUiNode, idx: number): string => `${pathKey}.r${idx}`);
      }
      .width('100%');
    } else if (node.type === 'card' || node.type === 'box') {
      Column({ space: 8 }) {
        if (node.title !== undefined && node.title.length > 0) {
          Text(node.title)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        ForEach(node.children ?? [], (child: GenUiNode, idx: number) => {
          this.SpecNode(child, `${pathKey}.c${idx}`);
        }, (_c: GenUiNode, idx: number): string => `${pathKey}.c${idx}`);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(10)
      .backgroundColor(this.palette.subtle)
      .borderRadius(11);
    } else if (node.type === 'heading' || node.type === 'title') {
      Text(node.text ?? node.title ?? '')
        .fontSize(scaledFont(15.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .width('100%');
    } else if (node.type === 'text' || node.type === 'paragraph') {
      Text(node.text ?? '')
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(node.tone === 'muted' ? this.palette.ink3 : this.palette.ink2)
        .width('100%');
    } else if (node.type === 'markdown') {
      MarkdownText({
        blocks: parseMarkdown(node.text ?? ''),
        onOpenArtifactLink: this.onOpenArtifactLink,
        palette: this.palette,
        language: this.lang,
        textSizeIndex: this.textSizeIndex,
      });
    } else if (node.type === 'badge' || node.type === 'pill') {
      Text(node.label ?? node.text ?? '')
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.badgeFg(node.tone))
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .backgroundColor(this.badgeBg(node.tone))
        .borderRadius(999);
    } else if (node.type === 'divider') {
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
    } else if (node.type === 'metric' || node.type === 'stat') {
      Column({ space: 2 }) {
        if (node.label !== undefined) {
          Text(node.label)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        Text(`${node.prefix ?? ''}${node.bind !== undefined ? this.readString(node.bind, node.value ?? '') : (node.value ?? node.text ?? '')}${node.suffix ?? ''}`)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (node.delta !== undefined && node.delta.length > 0) {
          Text(node.delta)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(node.deltaTone === 'up' ? this.palette.ok
              : (node.deltaTone === 'down' ? this.palette.danger : this.palette.ink3));
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .backgroundColor(this.palette.subtle)
      .borderRadius(10);
    } else if (node.type === 'progress') {
      Column({ space: 4 }) {
        if (node.label !== undefined) {
          Text(node.label)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
        Progress({
          value: Math.max(0, Math.min(node.max ?? 100, node.bind !== undefined ? this.readNumber(node.bind, 0) : (node.progress ?? 0))),
          total: node.max ?? 100,
          type: ProgressType.Linear,
        })
          .width('100%')
          .color(this.palette.control)
          .backgroundColor(this.palette.track);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'chart') {
      Column({ space: 7 }) {
        if (node.title !== undefined && node.title.length > 0) {
          Text(node.title)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .width('100%');
        }
        if (node.chartType === 'donut') {
          Column({ space: 8 }) {
            Row({ space: 2 }) {
              ForEach(node.chartData ?? [], (pt: GenUiChartPoint, idx: number) => {
                Column()
                  .height(14)
                  .layoutWeight(Math.max(1, pt.value))
                  .backgroundColor(this.chartColor(pt, idx))
                  .borderRadius(3)
                  .onClick((): void => {
                    if (node.bindSelected !== undefined && this.online && !this.isLocked()) {
                      this.writeKey(node.bindSelected, pt.label);
                    }
                  });
              }, (pt: GenUiChartPoint, idx: number): string => `${pathKey}.dn.${idx}.${pt.label}`);
            }
            .width('100%');

            Column({ space: 4 }) {
              ForEach(node.chartData ?? [], (pt: GenUiChartPoint, idx: number) => {
                Row({ space: 7 }) {
                  Column()
                    .width(9)
                    .height(9)
                    .borderRadius(4.5)
                    .backgroundColor(this.chartColor(pt, idx));
                  Text(pt.label)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                      ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(`${pt.value}${node.unit ?? ''} (${Math.round((pt.value / this.chartTotal(node.chartData ?? [])) * 100)}%)`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .padding({ left: 6, right: 6, top: 3, bottom: 3 })
                .borderRadius(7)
                .backgroundColor(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                  ? this.palette.controlTint : Color.Transparent)
                .onClick((): void => {
                  if (node.bindSelected !== undefined && this.online && !this.isLocked()) {
                    this.writeKey(node.bindSelected, pt.label);
                  }
                });
              }, (pt: GenUiChartPoint, idx: number): string => `${pathKey}.dl.${idx}.${pt.label}`);
            }
            .width('100%');
          }
          .width('100%');
        } else if (node.chartType === 'line') {
          Column({ space: 6 }) {
            Row({ space: 6 }) {
              ForEach(node.chartData ?? [], (pt: GenUiChartPoint, idx: number) => {
                Column({ space: 4 }) {
                  Text(`${pt.value}${node.unit ?? ''}`)
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                  Stack({ alignContent: Alignment.Bottom }) {
                    Column()
                      .width(3)
                      .height(Math.max(6, Math.round((Math.abs(pt.value) / this.chartMax(node.chartData ?? [])) * 76)))
                      .backgroundColor(this.chartColor(pt, idx))
                      .borderRadius(1.5);
                    Column()
                      .width(8)
                      .height(8)
                      .borderRadius(4)
                      .backgroundColor(this.chartColor(pt, idx))
                      .margin({ bottom: Math.max(2, Math.round((Math.abs(pt.value) / this.chartMax(node.chartData ?? [])) * 76) - 4) });
                  }
                  .width('100%')
                  .height(84);
                  Text(pt.label)
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontColor(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                      ? this.palette.control : this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center)
                .padding({ top: 4, bottom: 4 })
                .borderRadius(8)
                .backgroundColor(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                  ? this.palette.controlTint : Color.Transparent)
                .onClick((): void => {
                  if (node.bindSelected !== undefined && this.online && !this.isLocked()) {
                    this.writeKey(node.bindSelected, pt.label);
                  }
                });
              }, (pt: GenUiChartPoint, idx: number): string => `${pathKey}.ln.${idx}.${pt.label}`);
            }
            .width('100%')
            .alignItems(VerticalAlign.Bottom);
          }
          .width('100%');
        } else {
          Column({ space: 6 }) {
            ForEach(node.chartData ?? [], (pt: GenUiChartPoint, idx: number) => {
              Column({ space: 3 }) {
                Row() {
                  Text(pt.label)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                      ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(`${pt.value}${node.unit ?? ''}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                .width('100%');
                Stack({ alignContent: Alignment.Start }) {
                  Column()
                    .width('100%')
                    .height(8)
                    .borderRadius(4)
                    .backgroundColor(this.palette.track);
                  Column()
                    .width(`${Math.max(3, Math.round((Math.abs(pt.value) / this.chartMax(node.chartData ?? [])) * 100))}%`)
                    .height(8)
                    .borderRadius(4)
                    .backgroundColor(this.chartColor(pt, idx));
                }
                .width('100%');
              }
              .width('100%')
              .padding({ left: 6, right: 6, top: 4, bottom: 4 })
              .borderRadius(8)
              .backgroundColor(node.bindSelected !== undefined && this.readString(node.bindSelected) === pt.label
                ? this.palette.controlTint : Color.Transparent)
              .onClick((): void => {
                if (node.bindSelected !== undefined && this.online && !this.isLocked()) {
                  this.writeKey(node.bindSelected, pt.label);
                }
              });
            }, (pt: GenUiChartPoint, idx: number): string => `${pathKey}.br.${idx}.${pt.label}`);
          }
          .width('100%');
        }
      }
      .width('100%')
      .padding(10)
      .backgroundColor(this.palette.subtle)
      .borderRadius(10)
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'callout' || node.type === 'alert') {
      Column({ space: 3 }) {
        if (node.title !== undefined && node.title.length > 0) {
          Text(node.title)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.badgeFg(node.tone));
        }
        if ((node.text ?? node.description ?? '').length > 0) {
          Text(node.text ?? node.description ?? '')
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(10)
      .backgroundColor(this.badgeBg(node.tone))
      .borderRadius(10);
    } else if (node.type === 'code') {
      Text(node.code ?? node.text ?? '')
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .padding(10)
        .backgroundColor(this.palette.codeBlock)
        .borderRadius(10)
        .width('100%');
    } else if (node.type === 'kv') {
      if ((node.kvItems?.length ?? 0) > 0) {
        Column({ space: 5 }) {
          ForEach(node.kvItems ?? [], (kv: GenUiKvItem, idx: number) => {
            Row({ space: 8 }) {
              Text(kv.label)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width(96);
              Text(kv.value)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(kv.mono === true ? MONO_FONT_FAMILY : '')
                .fontColor(this.palette.ink)
                .layoutWeight(1);
            }
            .width('100%');
          }, (_kv: GenUiKvItem, idx: number): string => `${pathKey}.kv${idx}`);
        }
        .width('100%')
        .padding(10)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10);
      }
    } else if (node.type === 'table') {
      if ((node.tableColumns?.length ?? 0) > 0) {
        Column({ space: 4 }) {
          Row({ space: 6 }) {
            ForEach(node.tableColumns ?? [], (col: GenUiTableColumn) => {
              Text(col.label)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .layoutWeight(1)
                .maxLines(1);
            }, (col: GenUiTableColumn): string => `${pathKey}.th.${col.key}`);
          }
          .width('100%')
          .padding({ bottom: 4 })
          .border({ width: { bottom: 0.5 }, color: this.palette.line });

          ForEach(node.tableRows ?? [], (r: Record<string, string>, rIdx: number) => {
            Row({ space: 6 }) {
              ForEach(node.tableColumns ?? [], (col: GenUiTableColumn) => {
                Text(r[col.key] ?? '')
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1)
                  .maxLines(2);
              }, (col: GenUiTableColumn): string => `${pathKey}.tr${rIdx}.${col.key}`);
            }
            .width('100%')
            .padding({ top: 3, bottom: 3 });
          }, (_r: Record<string, string>, rIdx: number): string => `${pathKey}.tr${rIdx}`);
        }
        .width('100%')
        .padding(10)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10);
      }
    } else if (node.type === 'date_picker') {
      Column({ space: 4 }) {
        if (node.label !== undefined && node.label.length > 0) {
          Text(node.label)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'calendar', iconSize: 15, tint: this.palette.ink3 });
          Text(this.readString(node.bind, node.value ?? '').length > 0
            ? this.readString(node.bind, node.value ?? '')
            : (node.placeholder ?? 'YYYY-MM-DD'))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.readString(node.bind, node.value ?? '').length > 0 ? this.palette.ink : this.palette.faint)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 11, right: 11, top: 9, bottom: 9 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .opacity(this.online && !this.isLocked() && node.disabled !== true ? 1 : 0.55)
        .onClick((): void => this.openDatePickerFor(node));
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'input' || node.type === 'text_input' || node.type === 'number_input') {
      Column({ space: 4 }) {
        if (node.label !== undefined && node.label.length > 0) {
          Text(node.label)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        if (node.multiline === true) {
          TextArea({
            text: this.readString(node.bind, node.value ?? ''),
            placeholder: node.placeholder ?? '',
          })
            .id(this.genUiFieldId(node))
            .placeholderColor(this.palette.faint)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .constraintSize({ minHeight: 56, maxHeight: 140 })
            .enabled(this.online && !this.isLocked() && node.disabled !== true)
            .onFocus((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldFocus(id);
            })
            .onBlur((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldBlur(id);
            })
            .onDisAppear((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldBlur(id);
            })
            .onChange((val: string): void => {
              if (node.bind !== undefined) this.writeKey(node.bind, val);
            });
        } else {
          TextInput({
            text: this.readString(node.bind, node.value ?? ''),
            placeholder: node.placeholder ?? '',
          })
            .id(this.genUiFieldId(node))
            .placeholderColor(this.palette.faint)
            .type(node.type === 'number_input' ? InputType.NUMBER_DECIMAL : InputType.Normal)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(this.online && !this.isLocked() && node.disabled !== true)
            .onFocus((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldFocus(id);
            })
            .onBlur((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldBlur(id);
            })
            .onDisAppear((): void => {
              const id = this.genUiFieldId(node);
              if (id.length > 0) this.onFieldBlur(id);
            })
            .onChange((val: string): void => {
              if (node.bind !== undefined) {
                if (node.type === 'number_input') {
                  const n = Number(val);
                  this.writeKey(node.bind, Number.isFinite(n) && val.trim().length > 0 ? n : val);
                } else {
                  this.writeKey(node.bind, val);
                }
              }
            });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'textarea') {
      Column({ space: 4 }) {
        if (node.label !== undefined && node.label.length > 0) {
          Text(node.label)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        TextArea({
          text: this.readString(node.bind, node.value ?? ''),
          placeholder: node.placeholder ?? '',
        })
          .id(this.genUiFieldId(node))
          .placeholderColor(this.palette.faint)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .constraintSize({ minHeight: 56, maxHeight: 140 })
          .enabled(this.online && !this.isLocked() && node.disabled !== true)
          .onFocus((): void => {
            const id = this.genUiFieldId(node);
            if (id.length > 0) this.onFieldFocus(id);
          })
          .onBlur((): void => {
            const id = this.genUiFieldId(node);
            if (id.length > 0) this.onFieldBlur(id);
          })
          .onDisAppear((): void => {
            const id = this.genUiFieldId(node);
            if (id.length > 0) this.onFieldBlur(id);
          })
          .onChange((val: string): void => {
            if (node.bind !== undefined) this.writeKey(node.bind, val);
          });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'toggle' || node.type === 'switch' || node.type === 'checkbox') {
      Row({ space: 8 }) {
        Text(node.label ?? node.text ?? '')
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Toggle({ type: ToggleType.Switch, isOn: this.readBool(node.bind) })
          .selectedColor(this.palette.switchOn)
          .enabled(this.online && !this.isLocked() && node.disabled !== true)
          .onChange((isOn: boolean): void => {
            if (node.bind !== undefined) this.writeKey(node.bind, isOn);
          });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
    } else if (node.type === 'segmented') {
      Column({ space: 5 }) {
        if (node.label !== undefined && node.label.length > 0) {
          Text(node.label)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        if ((node.options?.length ?? 0) > 0) {
          Row({ space: 4 }) {
            ForEach(node.options ?? [], (opt: GenUiOption) => {
              Text(opt.label)
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(this.readString(node.bind) === opt.value ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.readString(node.bind) === opt.value ? this.palette.ink : this.palette.ink3)
                .padding({ top: 6, bottom: 6, left: 4, right: 4 })
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .backgroundColor(this.readString(node.bind) === opt.value ? this.palette.card : Color.Transparent)
                .borderRadius(8)
                .onClick((): void => {
                  if (!this.online || this.isLocked() || node.disabled === true || node.bind === undefined) return;
                  this.writeKey(node.bind, opt.value);
                });
            }, (opt: GenUiOption): string => `${pathKey}.seg.${opt.value}`);
          }
          .width('100%')
          .padding(3)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'select' || node.type === 'radio' || node.type === 'radio_group' ||
      node.type === 'multiselect' || node.type === 'checkbox_group') {
      Column({ space: 5 }) {
        if (node.label !== undefined && node.label.length > 0) {
          Text(node.label)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        ForEach(node.options ?? [], (opt: GenUiOption) => {
          Row({ space: 8 }) {
            RequestChoiceMark({
              multi: node.type === 'multiselect' || node.type === 'checkbox_group',
              checked: (node.type === 'multiselect' || node.type === 'checkbox_group')
                ? this.readList(node.bind).includes(opt.value)
                : this.readString(node.bind) === opt.value,
              palette: this.palette,
            });
            Column({ space: 1 }) {
              Text(opt.label)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink);
              if (opt.description !== undefined && opt.description.length > 0) {
                Text(opt.description)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .padding({ left: 8, right: 8, top: 7, bottom: 7 })
          .borderRadius(9)
          .backgroundColor(((node.type === 'multiselect' || node.type === 'checkbox_group')
            ? this.readList(node.bind).includes(opt.value)
            : this.readString(node.bind) === opt.value)
            ? this.palette.controlTint : Color.Transparent)
          .onClick((): void => {
            if (!this.online || this.isLocked() || node.disabled === true || node.bind === undefined) return;
            if (node.type === 'multiselect' || node.type === 'checkbox_group') {
              const cur = this.readList(node.bind);
              const next = cur.includes(opt.value)
                ? cur.filter((v: string): boolean => v !== opt.value)
                : cur.concat([opt.value]);
              this.writeKey(node.bind, next);
            } else {
              this.writeKey(node.bind, opt.value);
            }
          });
        }, (opt: GenUiOption): string => `${pathKey}.opt.${opt.value}`);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (node.type === 'slider') {
      Column({ space: 4 }) {
        Row() {
          Text(node.label ?? '')
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
          Text(`${this.readNumber(node.bind, node.min ?? 0)}${node.unit ?? ''}`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink);
        }
        .width('100%');
        Slider({
          value: this.readNumber(node.bind, node.min ?? 0),
          min: node.min ?? 0,
          max: node.max ?? 100,
          step: node.step ?? 1,
        })
          .selectedColor(this.palette.control)
          .enabled(this.online && !this.isLocked() && node.disabled !== true)
          .onChange((val: number): void => {
            if (node.bind !== undefined) this.writeKey(node.bind, val);
          });
      }
      .width('100%');
    } else if (node.type === 'tabs') {
      if ((node.tabs?.length ?? 0) > 0) {
        Column({ space: 8 }) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(node.tabs ?? [], (tab: GenUiTabItem, idx: number) => {
              Text(tab.label)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight((this.activeTabByNode[pathKey] ?? 0) === idx ? FontWeight.Medium : FontWeight.Normal)
                .fontColor((this.activeTabByNode[pathKey] ?? 0) === idx ? this.palette.control : this.palette.ink2)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .margin({ right: 6, bottom: 6 })
                .backgroundColor((this.activeTabByNode[pathKey] ?? 0) === idx ? this.palette.controlTint : this.palette.subtle)
                .borderRadius(9)
                .onClick((): void => {
                  const next: Record<string, number> = {};
                  const keys = Object.keys(this.activeTabByNode);
                  for (let k = 0; k < keys.length; k++) next[keys[k]] = this.activeTabByNode[keys[k]];
                  next[pathKey] = idx;
                  this.activeTabByNode = next;
                });
            }, (tab: GenUiTabItem, idx: number): string => `${pathKey}.t${tab.id}-${idx}`);
          }
          .width('100%');

          ForEach((node.tabs ?? [])[this.activeTabByNode[pathKey] ?? 0]?.children ?? [], (child: GenUiNode, idx: number) => {
            this.SpecNode(child, `${pathKey}.tb${this.activeTabByNode[pathKey] ?? 0}.${idx}`);
          }, (_c: GenUiNode, idx: number): string => `${pathKey}.tb${this.activeTabByNode[pathKey] ?? 0}.${idx}`);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    } else if (node.type === 'button') {
      Button(node.label ?? node.text ?? requestStrings(this.lang).genUiSubmitAction)
        .height(36)
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(node.variant === 'danger' ? this.palette.danger
          : (node.variant === 'secondary' || node.variant === 'ghost' ? this.palette.ink : this.palette.primaryInk))
        .backgroundColor(node.variant === 'danger' ? this.palette.dangerTint
          : (node.variant === 'secondary' || node.variant === 'ghost' ? this.palette.subtle : this.palette.primaryBg))
        .borderRadius(10)
        .padding({ left: 14, right: 14 })
        .enabled((node.behavior === 'copy' || node.behavior === 'reset' || this.online) &&
          !this.isBusy() && !this.isLocked() && node.disabled !== true)
        .onClick((): void => {
          this.handleGenUiAction(
            node.actionId ?? node.action ?? 'submit',
            node.label ?? node.text,
            undefined,
            node.summaryTemplate,
            node.behavior,
            node.copyText,
          );
        });
    } else {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'info', iconSize: 14, tint: this.palette.ink3 });
        Text(requestStrings(this.lang).genUiUnsupportedBlock.replace('{type}', node.type || 'unknown'))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .borderRadius(10)
      .border({ width: 0.75, style: BorderStyle.Dashed, color: this.palette.line });
    }
  }

  build() {
    if (this.isSettled()) {
      RequestDoneLine({
        icon: this.settledEntry().status === 'submitted'
          ? 'check-circle'
          : (this.settledEntry().status === 'error' ? 'alert-circle' : 'x-circle'),
        tone: this.settledEntry().status === 'submitted'
          ? 'ok'
          : (this.settledEntry().status === 'error' ? 'danger' : 'muted'),
        text: this.settledLineText(),
        deviceName: this.settledEntry().device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            RequestAgentHeading({
              icon: 'sliders',
              title: this.displayTitle(),
              badgeText: this.entry.status === 'waiting' && this.entry.interaction === 'blocking'
                ? requestStrings(this.lang).genUiWaitingForInput
                : '',
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
              isDark: this.isDark,
            });
          }

          if (this.entry.specSubtitle !== undefined && this.entry.specSubtitle.length > 0) {
            Text(this.entry.specSubtitle)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }

          if (this.entry.mode === 'html' && this.entry.html !== undefined && this.entry.html.length > 0) {
            Web({ src: 'about:blank', controller: this.webController })
              .width('100%')
              .height(this.htmlHeight())
              .borderRadius(11)
              .javaScriptAccess(true)
              .domStorageAccess(false)
              .fileAccess(false)
              .blockNetwork(true)
              .onControllerAttached((): void => {
                try {
                  this.webController.loadUrl('https://genui.invalid/');
                } catch { /* ignore */ }
              })
              .onPageEnd((): void => {
                this.attachGenUiPort();
              })
              .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse => {
                const url = event.request.getRequestUrl();
                if (url === 'about:blank' || url.startsWith('https://genui.invalid/')) {
                  const res = new WebResourceResponse();
                  res.setResponseHeader([
                    { headerKey: 'Content-Security-Policy', headerValue: GENUI_CSP },
                    { headerKey: 'Referrer-Policy', headerValue: 'no-referrer' },
                  ]);
                  res.setResponseEncoding('utf-8');
                  res.setResponseMimeType('text/html');
                  res.setResponseCode(200);
                  res.setReasonMessage('OK');
                  res.setResponseData(this.preparedHtml());
                  return res;
                }
                const blocked = new WebResourceResponse();
                blocked.setResponseCode(403);
                blocked.setReasonMessage('Blocked');
                blocked.setResponseData('');
                return blocked;
              });
          } else if (this.entry.specBody !== undefined && this.entry.specBody.length > 0) {
            ForEach(this.entry.specBody, (node: GenUiNode, idx: number) => {
              this.SpecNode(node, `root.${idx}`);
            }, (_n: GenUiNode, idx: number): string => `root.${idx}`);
          } else if (this.entry.fallbackMarkdown !== undefined && this.entry.fallbackMarkdown.length > 0) {
            MarkdownText({
              blocks: parseMarkdown(this.entry.fallbackMarkdown),
              onOpenArtifactLink: this.onOpenArtifactLink,
              palette: this.palette,
              language: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          }

          if (this.entry.specFooterHint !== undefined && this.entry.specFooterHint.length > 0) {
            Text(this.entry.specFooterHint)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12);

        Divider().color(this.palette.line).strokeWidth(0.5);

        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
          Row({ space: 6 }) {
            if (this.entry.interaction === 'blocking') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  if (this.isSpinning('dismiss')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 11 });
                  }
                  Text(requestStrings(this.lang).genUiDismiss)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
              }
                .height(34)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .padding({ left: 10, right: 10 })
                .enabled(this.online && !this.isBusy() && !this.isLocked())
                .onClick((): void => { void this.triggerDismiss(); });
            }
            if (this.entry.mode === 'spec') {
              Button(requestStrings(this.lang).genUiReset)
                .height(34)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .padding({ left: 10, right: 10 })
                .enabled(!this.isBusy() && !this.isLocked())
                .onClick((): void => this.resetState());
            } else if (this.promotedId.length === 0) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  if (this.isSpinning('promote')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 11 });
                  }
                  Text(requestStrings(this.lang).genUiPromote)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
              }
                .height(34)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .padding({ left: 10, right: 10 })
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.triggerPromote(); });
            } else {
              Text(requestStrings(this.lang).genUiPromoted)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ok)
                .padding({ left: 6, top: 8 });
            }
          }
          .margin({ bottom: 4 });

          Row({ space: 6 }) {
            if ((this.entry.specFooterActions?.length ?? 0) > 0) {
              ForEach(this.entry.specFooterActions ?? [], (act: GenUiFooterAction, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning(`submit:${act.actionId ?? act.action ?? act.id ?? 'submit'}`)) {
                      TurnDots({
                        phase: 'chase',
                        color: act.variant === 'danger' ? this.palette.danger
                          : (act.variant === 'secondary' || act.variant === 'ghost' ? this.palette.ink : this.palette.primaryInk),
                        dotGridSize: 11,
                      });
                    }
                    Text(act.label)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(act.variant === 'danger' ? this.palette.danger
                        : (act.variant === 'secondary' || act.variant === 'ghost' ? this.palette.ink : this.palette.primaryInk));
                  }
                }
                  .height(34)
                  .backgroundColor(act.variant === 'danger' ? this.palette.dangerTint
                    : (act.variant === 'secondary' || act.variant === 'ghost' ? this.palette.subtle : this.palette.primaryBg))
                  .borderRadius(9)
                  .padding({ left: 12, right: 12 })
                  .enabled((act.behavior === 'copy' || act.behavior === 'reset' || this.online) && !this.isBusy() && !this.isLocked())
                  .onClick((): void => {
                    this.handleGenUiAction(
                      act.actionId ?? act.action ?? act.id ?? 'submit',
                      act.label,
                      act.summary,
                      act.summaryTemplate,
                      act.behavior,
                      act.copyText,
                    );
                  });
              }, (act: GenUiFooterAction, idx: number): string => `${act.id ?? act.actionId ?? act.action}-${idx}`);
            } else if (this.entry.interaction === 'blocking') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('submit:submit')) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 11 });
                  }
                  Text(requestStrings(this.lang).genUiSubmitAction)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .height(34)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(9)
                .padding({ left: 14, right: 14 })
                .enabled(this.online && !this.isBusy() && !this.isLocked())
                .onClick((): void => { void this.triggerSubmit('submit', requestStrings(this.lang).genUiSubmitAction); });
            }
          }
          .margin({ bottom: 4 });
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 8, bottom: 8 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({
        width: this.entry.interaction === 'blocking' ? 1 : 0.5,
        color: this.entry.interaction === 'blocking' ? this.palette.attRing : this.palette.line,
      });
    }
  }
}
