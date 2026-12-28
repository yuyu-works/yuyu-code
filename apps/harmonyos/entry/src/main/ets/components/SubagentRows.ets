// Shared sub-agent presentation components, matching Kettu for iOS (`SubagentRows.swift`,
// `SubagentBadge.swift`):
// - `SubagentStateMark`: running dots, waiting orange dot, green check, red alert, or nothing (stopped)
// - `SubagentLineView`: model + origin + effort, state note, tools & time with narrow-space priority
//   (time drops first, then tools, then model's source/effort/upstream, model name last; wraps at large text)
// - `SubagentRowView`: shared row for Thread cards, the list behind the count, and the Board
// - `SubagentCountBadge` + `SubagentsListOverlay`: cluster icon + running count everywhere on Home/Project

import {
  elapsed,
  isSubSessionFailed,
  isSubSessionRunning,
  isSubSessionWaiting,
  modelLine,
  orderSubagentsForList,
  originText,
  subagentDisplayTitle,
} from '@yuyu/kit';
import type { ModelWords, RanModel, SessionSummary } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { SubSessionDetail } from '../state/SubagentReads';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { AgentBubble, AgentMark } from './AgentMark';
import { BackgroundDots } from './BackgroundWait';
import { ModelNameLine } from './ComposerParts';
import { YuyuIcon } from './YuyuIcon';
import { Scrim } from './Scrim';
import { SwarmMemberMark } from './SwarmMarks';
import { TurnDots } from './TurnDots';

export type SubagentVisualState = 'running' | 'waiting' | 'background' | 'finished' | 'failed' | 'stopped';

export function resolveSubagentState(
  summary: SessionSummary,
  detail?: SubSessionDetail,
): SubagentVisualState {
  if (isSubSessionWaiting(summary)) return 'waiting';
  if (isSubSessionRunning(summary)) return 'running';
  if (summary.phase === 'background') return 'background';
  if (isSubSessionFailed(summary) || summary.lastTurnReason === 'failed' || summary.lastTurnReason === 'limit') {
    return 'failed';
  }
  if (detail?.cancelled === true || summary.lastTurnReason === 'cancelled' || summary.lastTurnReason === 'stopped') {
    return 'stopped';
  }
  return 'finished';
}

export function isSubagentStateLive(state: SubagentVisualState): boolean {
  return state === 'running' || state === 'waiting';
}

export function subagentStateWord(state: SubagentVisualState, language: AppLanguage): string {
  const copy = sessionStrings(language);
  switch (state) {
    case 'running': return copy.subagentRunning;
    case 'waiting': return copy.subagentNeedsApproval;
    case 'failed': return copy.failed;
    case 'stopped': return copy.stopped;
    case 'background':
    case 'finished':
    default:
      return copy.subagentDone;
  }
}

export function subagentStateNote(state: SubagentVisualState, language: AppLanguage): string {
  if (state === 'waiting' || state === 'failed' || state === 'stopped') {
    return subagentStateWord(state, language);
  }
  return '';
}

export function subagentStateNoteColor(state: SubagentVisualState, palette: ThemePalette, quiet: string): string {
  if (state === 'waiting') return palette.att;
  if (state === 'failed') return palette.dangerStrong;
  return quiet;
}

export function formatSubagentTools(count: number | undefined, language: AppLanguage): string {
  if (count === undefined || count <= 0) return '';
  const copy = sessionStrings(language);
  return count === 1 ? copy.subagentToolOne : copy.subagentTools.replace('{count}', String(count));
}

export function formatSubagentTook(
  store: AppStore,
  summary: SessionSummary,
  detail: SubSessionDetail | undefined,
  state: SubagentVisualState,
  nowMs: number,
  language: AppLanguage,
): string {
  const chinese = language === 'zh-CN';
  if (isSubagentStateLive(state)) {
    const start = detail?.turnStartedAt ?? summary.startedAt ?? summary.createdAt ?? 0;
    if (start <= 0) return '';
    const phoneStart = store.onPhoneClock(summary.hostId, start);
    return elapsed(Math.max(0, nowMs - phoneStart), chinese);
  }
  if (detail?.durationMs !== undefined) {
    return elapsed(Math.max(0, detail.durationMs), chinese);
  }
  if (summary.createdAt !== undefined && summary.updatedAt >= summary.createdAt) {
    return elapsed(summary.updatedAt - summary.createdAt, chinese);
  }
  return '';
}

