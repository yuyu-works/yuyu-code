// The question about removing a worktree, ported from Kettu for iOS (WorktreeRemovalSheet.swift):
// what that would lose, read on its computer first, and the one way to remove it the desktop would
// offer, with Keep. When the worktree changed since, it shows the new state and asks again. Commits
// left without a branch are named afterwards, with how to get them back.

import { backSteps } from '../state/BackSteps';
import { pasteboard } from '@kit.BasicServicesKit';
import type {
  BotRequest, LooseWorktreeCommits, WorktreeCommit, WorktreeCommitFate, WorktreeCommitsElsewhere, WorktreeInspection,
  WorktreeRemoved, WorktreeRepositoryState, WorktreeSavedCommits,
} from '@yuyu/kit';
import {
  canRemoveWorktreeNow, hasLooseWorktreeCommits, isValidBranchName, isWorktreeUnreachable, looseWorktreeEntries,
  shortLooseCommitHead, WORKTREE_SAVED_DAYS, worktreeCommitFate, worktreeRemoveChoice, worktreeRestoreCommand,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { GitChangedFile } from '../state/LiveSessions';
import { deliverySettled } from '../state/WorktreeQuestions';
import type { WorktreeQuestion } from '../state/WorktreeQuestions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { countedWords, fillWords, folderNameOf, lostStayWords, worktreeStrings } from '../theme/WorktreeStrings';
import type { WorktreeStrings } from '../theme/WorktreeStrings';
import {
  cancelActionText, createBranchActionText, looseWorktreeCommitText, newBranchEllipsisText,
  newBranchFromCommitText, newBranchNamePlaceholderText, newBranchTitleText,
} from '../yuyu/YuyuWorktreeText';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

const LISTED: number = 8;
const WORKTREE_ASKED_KEY: string = 'kettu.worktreeRemovalAsked';

let asked: WorktreeQuestion | undefined = undefined;

/**
 * Opens the question at the root of the app: the card a discard was tapped on can go away with its
 * answer, and what it left has to stay readable.
 */
export function askWorktreeRemoval(question: WorktreeQuestion): void {
  asked = question;
  AppStorage.setOrCreate<number>(WORKTREE_ASKED_KEY, (AppStorage.get<number>(WORKTREE_ASKED_KEY) ?? 0) + 1);
}

// These are components, not builders, so that what they say follows a worktree read again.

@Component
struct RemovalFact {
  @Prop icon: string = '';
  @Prop tint: string = '';
  @Prop ink: string = '';
  @Prop words: string = '';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: this.icon, iconSize: 18, tint: this.tint }).margin({ top: 1 });
      Text(this.words)
        .fontSize(scaledFont(14.5, this.textSizeIndex))
        .fontColor(this.ink)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }
}

@Component
struct RemovalMore {
  @Prop count: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    if (this.count > 0) {
      Text(fillWords(worktreeStrings(this.lang).andMore, 'count', `${this.count}`))
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.faint);
    }
  }
}

@Component
struct RemovalButton {
  @Prop words: string = '';
  @Prop main: boolean = false;
  @Prop available: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Button(this.words)
      .width('100%')
      .height(46)
      .fontSize(scaledFont(15.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.main ? this.palette.onFill : this.palette.ink)
      .backgroundColor(this.main ? this.palette.inkFill : this.palette.subtle)
      .borderRadius(14)
      .enabled(this.available)
      .onClick((): void => this.onTap());
  }
}

@Component
struct WorktreeRemovalSheet {
  @ObjectLink @Watch('closeWhenSettled') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  question: WorktreeQuestion | undefined = undefined;
  @State private inspected: WorktreeInspection | undefined = undefined;
  @State private unread: string = '';
  @State private changed: boolean = false;
  @State private failure: string = '';
  @State private removing: boolean = false;
  @State private removed: WorktreeRemoved | undefined = undefined;
  @State private files: string[] = [];
  @State private stopOthers: boolean = false;
  @State private branchTarget: LooseWorktreeCommits | undefined = undefined;
  @State private newBranchName: string = '';
  @State private creatingBranch: boolean = false;
  @State private branchError: string = '';
  @State private copiedText: string = '';
  private copiedTimer: number = -1;
  // What `inspected` was read from: a state variable hands back a wrapper, which is never the same object.
  private shown: WorktreeInspection | undefined = undefined;
  private told: boolean = false;
  onClose: () => void = () => {};

  aboutToAppear(): void {
    const removal = this.question?.removal;
    if (removal === undefined) return;
    removal.onChange = (): void => this.sync();
    this.sync();
    if (removal.inspected === undefined) void removal.read();
  }

