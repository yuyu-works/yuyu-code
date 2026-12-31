import { visibleInlineText, wordedText } from '@yuyu/kit';
import type { UnreadableWorkflow, WorkflowProblem } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  brokenWorkflowChangedText,
  brokenWorkflowFileGone,
  brokenWorkflowOnComputerText,
  hasBrokenWorkflowIdentity,
  brokenWorkflowRemoveUnconfirmedText,
  brokenWorkflowTargetFromRow,
  hostRemovesBrokenWorkflowFileSafely,
  removeBrokenWorkflowFile,
  unreadableWorkflowText,
} from '../yuyu/YuyuWorkflowText';
import type { BrokenWorkflowTarget } from '../yuyu/YuyuWorkflowText';

@Component
export struct WorkflowFileProblem {
  @ObjectLink @Watch('checkTarget') store: AppStore;
  @Prop hostId: string;
  @Prop rowIndex: number;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private expanded: boolean = false;
  @State private confirming: boolean = false;
  @State private removing: boolean = false;
  @State private notice: string = '';
  @State private unsupported: boolean = false;
  private closed: boolean = false;
  private current?: () => boolean;
  private target?: BrokenWorkflowTarget;

  aboutToDisappear(): void {
    this.closed = true;
    this.cancel();
  }

  // A refresh may keep the same list key but replace the file or its diagnostics.
  private row(): UnreadableWorkflow | undefined {
    return this.store.unreadableWorkflows.find((item: UnreadableWorkflow): boolean =>
      item.hostId === this.hostId && item.index === this.rowIndex && item.fileProblems !== undefined);
  }

  private reason(): string {
    const problems = this.row()?.fileProblems ?? [];
    if (!problems.length) return unreadableWorkflowText(this.lang);
    return problems.map((problem: WorkflowProblem): string => {
      const message = wordedText(problem.hostMessage, problem.message, this.lang);
      return problem.at ? problem.at + ': ' + message : message;
    }).join('\n');
  }

  private needsComputer(row?: UnreadableWorkflow): boolean {
    return row !== undefined && row.source !== 'unknown' && row.source !== 'official' &&
      !brokenWorkflowFileGone(row.fileProblems) &&
      (!hasBrokenWorkflowIdentity(row.filePath, row.hash) ||
        !hostRemovesBrokenWorkflowFileSafely(this.store.hostById(this.hostId)?.version));
  }

  private canRemove(row?: UnreadableWorkflow): boolean {
    if (!row?.removable || !row.id || brokenWorkflowFileGone(row.fileProblems)) return false;
    return !this.closed && !this.unsupported && hasBrokenWorkflowIdentity(row.filePath, row.hash) &&
      hostRemovesBrokenWorkflowFileSafely(this.store.hostById(this.hostId)?.version) &&
      this.store.isHostConnected(this.hostId) &&
      !this.store.workflowFor(this.hostId, row.id) &&
      !this.store.unreadableWorkflows.some((other: UnreadableWorkflow): boolean =>
        other.hostId === row.hostId && other.id === row.id && other.index !== row.index);
  }

  private cancel(): void {
    this.current = undefined;
    this.target = undefined;
    this.confirming = false;
  }

  checkTarget(): void {
    if (this.confirming && !this.current?.()) this.cancel();
  }

  private confirm(): void {
    const row = this.row();
    if (this.removing || !row || !this.canRemove(row)) return;
    const target = brokenWorkflowTargetFromRow(row);
    if (target === undefined) return;
    const host = this.hostId;
    const pairing = this.store.hostPairingKey(host);
    let guard: () => boolean;
    try {
      guard = this.store.hostWriteGuard(host);
    } catch {
      return;
    }
    this.current = (): boolean => this.hostId === host && this.row() === row && this.canRemove(row) &&
      guard() && this.store.hostPairingKey(host) === pairing;
    if (!this.current()) {
      this.cancel();
      return;
    }
    this.target = target;
    this.notice = '';
    this.confirming = true;
  }

  private async remove(): Promise<void> {
    const current = this.current;
    const target = this.target;
    if (!this.confirming || this.removing || !current || !target || !current()) {
      this.cancel();
      return;
    }
    this.confirming = false;
    this.removing = true;
    try {
      const result = await removeBrokenWorkflowFile(
        () => this.store.requireHostClient(this.hostId),
        target,
        current,
        (): string | undefined => this.store.hostById(this.hostId)?.version,
        (): void => { void this.store.refreshWorkflows(target.hostId); },
      );
      if (this.closed || this.hostId !== target.hostId) return;
      if (result.outcome === 'changed') {
        const message = brokenWorkflowChangedText(this.lang);
        this.notice = message;
        this.store.showToast(message, '', undefined, 'alert');
      } else if (result.outcome === 'unsupported') {
        this.unsupported = true;
        this.notice = brokenWorkflowOnComputerText(this.lang);
      } else if (result.outcome === 'failed') {
        this.notice = brokenWorkflowRemoveUnconfirmedText(this.lang);
      }
    } finally {
      this.current = undefined;
      this.target = undefined;
      this.removing = false;
    }
  }

  build() {
    Column({ space: 6 }) {
      Text(visibleInlineText(this.row()?.name ?? '')).fontSize(15).fontWeight(600).fontColor(this.palette.ink)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (this.expanded) {
        Text(this.reason()).fontSize(13).fontColor(this.palette.danger);
      } else {
        Text(visibleInlineText(this.reason())).fontSize(13).fontColor(this.palette.danger)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      if (this.confirming) {
        Text(this.lang === 'zh-CN' ? '从这台电脑移除此流程文件？' : 'Remove this workflow file from this computer?')
          .fontColor(this.palette.ink).fontSize(14);
        Row({ space: 16 }) {
          Text(this.lang === 'zh-CN' ? '取消' : 'Cancel').fontSize(14).fontColor(this.palette.control).height(44)
            .onClick((): void => this.cancel());
          Text(this.lang === 'zh-CN' ? '移除文件' : 'Remove file').fontSize(14).fontColor(this.palette.danger).height(44)
            .onClick((): void => { void this.remove(); });
        }
      } else {
        Row({ space: 16 }) {
          Text(this.lang === 'zh-CN' ? (this.expanded ? '收起' : '看原因') : (this.expanded ? 'Hide reason' : 'Show reason'))
            .fontSize(14).fontColor(this.palette.control).height(44)
            .onClick((): void => { this.expanded = !this.expanded; });
          if (this.canRemove(this.row())) {
            Text(this.lang === 'zh-CN' ? '移除' : 'Remove').fontSize(14).fontColor(this.palette.danger)
              .height(44).enabled(!this.removing).onClick((): void => this.confirm());
          }
        }
      }
      if (this.notice) {
        Text(this.notice).fontSize(13).fontColor(this.palette.danger);
      } else if (this.needsComputer(this.row())) {
        Text(brokenWorkflowOnComputerText(this.lang)).fontSize(13).fontColor(this.palette.ink2);
      }
    }
    .alignItems(HorizontalAlign.Start).width('100%').padding(13)
    .borderRadius(14).backgroundColor(this.palette.card);
  }
}