export function isLargeTextScale(textSizeIndex: number, systemFontScale: number): boolean {
  return textSizeIndex >= 4 || systemFontScale >= 1.3;
}

/** Leading mark for a sub-agent: Swarm member mark when part of a Swarm, else agent mark with account dot. */
@Component
export struct SubagentLeadingMark {
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop accountColor: string = '';
  @Prop isDark: boolean = false;
  @Prop ink: string = '#1F1F1F';
  @Prop markSize: number = 20;
  @Prop markWidth: number = 20;
  @Prop inBubble: boolean = false;
  @Prop bubbleSize: number = 30;
  @Prop bubbleColor: string = '#FFFFFF';
  @Prop bubbleBorderColor: string = '';
  @Prop dotRingColor: string = '#FFFFFF';
  @Prop swarmMember: SwarmSidebarMember | undefined = undefined;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.swarmMember !== undefined) {
        SwarmMemberMark({
          name: this.swarmMember.name,
          colorKey: this.swarmMember.colorKey,
          markSize: this.inBubble ? Math.max(20, this.bubbleSize - 6) : this.markSize,
          isDark: this.isDark,
        });
      } else if (this.inBubble) {
        AgentBubble({
          agentId: this.agentId,
          agentName: this.agentName,
          isDark: this.isDark,
          bubbleColor: this.bubbleColor,
          ink: this.ink,
          bubbleSize: this.bubbleSize,
          accountColor: this.accountColor,
          dotRingColor: this.dotRingColor,
          ringColor: this.bubbleBorderColor,
        });
      } else {
        AgentMark({
          agentId: this.agentId,
          agentName: this.agentName,
          isDark: this.isDark,
          ink: this.ink,
          markSize: this.markSize,
          accountColor: this.accountColor,
          dotRingColor: this.dotRingColor,
        });
      }
    }
    .width(this.inBubble ? this.bubbleSize : this.markWidth)
    .height(this.inBubble ? this.bubbleSize : this.markSize)
    .flexShrink(0)
    .accessibilityLevel('no');
  }
}

/** Trailing state mark: running dots, clock while waiting, green check, red alert, or nothing for stopped. */
@Component
export struct SubagentStateMark {
  @Prop state: SubagentVisualState = 'finished';
  @Prop palette: ThemePalette;
  @Prop live: boolean = true;
  @Prop reduceMotion: boolean = false;
  @Prop markSize: number = 14;

  build() {
    Row() {
      if (this.state === 'running') {
        TurnDots({
          phase: 'chase',
          color: this.palette.fox,
          dotGridSize: this.markSize,
          reduceMotion: !this.live || this.reduceMotion,
        });
      } else if (this.state === 'waiting') {
        YuyuIcon({ icon: 'clock', iconSize: this.markSize, tint: this.palette.attDot });
      } else if (this.state === 'background') {
        BackgroundDots({ palette: this.palette });
      } else if (this.state === 'finished') {
        YuyuIcon({ icon: 'check', iconSize: this.markSize + 1, tint: this.palette.ok });
      } else if (this.state === 'failed') {
        YuyuIcon({ icon: 'alert-circle', iconSize: this.markSize + 1, tint: this.palette.dangerStrong });
      }
    }
    .flexShrink(0)
    .accessibilityLevel('no');
  }
}

interface SuffixOption {
  key: string;
  isModel: boolean;
  leadDot: boolean;
  note: string;
  factsText: string;
}

/**
 * Single-line custom layout that sheds trailing facts first (time, then tools/kind), keeps the
 * state note, and then delegates remaining width to `ModelNameLine` so the model's source, effort,
 * upstream, and name trim in exact priority order.
 */