  aboutToDisappear(): void {
    clearTimeout(this.copiedTimer);
    if (this.question !== undefined) this.question.creatingBranch = false;
    const removal = this.question?.removal;
    if (removal === undefined) return;
    removal.onChange = (): void => {};
    // Swiped away with what it left on the page.
    if (this.removed !== undefined) this.tell('');
  }

  private sync(): void {
    const removal = this.question?.removal;
    if (removal === undefined) return;
    if (this.shown !== removal.inspected) {
      this.shown = removal.inspected;
      this.inspected = removal.inspected;
      this.stopOthers = false;
      this.files = [];
      this.resetNewBranch();
      if (removal.inspected !== undefined) void this.readFiles(removal.inspected);
    }
    this.unread = removal.unread;
    this.changed = removal.changed;
    this.failure = removal.failure;
    this.removing = removal.removing;
    this.removed = removal.removed;
  }

  /** A delivery settled elsewhere has nothing left to ask. */
  closeWhenSettled(): void {
    const question = this.question;
    if (question === undefined || question.requestId.length === 0) return;
    if (question.removal.removing || question.removal.removed !== undefined || this.creatingBranch) return;
    const request = this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === question.requestHostId && r.id === question.requestId);
    if (deliverySettled(request?.delivery)) this.onClose();
  }

  private async readFiles(inspected: WorktreeInspection): Promise<void> {
    const question = this.question;
    if (question === undefined || inspected.uncommitted === 0 || !inspected.exists) return;
    const folders: string[] = [];
    const repositories = inspected.repositories ?? [];
    if (repositories.length > 0) {
      repositories.forEach((entry: WorktreeRepositoryState): void => {
        if (entry.uncommitted > 0) folders.push(entry.path);
      });
    } else if (question.path.length > 0) {
      folders.push(question.path);
    }
    let files: string[] = [];
    for (const folder of folders) {
      try {
        const changes = await this.store.gitChanges(question.hostId, folder);
        files = files.concat(changes.map((file: GitChangedFile): string => file.path));
      } catch { /* The count is still shown. */ }
    }
    if (this.shown === inspected) this.files = files;
  }

  private async answer(): Promise<void> {
    const removal = this.question?.removal;
    if (removal === undefined || this.blocksLoose() || this.creatingBranch) return;
    await removal.answer();
    // What it left to say stays in the sheet; the rest the page says.
    const removed = removal.removed;
    if (removed === undefined || removed.kept.length > 0 || removed.saved.length > 0) return;
    this.tell(removed.text);
    this.onClose();
  }

  private tell(text: string): void {
    if (this.told) return;
    this.told = true;
    this.question?.onRemoved(text);
  }

  private copy(text: string): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    void pasteboard.getSystemPasteboard().setData(data);
    this.copiedText = text;
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout((): void => { this.copiedText = ''; }, 1800);
  }

  private s(): WorktreeStrings {
    return worktreeStrings(this.lang);
  }

  private baseName(): string {
    const base = this.question?.base ?? '';
    return base.length > 0 ? base : this.s().baseBranch;
  }

  private dropsBranch(): boolean {
    return this.question?.dropsBranch === true;
  }

  private unreachable(): boolean {
    return this.inspected !== undefined && isWorktreeUnreachable(this.inspected);
  }

  private blocksLoose(): boolean {
    return this.inspected !== undefined && !this.dropsBranch() && hasLooseWorktreeCommits(this.inspected);
  }

  private looseEntries(): LooseWorktreeCommits[] {
    if (!this.blocksLoose() || this.inspected === undefined) return [];
    return looseWorktreeEntries(this.inspected, this.question?.path ?? '');
  }

  private fate(): WorktreeCommitFate {
    if (this.inspected === undefined) return { lost: 0, lostNewest: [], onBranch: 0, elsewhere: [], unknown: false };
    return worktreeCommitFate(this.inspected, this.dropsBranch(), this.blocksLoose());
  }

  /** Nothing goes while the drive is away. */
  private note(): string {
    if (!this.unreachable()) return this.question?.note ?? '';
    return this.dropsBranch() ? this.s().keptNote : '';
  }

  private ready(): boolean {
    return canRemoveWorktreeNow(
      this.inspected,
      false,
      this.removing || this.creatingBranch,
      this.stopOthers,
      this.dropsBranch(),
    );
  }

  private resetNewBranch(): void {
    this.branchTarget = undefined;
    this.newBranchName = '';
    this.branchError = '';
  }

  private canSubmitNewBranch(): boolean {
    const trimmed = this.newBranchName.trim();
    const hostId = this.question?.hostId ?? '';
    return this.branchTarget !== undefined && !this.creatingBranch && !this.removing &&
      hostId.length > 0 && this.branchTarget.path.length > 0 &&
      trimmed.length > 0 && isValidBranchName(trimmed);
  }

  private async createBranch(): Promise<void> {
    const target = this.branchTarget;
    const question = this.question;
    const trimmed = this.newBranchName.trim();
    const hostId = question?.hostId ?? '';
    if (target === undefined || question === undefined || trimmed.length === 0 ||
      !isValidBranchName(trimmed) || hostId.length === 0 || target.path.length === 0) {
      return;
    }
    this.creatingBranch = true;
    question.creatingBranch = true;
    this.branchError = '';
    try {
      await this.store.gitSwitchBranch(hostId, target.path, trimmed, true);
      this.resetNewBranch();
      await question.removal.read();
    } catch (error) {
      this.branchError = error instanceof Error ? error.message : String(error);
    } finally {
      this.creatingBranch = false;
      question.creatingBranch = false;
    }
  }

  private removeLabel(): string {
    const confirm = this.question?.confirm ?? '';
    if (confirm.length > 0) return confirm;
    if (this.inspected === undefined) return this.s().remove;
    switch (worktreeRemoveChoice(this.inspected)) {
      case 'branch': return this.s().removeBoth;
      case 'worktree': return this.s().removeOnly;
      default: return this.s().remove;
    }
  }

  private otherCount(): number {
    return this.inspected?.others.length ?? 0;
  }

  private savedCount(): number {
    let count = 0;
    (this.removed?.saved ?? []).forEach((entry: WorktreeSavedCommits): void => { count += entry.count; });
    return count;
  }

  private moreCommits(): number {
    const fate = this.fate();
    return fate.lost - Math.min(fate.lostNewest.length, LISTED);
  }

  build() {
    Column({ space: 14 }) {
      Text(this.removed?.text ?? this.question?.title ?? '')
        .fontSize(scaledFont(20, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .padding({ top: 20 });

      if (this.removed === undefined) {
        this.Place();
      }

      Scroll() {
        Column({ space: 12 }) {
          if (this.removed !== undefined) {
            this.Outcome();
          } else {
            this.Facts();
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: 380 })
      .width('100%');

      if (this.removed === undefined && this.branchTarget === undefined && this.note().length > 0) {
        Text(this.note())
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }

      this.Buttons();
    }
    .width('100%')
    .padding({ left: 22, right: 22 })
    .backgroundColor(this.palette.card);
  }

  /** The folder and its branch. */
  @Builder
  private Place() {
    Column({ space: 4 }) {
      if ((this.question?.path ?? '').length > 0) {
        this.PlacePart('folder', folderNameOf(this.question?.path ?? ''));
      }
      if ((this.question?.branch ?? '').length > 0) {
        this.PlacePart('branch', this.question?.branch ?? '');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PlacePart(icon: string, words: string) {
    Row({ space: 5 }) {
      YuyuIcon({ icon, iconSize: 14, tint: this.palette.ink3 });
      Text(words)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .width('100%');
  }

  @Builder
  private Facts() {
    if (this.unread.length > 0) {
      RemovalFact({
        icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: fillWords(this.s().readError, 'error', this.unread),
      });
    } else if (this.inspected !== undefined) {
      if (this.changed) {
        RemovalFact({
          icon: 'alert', tint: this.palette.warning, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: this.s().changed,
        });
      }
      if (this.inspected.others.length > 0) {
        this.Others();
      }
      if (this.unreachable()) {
        // Nothing is removed while the drive is away, so nothing is lost either.
        RemovalFact({
          icon: 'alert', tint: this.palette.warning, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: this.s().unreachable,
        });
      } else if (worktreeRemoveChoice(this.inspected) === 'atStake') {
        this.AtStake();
      } else if (this.dropsBranch()) {
        RemovalFact({
          icon: 'check-circle', tint: this.palette.ok, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: this.s().nothingLost,
        });
      } else if (worktreeRemoveChoice(this.inspected) === 'branch') {
        RemovalFact({
          icon: 'check-circle', tint: this.palette.ok, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: fillWords(this.s().alreadyMerged, 'base', this.baseName()),
        });
      } else if (this.inspected.branchExists) {
        RemovalFact({
          icon: 'branch', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: fillWords(this.s().notMerged, 'base', this.baseName()),
        });
      }
      if (this.failure.length > 0) {
        RemovalFact({
          icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
          words: this.failure,
        });
      }
    } else {
      Row({ space: 8 }) {
        TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 16 });
        Text(this.s().checking)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .width('100%');
    }
  }

  @Builder
  private Others() {
    RemovalFact({
      icon: 'users', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
      words: countedWords(this.otherCount(), this.s().otherOne, this.s().otherMany),
    });
    if (!this.blocksLoose()) {
      Row({ space: 10 }) {
        Text(this.otherCount() === 1 ? this.s().stopOne : this.s().stopMany)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Toggle({ type: ToggleType.Switch, isOn: this.stopOthers })
          .selectedColor(this.palette.switchOn)
          .onChange((isOn: boolean): void => { this.stopOthers = isOn; });
      }
      .width('100%')
      .padding({ left: 28 });
    }
  }

  @Builder
  private AtStake() {
    if ((this.inspected?.uncommitted ?? 0) > 0) {
      RemovalFact({
        icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: countedWords(this.inspected?.uncommitted ?? 0, this.s().uncommittedOne, this.s().uncommittedMany),
      });
      if (this.files.length > 0) {
        Column({ space: 4 }) {
          ForEach(this.files.slice(0, LISTED), (path: string) => {
            Text(path)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .ellipsisMode(EllipsisMode.START)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }, (path: string, index: number): string => `${index}:${path}`);
          RemovalMore({
            count: this.files.length - LISTED,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 28 });
      }
    }
    ForEach(this.looseEntries(), (entry: LooseWorktreeCommits) => {
      RemovalFact({
        icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: looseWorktreeCommitText(this.lang, entry),
      });
    }, (entry: LooseWorktreeCommits, index: number): string => `${index}:${entry.path}:${entry.count}:${this.lang}`);
    if (this.fate().lost > 0) {
      RemovalFact({
        icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: countedWords(this.fate().lost, this.s().lostOne, this.s().lostMany),
      });
      Column({ space: 6 }) {
        ForEach(this.fate().lostNewest.slice(0, LISTED), (commit: WorktreeCommit) => {
          Row({ space: 8 }) {
            Text(commit.oid.substring(0, 7))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
            Text(commit.subject)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%');
        }, (commit: WorktreeCommit, index: number): string => `${index}:${commit.oid}`);
        RemovalMore({
          count: this.moreCommits(),
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
        });
        Text(lostStayWords(this.lang))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 28 });
    }
    if (this.fate().onBranch > 0) {
      RemovalFact({
        icon: 'upload', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: countedWords(this.fate().onBranch, this.s().onBranchOne, this.s().onBranchMany),
      });
    }
    ForEach(this.fate().elsewhere, (kept: WorktreeCommitsElsewhere) => {
      RemovalFact({
        icon: 'upload', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: fillWords(countedWords(kept.count, this.s().elsewhereOne, this.s().elsewhereMany), 'branch', kept.branch),
      });
    }, (kept: WorktreeCommitsElsewhere, index: number): string => `${index}:${kept.branch}:${kept.count}`);
    if (this.fate().unknown) {
      RemovalFact({
        icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: this.s().unknownPart,
      });
    }
  }

  /** What the removal left. */
  @Builder
  private Outcome() {
    ForEach(this.removed?.kept ?? [], (reason: string) => {
      RemovalFact({
        icon: 'folder', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: reason,
      });
    }, (reason: string, index: number): string => `${index}:${reason}`);
    if ((this.removed?.saved ?? []).length > 0) {
      RemovalFact({
        icon: 'clock', tint: this.palette.ink2, ink: this.palette.ink, textSizeIndex: this.store.textSizeIndex,
        words: fillWords(countedWords(this.savedCount(), this.s().restoreOne, this.s().restoreMany), 'days', `${WORKTREE_SAVED_DAYS}`),
      });
      ForEach(this.removed?.saved ?? [], (entry: WorktreeSavedCommits) => {
        Row({ space: 10 }) {
          Text(entry.ref)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          YuyuIcon({
            icon: this.copiedText === entry.ref ? 'check' : 'copy',
            iconSize: 16,
            tint: this.copiedText === entry.ref ? this.palette.ok : this.palette.ink3,
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(14)
        .backgroundColor(this.palette.subtle)
        .accessibilityGroup(true)
        .accessibilityText(fillWords(this.s().copyRef, 'ref', entry.ref))
        .onClick((): void => this.copy(entry.ref));
      }, (entry: WorktreeSavedCommits, index: number): string => `${index}:${entry.ref}`);
    }
  }

  @Builder
  private Buttons() {
    Column({ space: 10 }) {
      if (this.removed !== undefined) {
        if (this.removed.saved.length > 0) {
          RemovalButton({
            words: this.copiedText === worktreeRestoreCommand(this.removed.saved)
              ? this.s().copied : this.s().copyRestore,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.copy(worktreeRestoreCommand(this.removed?.saved ?? [])),
          });
        }
        RemovalButton({
          words: this.s().done,
          main: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.tell('');
            this.onClose();
          },
        });
      } else if (this.branchTarget !== undefined) {
        this.NewBranchForm();
      } else {
        if (this.unread.length > 0 || this.unreachable()) {
          RemovalButton({
            words: this.s().checkAgain,
            main: true,
            available: !this.removing && !this.creatingBranch,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => { void this.question?.removal.read(); },
          });
        }
        if (this.inspected !== undefined && !this.unreachable() && this.blocksLoose()) {
          RemovalButton({
            words: newBranchEllipsisText(this.lang),
            main: true,
            available: !this.removing && !this.creatingBranch,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              const entries = this.looseEntries();
              if (entries.length > 0) {
                this.branchTarget = entries[0];
                this.newBranchName = '';
                this.branchError = '';
              }
            },
          });
        }
        // A discard ends the work also while its worktree has to stay.
        if (this.inspected !== undefined && (!this.unreachable() || this.dropsBranch()) && !this.blocksLoose()) {
          Button() {
            Row({ space: 8 }) {
              if (this.removing) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 15 });
              }
              Text(this.removeLabel())
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill);
            }
          }
          .width('100%')
          .height(46)
          .backgroundColor(this.palette.dangerStrong)
          .borderRadius(14)
          .enabled(this.ready())
          .opacity(this.ready() ? 1 : 0.45)
          .onClick((): void => { void this.answer(); });
        }
        RemovalButton({
          words: this.s().keep,
          available: !this.removing && !this.creatingBranch,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.onClose(),
        });
      }
    }
    .width('100%')
    .padding({ bottom: 16 });
  }

  @Builder
  private NewBranchForm() {
    Column({ space: 10 }) {
      Text(newBranchTitleText(this.lang))
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .width('100%');
      if ((this.branchTarget?.repoName ?? '').length > 0) {
        this.PlacePart('folder', this.branchTarget?.repoName ?? '');
      }
      Text(newBranchFromCommitText(this.lang, shortLooseCommitHead(this.branchTarget?.head ?? '')))
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');
      TextInput({
        text: this.newBranchName,
        placeholder: newBranchNamePlaceholderText(this.lang),
      })
        .placeholderColor(this.palette.faint)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .padding(12)
        .enabled(!this.creatingBranch)
        .onChange((value: string): void => {
          this.newBranchName = value;
          this.branchError = '';
        });
      if (this.branchError.length > 0) {
        RemovalFact({
          icon: 'alert', tint: this.palette.dangerStrong, ink: this.palette.ink,
          textSizeIndex: this.store.textSizeIndex, words: this.branchError,
        });
      }
      Row({ space: 10 }) {
        Button(cancelActionText(this.lang))
          .height(44)
          .layoutWeight(1)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(14)
          .enabled(!this.creatingBranch)
          .onClick((): void => { this.resetNewBranch(); });
        Button() {
          Row({ space: 8 }) {
            if (this.creatingBranch) {
              TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 15 });
            }
            Text(createBranchActionText(this.lang))
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill);
          }
        }
        .height(44)
        .layoutWeight(1)
        .backgroundColor(this.palette.inkFill)
        .borderRadius(14)
        .enabled(this.canSubmitNewBranch())
        .opacity(this.canSubmitNewBranch() ? 1 : 0.45)
        .onClick((): void => { void this.createBranch(); });
      }
      .width('100%');
    }
    .width('100%');
  }
}

/** Shows the questions asked with `askWorktreeRemoval`; one for the app. */
@Component
export struct WorktreeRemovalHost {
  @ObjectLink store: AppStore;
  @StorageProp(WORKTREE_ASKED_KEY) @Watch('onAsked') askedCount: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private open: boolean = false;
  private question: WorktreeQuestion | undefined = undefined;

  onAsked(): void {
    this.question = asked;
    asked = undefined;
    this.open = this.question !== undefined;
  }

  build() {
    Column()
      .width(0)
      .height(0)
      .bindSheet($$this.open, this.Sheet(), {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.card,
        // While it is removed, what it leaves is still to come.
        onWillDismiss: (action: DismissSheetAction): void => {
          if (this.question?.removal.removing !== true && this.question?.creatingBranch !== true) action.dismiss();
        },
      });
  }

  @Builder
  private Sheet() {
    WorktreeRemovalSheet({
      store: this.store,
      palette: this.palette,
      lang: this.lang,
      question: this.question,
      onClose: (): void => { this.open = false; },
    });
  }
}
