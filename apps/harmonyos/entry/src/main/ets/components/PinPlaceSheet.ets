// Shared app-drawn Pin places picker menu and pin/archive execution helpers.
// Enforces:
// - Nothing is pinned before the user picks a place.
// - Places always appear in order: Pin in project -> Pin on this computer -> Pin globally (+ separator + Unpin).
// - Trailing tick at the end of the row, never in front, with no empty slot in front.
// - Disabled Pin globally on hosts without sidebarPins shows "Update <computer> first" / "要先更新 <电脑名>".
// - Optimistic local transition with list animation (skipped on reduceMotion), rollback + error toast on refusal,
//   and Undo toast when the new place is out of view.

import {
  HOME_PINNED_COLLAPSED_KEY,
  IOS_PARITY_UI,
  buildPinMenuModel,
  effectiveSessionPinScope,
} from '@yuyu/kit';
import type {
  ContainerPinScope,
  PinItemKind,
  PinMenuModel,
  PinMenuOption,
  PinScope,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import {
  pinPlaceLabel,
  pinStrings,
  pinToastMessage,
  pinUpdateFirstLabel,
} from '../theme/PinStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { Scrim } from './Scrim';

export interface PinTarget {
  kind: PinItemKind;
  hostId: string;
  hostName: string;
  title: string;
  sessionId?: string;
  taskId?: string;
  projectPath?: string | null;
  botId?: string;
  isScratch?: boolean;
  currentScope: PinScope | null;
  /** True when the destination place may be out of view and warrants a short notice with Undo. */
  outOfView?: boolean;
}

export function buildPinMenuForTarget(store: AppStore, target: PinTarget): PinMenuModel {
  return buildPinMenuModel({
    kind: target.kind,
    currentScope: target.currentScope,
    showComputerPlace: store.showsComputerPinPlace(),
    supportsSidebarPins: store.hostSupportsSidebarPins(target.hostId),
    hostName: target.hostName,
    isScratch: target.isScratch === true,
    pinnable: true,
  });
}

function pinGuard(store: AppStore, target: PinTarget): (() => boolean) | undefined {
  if (!IOS_PARITY_UI) return undefined;
  if (target.kind === 'project' || target.kind === 'no_project') {
    return store.projectPinGuard(target.hostId, target.projectPath ?? null);
  }
  if (target.kind === 'session' && target.sessionId) return store.sessionPinGuard(target.sessionId);
  if (target.kind === 'task' && target.taskId) return store.taskWriteGuard(target.hostId, target.taskId);
  return undefined;
}

async function applyTargetPinState(
  store: AppStore,
  target: PinTarget,
  scope: PinScope | null,
  onTaskApplied?: (current: () => boolean) => void,
): Promise<boolean> {
  const pinned = scope !== null;
  if (target.hostId.length === 0) return false;
  // Undo can restore a legacy computer pin even in a layout that hides that place.
  if (scope !== null && scope !== 'global' && !buildPinMenuForTarget(store, target).options.some((option: PinMenuOption): boolean =>
    option.scope === scope && !option.disabled)) return false;
  if (target.kind === 'session' && target.sessionId !== undefined) {
    if (!target.sessionId.startsWith(target.hostId + '/')) return false;
    return store.pinSession(target.sessionId, pinned, scope ?? undefined);
  }
  if (target.kind === 'task' && target.taskId !== undefined) {
    return store.pinTask(target.hostId, target.taskId, pinned, scope ?? undefined, onTaskApplied);
  }
  if (target.kind === 'project' || target.kind === 'no_project') {
    if (target.kind === 'project' && !target.projectPath) return false;
    const path: string | null = target.kind === 'no_project' ? null : (target.projectPath ?? null);
    const cScope: ContainerPinScope | undefined = scope === 'sidebar' ? 'sidebar' : (pinned ? 'global' : undefined);
    return store.pinProject(target.hostId, path, pinned, cScope);
  }
  if (target.kind === 'bot' && target.botId !== undefined) {
    const cScope: ContainerPinScope | undefined = scope === 'sidebar' ? 'sidebar' : (pinned ? 'global' : undefined);
    return store.pinBot(target.hostId, target.botId, pinned, cScope);
  }
  return false;
}

/**
 * Applies a chosen pin place (or null to unpin) with list animation, Pinned section auto-expand,
 * error notice on host refusal, and Undo toast when the new place is out of view.
 */
export async function executePinChoice(
  store: AppStore,
  target: PinTarget,
  nextScope: PinScope | null,
  lang: AppLanguage,
  uiContext?: UIContext,
): Promise<boolean> {
  const valid = pinGuard(store, target);
  if (valid && !valid()) return false;
  const owner = valid ? store.projectWriteGuard(target.hostId) : undefined;
  const prevScope = target.currentScope;
  // On a sidebarPins host, picking any place for a legacy phone-local Bot pin migrates it to the host.
  const isMigratingLocalBot =
    target.kind === 'bot' &&
    target.botId !== undefined &&
    store.hostSupportsSidebarPins(target.hostId) &&
    store.botPinOf(target.hostId, target.botId)?.localOnly === true;
  // Selecting the already-ticked place is a no-op (and never rewrites a legacy 'global' pin in flat/1-host mode).
  const alreadyChecked =
    !isMigratingLocalBot &&
    nextScope !== null &&
    (prevScope === nextScope ||
      (!store.showsComputerPinPlace() && nextScope === 'sidebar' && prevScope === 'global'));
  if (alreadyChecked) {
    return true;
  }
  if (
    !store.demoOnly &&
    (nextScope === 'sidebar' ||
      (nextScope === 'global' && !store.showsComputerPinPlace()))
  ) {
    AppStorage.setOrCreate<boolean>(HOME_PINNED_COLLAPSED_KEY, false);
  }

  let taskApplied: (() => boolean) | undefined = undefined;
  let runPromise: Promise<boolean> | undefined = undefined;
  const start = (): void => {
    if (!valid || valid()) {
      runPromise = applyTargetPinState(store, target, nextScope, (current: () => boolean): void => {
        taskApplied = current;
      });
    }
  };
  if (uiContext !== undefined && !store.reduceMotion) {
    uiContext.animateTo({ duration: 240, curve: Curve.EaseOut }, start);
  } else {
    start();
  }
  const ok = runPromise !== undefined ? await runPromise : false;
  if (owner && !owner()) return false;
  const copy = pinStrings(lang);
  if (!ok) {
    if (!IOS_PARITY_UI || target.kind !== 'task') store.showToast(copy.pinFailedToast, '', undefined, 'alert');
    return false;
  }
  // The first caller of a shared task write owns the single Undo action.
  if (IOS_PARITY_UI && target.kind === 'task' && !taskApplied) return true;
  if (target.outOfView === true) {
    const samePin = taskApplied ?? pinGuard(store, target);
    const toastMsg = pinToastMessage(nextScope, lang);
    const icon = nextScope !== null ? 'pin' : 'unpin';
    store.showToast(toastMsg, copy.undoAction, (): void => {
      const undoStart = (): void => {
        if (samePin && !samePin()) return;
        void applyTargetPinState(store, target, prevScope).then((restored: boolean): void => {
          if (!restored && (!owner || owner()) && (!IOS_PARITY_UI || target.kind !== 'task')) {
            store.showToast(copy.pinFailedToast, '', undefined, 'alert');
          }
        });
      };
      if (uiContext !== undefined && !store.reduceMotion) {
        uiContext.animateTo({ duration: 240, curve: Curve.EaseOut }, undoStart);
      } else {
        undoStart();
      }
    }, icon);
  }
  return true;
}

/**
 * Archives a session (clearing its pin) and presents an Undo toast that restores both the session
 * and its previous pin place.
 */
export async function archiveSessionWithPinUndo(
  store: AppStore,
  fullSessionId: string,
  lang: AppLanguage,
  subSessions: boolean = true,
): Promise<boolean> {
  const existing = store.findSession(fullSessionId);
  const prevPinScope: PinScope | null = existing !== undefined
    ? effectiveSessionPinScope(existing.pinnedAt, existing.pinScope)
    : null;
  const owner = IOS_PARITY_UI && existing ? store.projectWriteGuard(existing.hostId) : undefined;
  const ok = await store.archiveSession(fullSessionId, subSessions);
  if (ok && (!owner || owner())) {
    const copy = pinStrings(lang);
    store.showToast(copy.archivedToast, copy.undoAction, (): void => {
      if (owner && !owner()) return;
      void store.unarchiveSessionRestoringPin(fullSessionId, prevPinScope);
    }, 'undo');
  }
  return ok;
}

/**
 * Archives a workflow task (clearing its pin) and presents an Undo toast that restores both the task
 * and its previous pin place.
 */
export async function archiveTaskWithPinUndo(
  store: AppStore,
  hostId: string,
  taskId: string,
  lang: AppLanguage,
): Promise<boolean> {
  let sameArchive: (() => boolean) | undefined;
  const prevPinScope = await store.archiveTaskClearingPin(hostId, taskId, (current: () => boolean): void => {
    sameArchive = current;
  });
  if (prevPinScope === undefined) return false;
  if (IOS_PARITY_UI && !sameArchive) return true;
  if (sameArchive && !sameArchive()) return false;
  const copy = pinStrings(lang);
  store.showToast(copy.archivedToast, copy.undoAction, (): void => {
    if (sameArchive && !sameArchive()) return;
    void store.unarchiveTaskRestoringPin(hostId, taskId, prevPinScope);
  }, 'undo');
  return true;
}

/**
 * App-drawn floating Pin places picker.
 * Tick sits strictly at the end of the active row with no empty slot in front.
 */
@Component
export struct PinPlaceSheet {
  @ObjectLink store: AppStore;
  @Prop target: PinTarget;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  canSubmit?: () => boolean;
  onDismiss: () => void = () => {};

  private model(): PinMenuModel {
    return buildPinMenuForTarget(this.store, this.target);
  }

  private chooseScope(scope: PinScope): void {
    if (this.canSubmit && !this.canSubmit()) {
      this.onDismiss();
      return;
    }
    const currentTarget = this.target;
    this.onDismiss();
    void executePinChoice(this.store, currentTarget, scope, this.lang, this.getUIContext());
  }

  private chooseUnpin(): void {
    if (this.canSubmit && !this.canSubmit()) {
      this.onDismiss();
      return;
    }
    const currentTarget = this.target;
    this.onDismiss();
    void executePinChoice(this.store, currentTarget, null, this.lang, this.getUIContext());
  }

  @Builder
  private OptionRow(opt: PinMenuOption) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(pinPlaceLabel(opt.scope, this.lang))
          .fontSize(scaledFont(15.5, this.store.textSizeIndex))
          .fontWeight(opt.checked ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(opt.disabled ? this.palette.faint : this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (opt.disabled && opt.needsHostUpdateName !== undefined && opt.needsHostUpdateName.length > 0) {
          Text(pinUpdateFirstLabel(opt.needsHostUpdateName, this.lang))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (opt.checked) {
        YuyuIcon({
          icon: 'check',
          iconSize: 16,
          tint: opt.disabled ? this.palette.faint : this.palette.control,
        });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 46 })
    .padding({ left: 16, right: 16, top: 9, bottom: 9 })
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
    .enabled(!opt.disabled)
    .stateStyles({
      pressed: {
        .backgroundColor(opt.disabled ? Color.Transparent : this.palette.hover)
      },
    })
    .onClick((): void => {
      if (!opt.disabled) {
        this.chooseScope(opt.scope);
      }
    });
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 0 }) {
        // Header: item title + computer name (matches desktop context menu header)
        Row({ space: 10 }) {
          Text(this.target.title)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.target.hostName.length > 0) {
            Text(this.target.hostName)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 112 });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        Divider()
          .color(this.palette.lineSubtle)
          .strokeWidth(0.5);

        Column({ space: 2 }) {
          ForEach(this.model().options, (opt: PinMenuOption) => {
            this.OptionRow(opt);
          }, (opt: PinMenuOption): string =>
            `${opt.scope}:${opt.checked ? 1 : 0}:${opt.disabled ? 1 : 0}:${opt.needsHostUpdateName ?? ''}`);
        }
        .width('100%')
        .padding({ left: 4, right: 4, top: 4, bottom: 4 });

        if (this.model().showUnpin) {
          Divider()
            .color(this.palette.lineSubtle)
            .strokeWidth(0.5)
            .margin({ left: 12, right: 12 });

          Column() {
            Row() {
              Text(pinStrings(this.lang).unpinAction)
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Normal)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .layoutWeight(1);
            }
            .width('100%')
            .constraintSize({ minHeight: 46 })
            .padding({ left: 16, right: 16, top: 9, bottom: 9 })
            .borderRadius(12)
            .alignItems(VerticalAlign.Center)
            .stateStyles({
              pressed: {
                .backgroundColor(this.palette.hover)
              },
            })
            .onClick((): void => this.chooseUnpin());
          }
          .width('100%')
          .padding({ left: 4, right: 4, top: 4, bottom: 4 });
        }
      }
      .width('82%')
      .constraintSize({ maxWidth: 320 })
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.isDark ? '#33FFFFFF' : this.palette.line })
      .shadow({ radius: 24, color: this.isDark ? '#66000000' : '#33000000', offsetY: 8 })
      .clip(true)
      .onClick((): void => {});
    }
    .width('100%')
    .height('100%');
  }
}