const EMPTY_MODEL_WORDS: ModelWords = { source: '', upstream: '', name: '' };

function safeMeasure(child: Measurable | undefined, opts: ConstraintSizeOptions): SizeResult {
  if (child === undefined) return { width: 0, height: 0 };
  const res: SizeResult | undefined = child.measure(opts);
  if (res === undefined) return { width: 0, height: 0 };
  return res;
}

@Component
struct SubagentSingleLine {
  @Prop modelWords: ModelWords | null = null;
  @Prop effort: string = '';
  @Prop noteText: string = '';
  @Prop noteColor: string = '';
  @Prop suffixes: SuffixOption[] = [];
  @Prop textSize: number = 13;
  @Prop inkColor: string = '';
  @Prop quietColor: string = '';
  @Prop reserveHeight: boolean = true;

  private hasModel(): boolean {
    return this.modelWords !== null && this.modelWords.name.length > 0;
  }

  private hasNote(): boolean {
    return this.noteText.length > 0;
  }

  private slots(): SuffixOption[] {
    const modelSlot: SuffixOption = {
      key: 'model',
      isModel: true,
      leadDot: false,
      note: '',
      factsText: '',
    };
    return [modelSlot].concat(this.suffixes);
  }

  onMeasureSize(_self: GeometryInfo, children: Array<Measurable>, constraint: ConstraintSizeOptions): SizeResult {
    const whole = 10000;
    const room = typeof constraint.maxWidth === 'number' && Number.isFinite(constraint.maxWidth)
      ? constraint.maxWidth
      : whole;
    const minH = this.reserveHeight ? Math.ceil(this.textSize * 1.32) : 0;
    if (children.length === 0) return { width: 0, height: minH };

    const modelChild = children[0];
    const hasModel = this.hasModel();
    const modelNatural: SizeResult = hasModel
      ? safeMeasure(modelChild, { minWidth: 0, maxWidth: whole, minHeight: 0, maxHeight: constraint.maxHeight })
      : safeMeasure(modelChild, { minWidth: 0, maxWidth: 0, minHeight: 0, maxHeight: 0 });

    const suffixCount = children.length - 1;
    const naturalWidths: number[] = [];
    for (let i = 0; i < suffixCount; i++) {
      const sz = safeMeasure(children[i + 1], { minWidth: 0, maxWidth: whole, minHeight: 0, maxHeight: constraint.maxHeight });
      naturalWidths.push(sz.width);
    }

    // Pick the longest suffix option that fits beside the full model line.
    let chosenIdx = -1;
    let suffixFitWhole = false;
    for (let i = 0; i < suffixCount; i++) {
      if (modelNatural.width + naturalWidths[i] <= room - 1) {
        chosenIdx = i;
        suffixFitWhole = true;
        break;
      }
    }

    // When nothing fits beside the full model: keep the state note (or sole fact when there is no
    // model) and let ModelNameLine shrink/cut in priority order; otherwise drop all trailing facts
    // and give the whole width to ModelNameLine.
    if (chosenIdx < 0 && suffixCount > 0 && (this.hasNote() || !hasModel)) {
      chosenIdx = suffixCount - 1;
    }

    let suffixW = 0;
    let suffixH = 0;
    for (let i = 0; i < suffixCount; i++) {
      if (i === chosenIdx) {
        const cap = suffixFitWhole
          ? Math.min(naturalWidths[i] + 1, room)
          : (hasModel && this.hasNote()
            ? Math.min(naturalWidths[i], Math.max(0, room * 0.55))
            : Math.min(naturalWidths[i], room));
        const finalSuffix = safeMeasure(children[i + 1], {
          minWidth: 0,
          maxWidth: Math.max(0, cap),
          minHeight: 0,
          maxHeight: constraint.maxHeight,
        });
        suffixW = finalSuffix.width;
        suffixH = finalSuffix.height;
      } else {
        safeMeasure(children[i + 1], { minWidth: 0, maxWidth: 0, minHeight: 0, maxHeight: 0 });
      }
    }

    const modelAvail = Math.max(0, room - suffixW);
    const zeroSize: SizeResult = { width: 0, height: 0 };
    const finalModel: SizeResult = hasModel
      ? safeMeasure(modelChild, {
        minWidth: 0,
        maxWidth: modelAvail,
        minHeight: 0,
        maxHeight: constraint.maxHeight,
      })
      : zeroSize;

    return {
      width: Math.min(room, finalModel.width + suffixW),
      height: Math.max(minH, finalModel.height, suffixH),
    };
  }

  onPlaceChildren(self: GeometryInfo, children: Array<Layoutable>, _constraint: ConstraintSizeOptions): void {
    let x = 0;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child === undefined || child.measureResult === undefined) continue;
      const w = child.measureResult.width;
      const h = child.measureResult.height;
      if (w > 0) {
        child.layout({ x, y: (self.height - h) / 2 });
        x += w;
      } else {
        child.layout({ x: 0, y: 0 });
      }
    }
  }

  build() {
    ForEach(this.slots(), (opt: SuffixOption) => {
      if (opt.isModel) {
        ModelNameLine({
          words: this.hasModel() ? this.modelWords! : EMPTY_MODEL_WORDS,
          note: this.hasModel() ? this.effort : '',
          textSize: this.textSize,
          nameWeight: FontWeight.Medium,
          nameColor: this.inkColor,
          originColor: this.quietColor,
        });
      } else {
        Text() {
          if (opt.leadDot) {
            Span(' · ').fontColor(this.quietColor);
          }
          if (opt.note.length > 0) {
            Span(opt.note).fontColor(this.noteColor);
          }
          if (opt.note.length > 0 && opt.factsText.length > 0) {
            Span(' · ').fontColor(this.quietColor);
          }
          if (opt.factsText.length > 0) {
            Span(opt.factsText).fontColor(this.quietColor);
          }
        }
        .fontSize(this.textSize)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .accessibilityLevel('no');
      }
    }, (opt: SuffixOption): string =>
      opt.isModel ? 'model' : `${opt.key}:${this.textSize}:${this.inkColor}:${this.noteColor}:${this.quietColor}`);
  }
}

/**
 * Second line under a sub-session's title: model + origin + effort, state note, and facts.
 * Wraps cleanly into two lines at largest text sizes; sheds facts in strict order otherwise.
 */
@Component
export struct SubagentLineView {
  @Prop modelWords: ModelWords | null = null;
  @Prop effort: string = '';
  @Prop noteText: string = '';
  @Prop noteColor: string = '';
  @Prop facts: string[] = [];
  @Prop textSize: number = 13;
  @Prop inkColor: string = '';
  @Prop quietColor: string = '';
  @Prop wraps: boolean = false;
  @Prop reserveHeight: boolean = true;

  private hasModel(): boolean {
    return this.modelWords !== null && this.modelWords.name.length > 0;
  }

  private buildSuffixes(): SuffixOption[] {
    const out: SuffixOption[] = [];
    const hasModel = this.hasModel();
    const hasNote = this.noteText.length > 0;
    const least = (hasModel || hasNote) ? 0 : Math.min(1, this.facts.length);
    for (let count = this.facts.length; count >= least; count--) {
      if (count === 0 && !hasNote) continue;
      const factsText = this.facts.slice(0, count).join(' · ');
      out.push({
        key: `${count}:${hasModel ? 1 : 0}:${this.noteText}:${factsText}`,
        isModel: false,
        leadDot: hasModel,
        note: this.noteText,
        factsText,
      });
    }
    return out;
  }

  private originLead(): string {
    if (this.modelWords === null) return '';
    return originText({ source: this.modelWords.source, upstream: this.modelWords.upstream });
  }

  private spokenLine(): string {
    const parts: string[] = [];
    if (this.hasModel()) {
      const m = [modelLine(this.modelWords!), this.effort].filter((p: string): boolean => p.length > 0).join(' ');
      if (m.length > 0) parts.push(m);
    }
    if (this.noteText.length > 0) parts.push(this.noteText);
    for (let i = 0; i < this.facts.length; i++) {
      if (this.facts[i].length > 0) parts.push(this.facts[i]);
    }
    return parts.join(', ');
  }

  build() {
    if (this.wraps) {
      Column({ space: 2 }) {
        if (this.hasModel()) {
          Text() {
            if (this.originLead().length > 0) {
              Span(`${this.originLead()} `).fontColor(this.quietColor);
            }
            Span(this.modelWords!.name)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.inkColor);
            if (this.effort.length > 0) {
              Span(` ${this.effort}`).fontColor(this.quietColor);
            }
          }
          .fontSize(this.textSize)
          .lineHeight(Math.round(this.textSize * 1.32));
        }
        if (this.noteText.length > 0 || this.facts.length > 0) {
          Text() {
            if (this.noteText.length > 0) {
              Span(this.noteText).fontColor(this.noteColor);
            }
            if (this.noteText.length > 0 && this.facts.length > 0) {
              Span(' · ').fontColor(this.quietColor);
            }
            if (this.facts.length > 0) {
              Span(this.facts.join(' · ')).fontColor(this.quietColor);
            }
          }
          .fontSize(this.textSize)
          .lineHeight(Math.round(this.textSize * 1.32));
        } else if (!this.hasModel() && this.reserveHeight) {
          Text(' ')
            .fontSize(this.textSize)
            .lineHeight(Math.round(this.textSize * 1.32));
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      SubagentSingleLine({
        modelWords: this.modelWords,
        effort: this.effort,
        noteText: this.noteText,
        noteColor: this.noteColor,
        suffixes: this.buildSuffixes(),
        textSize: this.textSize,
        inkColor: this.inkColor,
        quietColor: this.quietColor,
        reserveHeight: this.reserveHeight,
      })
        .width('100%')
        .accessibilityGroup(true)
        .accessibilityText(this.spokenLine());
    }
  }
}

/**
 * One sub-agent row used consistently in Thread cards, the list behind Home's count, and the Board:
 * agent mark with account dot at left, title over model/effort/tools/time in the middle, state at right.
 */
@Component
export struct SubagentRowView {
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop @Watch('onSummaryChanged') summary: SessionSummary;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop markSize: number = 20;
  @Prop markWidth: number = 20;
  @Prop inBubble: boolean = false;
  @Prop bubbleSize: number = 30;
  @Prop showChevron: boolean = false;
  @Prop titleSize: number = 15;
  @Prop surfaceColor: string = '';
  @Prop titleColor: string = '';
  @Prop modelColor: string = '';
  @Prop quietColor: string = '';
  @Prop fallbackTitle: string = '';
  @Prop swarmMember: SwarmSidebarMember | undefined = undefined;
  @State private nowMs: number = Date.now();
  private tickTimer: number = -1;
  private watchedId: string = '';

  aboutToAppear(): void {
    this.watchedId = this.summary.id;
    this.store.followSubagentDetail(this.summary);
    this.syncTimer();
  }

  aboutToDisappear(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    if (this.watchedId.length > 0) {
      this.store.cancelPendingSubagentRead(this.watchedId);
      this.watchedId = '';
    }
  }

  onSummaryChanged(): void {
    if (this.watchedId !== this.summary.id) {
      if (this.watchedId.length > 0) {
        this.store.cancelPendingSubagentRead(this.watchedId);
      }
      this.watchedId = this.summary.id;
      this.store.followSubagentDetail(this.summary);
    } else {
      this.store.refreshSubagentDetail(this.summary);
    }
    this.syncTimer();
  }

  private detail(): SubSessionDetail | undefined {
    return this.store.subagentDetailOf(this.summary.id);
  }

  private state(): SubagentVisualState {
    return resolveSubagentState(this.summary, this.detail());
  }

  private syncTimer(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    this.nowMs = Date.now();
    if (isSubagentStateLive(this.state())) {
      this.tickTimer = setInterval((): void => {
        this.nowMs = Date.now();
      }, 1000);
    }
  }

  private title(): string {
    if (this.swarmMember !== undefined && this.swarmMember.name.length > 0) return this.swarmMember.name;
    const copy = sessionStrings(this.strings.language);
    return subagentDisplayTitle(this.summary, copy.subagent, copy.newSessionFallback, this.fallbackTitle);
  }

  private ran(): RanModel | null {
    return this.store.subSessionModelOf(this.summary, this.detail());
  }

  private facts(state: SubagentVisualState): string[] {
    if (state === 'waiting' || state === 'background') return [];
    const d = this.detail();
    const took = formatSubagentTook(this.store, this.summary, d, state, this.nowMs, this.strings.language);
    if (state === 'failed' || state === 'stopped') {
      return took.length > 0 ? [took] : [];
    }
    const out: string[] = [];
    const tools = formatSubagentTools(d?.tools, this.strings.language);
    if (tools.length > 0) out.push(tools);
    if (took.length > 0) out.push(took);
    return out;
  }

  private spokenLabel(): string {
    const lang = this.strings.language;
    const sep = lang === 'zh-CN' ? '，' : ', ';
    const state = this.state();
    const d = this.detail();
    const ran = this.ran();
    const modelSpoken = ran !== null
      ? [modelLine(ran.words), ran.effort].filter((p: string): boolean => p.length > 0).join(' ')
      : '';
    const tools = (state === 'running' || state === 'finished')
      ? formatSubagentTools(d?.tools, lang) : '';
    const took = state !== 'waiting'
      ? formatSubagentTook(this.store, this.summary, d, state, this.nowMs, lang) : '';
    const agentName = this.store.agentNameForHost(this.summary.hostId, this.summary.agentId) || this.summary.agentName;
    const parts = [this.title(), agentName, modelSpoken, subagentStateWord(state, lang), tools, took]
      .filter((p: string): boolean => p.length > 0);
    return parts.join(sep);
  }

  private dotRing(): string {
    return this.surfaceColor.length > 0 ? this.surfaceColor : this.palette.card;
  }

  private resolvedQuiet(): string {
    return this.quietColor.length > 0 ? this.quietColor : this.palette.ink3;
  }

  build() {
    Row({ space: 11 }) {
      SubagentLeadingMark({
        agentId: this.summary.agentId,
        agentName: this.summary.agentName,
        accountColor: this.store.agentDotColor(this.summary.hostId, this.summary.agentId),
        isDark: this.isDark,
        ink: this.palette.ink,
        markSize: this.markSize,
        markWidth: this.markWidth,
        inBubble: this.inBubble,
        bubbleSize: this.bubbleSize,
        bubbleColor: this.palette.card,
        bubbleBorderColor: this.palette.line,
        dotRingColor: this.dotRing(),
        swarmMember: this.swarmMember,
      });

      Column({ space: 2 }) {
        Text(this.title())
          .fontSize(scaledFont(this.titleSize, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.titleColor.length > 0 ? this.titleColor : this.palette.ink)
          .maxLines(isLargeTextScale(this.store.textSizeIndex, this.systemFontScale) ? 3 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        SubagentLineView({
          modelWords: this.ran()?.words ?? null,
          effort: this.ran()?.effort ?? '',
          noteText: subagentStateNote(this.state(), this.strings.language),
          noteColor: subagentStateNoteColor(this.state(), this.palette, this.resolvedQuiet()),
          facts: this.facts(this.state()),
          textSize: scaledFont(13, this.store.textSizeIndex),
          inkColor: this.modelColor.length > 0 ? this.modelColor : this.palette.ink2,
          quietColor: this.resolvedQuiet(),
          wraps: isLargeTextScale(this.store.textSizeIndex, this.systemFontScale),
          reserveHeight: true,
        });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      SubagentStateMark({
        state: this.state(),
        palette: this.palette,
        live: this.store.isHostConnected(this.summary.hostId),
        reduceMotion: this.store.reduceMotion,
        markSize: 14,
      });

      if (this.showChevron) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint })
          .accessibilityLevel('no');
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(this.spokenLabel());
  }
}

/**
 * Shared sub-agent running count pill (`CellsIcon` + count) shown on Home, Pinned, Project rows,
 * and rows under sessions. A tap opens the list of sub-agents for that session.
 */
@Component
export struct SubagentCountBadge {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop compact: boolean = false;

  private running(): number {
    return this.sessionId.length > 0 ? this.store.runningSubagentCount(this.sessionId) : 0;
  }

  private total(): number {
    return this.sessionId.length > 0 ? this.store.allSubagentsOf(this.sessionId).length : 0;
  }

  private visible(): boolean {
    const running = this.running();
    if (running > 0) return true;
    if (this.store.subagentListSessionId === this.sessionId && this.sessionId.length > 0) return true;
    return this.store.showFinishedSubagents && this.total() > 0;
  }

  private spoken(): string {
    const copy = sessionStrings(this.strings.language);
    const running = this.running();
    if (running > 0) {
      return running === 1
        ? copy.subagentCountRunningOne
        : copy.subagentCountRunningMany.replace('{count}', String(running));
    }
    const total = this.total();
    return total === 1
      ? copy.subagentCountTotalOne
      : copy.subagentCountTotalMany.replace('{count}', String(total));
  }

  build() {
    if (this.visible()) {
      Row({ space: this.compact ? 3 : 4 }) {
        YuyuIcon({
          icon: 'cells',
          iconSize: this.compact ? 12 : 13.5,
          tint: this.palette.ink2,
        });
        if (this.running() > 0) {
          Text(`${this.running()}`)
            .fontSize(scaledFont(this.compact ? 11.5 : 12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1);
        }
      }
      .padding({ left: this.compact ? 5.5 : 7, right: this.compact ? 6 : 7.5, top: 2, bottom: 2 })
      .constraintSize({ minHeight: this.compact ? 20 : 22 })
      .borderRadius(999)
      .backgroundColor(this.palette.subtle)
      .alignItems(VerticalAlign.Center)
      .flexShrink(0)
      .responseRegion({ x: -6, y: -8, width: '130%', height: '180%' })
      .accessibilityGroup(true)
      .accessibilityText(this.spoken())
      .onClick((): void => {
        if (this.sessionId.length > 0) {
          this.store.openSubagentList(this.sessionId);
        }
      });
    }
  }
}

class SubagentListDataSource implements IDataSource {
  private items: SessionSummary[] = [];
  private listeners: DataChangeListener[] = [];

  setItems(next: SessionSummary[]): void {
    this.items = next;
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i].onDataReloaded();
    }
  }

  totalCount(): number {
    return this.items.length;
  }

  getData(index: number): SessionSummary {
    return this.items[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (!this.listeners.includes(listener)) {
      this.listeners.push(listener);
    }
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const idx = this.listeners.indexOf(listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }
}

/**
 * Floating list behind the sub-agent count badge (mounted once at root):
 * waiting sub-agents first, then latest started running ones, and finished ones when the
 * remembered bottom switch is on. Uses `LazyForEach` so 40+ sub-agents scroll smoothly and only
 * visible rows read their snapshots.
 */
@Component
export struct SubagentsListOverlay {
  @ObjectLink @Watch('syncList') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};

  @State private listedCount: number = 0;
  private readonly dataSource: SubagentListDataSource = new SubagentListDataSource();
  private lastListSig: string = '';

  aboutToAppear(): void {
    this.syncList();
  }

  syncList(): void {
    const pid = this.parentSessionId();
    if (pid.length === 0) {
      if (this.lastListSig.length > 0) {
        this.lastListSig = '';
        this.listedCount = 0;
        this.dataSource.setItems([]);
      }
      return;
    }
    const all = this.store.allSubagentsOf(pid);
    const ordered = orderSubagentsForList(all, this.store.showFinishedSubagents);
    const sig = `${pid}|${this.store.showFinishedSubagents ? 1 : 0}|` +
      ordered.map((s: SessionSummary): string => `${s.id}:${s.status ?? ''}:${s.phase}:${s.pendingRequestCount}:${s.updatedAt}`).join(',');
    if (sig !== this.lastListSig) {
      this.lastListSig = sig;
      this.listedCount = ordered.length;
      this.dataSource.setItems(ordered);
    }
  }

  private parentSessionId(): string {
    return this.store.subagentListSessionId;
  }

  private runningCount(): number {
    const pid = this.parentSessionId();
    return pid.length > 0 ? this.store.runningSubagentCount(pid) : 0;
  }

  private swarmMemberFor(sub: SessionSummary): SwarmSidebarMember | undefined {
    const pid = this.parentSessionId();
    if (pid.length === 0 || this.store.swarmRevision < 0) return undefined;
    const members = this.store.swarmSidebarMembersFor(pid);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === sub.id || members[i].summary?.id === sub.id) {
        return members[i];
      }
    }
    return undefined;
  }

  build() {
    if (this.parentSessionId().length > 0) {
      Stack({ alignContent: Alignment.Center }) {
        Scrim({
          tint: this.palette.scrim,
          onBack: (): void => this.store.closeSubagentList(),
        });

        Column({ space: 0 }) {
          // Header: "Sub-agents of this session" + "3 running"
          Row({ space: 8 }) {
            Text(sessionStrings(this.strings.language).subagentsOfSession)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .layoutWeight(1)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.runningCount() > 0) {
              Text(sessionStrings(this.strings.language).runningCount.replace('{count}', String(this.runningCount())))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .flexShrink(0);
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 15, bottom: 8 })
          .alignItems(VerticalAlign.Center);

          if (this.listedCount === 0) {
            Text(sessionStrings(this.strings.language).noRunningSubagents)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .padding({ left: 16, right: 16, top: 12, bottom: 16 });
          } else {
            List({ space: 0 }) {
              LazyForEach(this.dataSource, (sub: SessionSummary) => {
                ListItem() {
                  Row() {
                    SubagentRowView({
                      store: this.store,
                      summary: sub,
                      palette: this.palette,
                      strings: this.strings,
                      isDark: this.isDark,
                      markSize: 20,
                      markWidth: 22,
                      surfaceColor: this.palette.card,
                      swarmMember: this.swarmMemberFor(sub),
                    });
                  }
                  .width('100%')
                  .padding({ left: 16, right: 16, top: 9, bottom: 9 })
                  .stateStyles({
                    pressed: {
                      .backgroundColor(this.palette.hover)
                    },
                  })
                  .onClick((): void => {
                    this.store.closeSubagentList();
                    this.onOpenSession(sub.id);
                  });
                }
              }, (sub: SessionSummary): string => `${sub.id}:${sub.status ?? ''}:${sub.phase}:${sub.pendingRequestCount}:${sub.updatedAt}`);
            }
            .cachedCount(2)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.Spring)
            .width('100%')
            .constraintSize({ maxHeight: 360 });
          }

          Row()
            .width('100%')
            .height(0.5)
            .backgroundColor(this.palette.lineSubtle)
            .margin({ top: 4 });

          // Footer toggle: "Show finished sub-agents"
          Row({ space: 12 }) {
            Text(sessionStrings(this.strings.language).showFinishedSubagents)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1)
              .maxLines(2)
              .accessibilityLevel('no');
            Toggle({ type: ToggleType.Switch, isOn: this.store.showFinishedSubagents })
              .selectedColor(this.palette.switchOn)
              .accessibilityText(sessionStrings(this.strings.language).showFinishedSubagents)
              .onChange((isOn: boolean): void => {
                if (isOn !== this.store.showFinishedSubagents) {
                  this.store.setShowFinishedSubagents(isOn);
                }
              });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 10, bottom: 12 })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            this.store.setShowFinishedSubagents(!this.store.showFinishedSubagents);
          });
        }
        .width('92%')
        .constraintSize({ maxWidth: 344 })
        .backgroundColor(this.palette.card)
        .borderRadius(20)
        .border({ width: 0.5, color: this.palette.line })
        .shadow({ radius: 28, color: this.isDark ? '#66000000' : '#26000000', offsetY: 8 })
        .clip(true)
        .onClick((): void => {});
      }
      .width('100%')
      .height('100%');
    }
  }
}
