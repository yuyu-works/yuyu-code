import { visibleInlineText, wordedText } from '@yuyu/kit';
import type { UnreadableWorkflow, WorkflowProblem } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { unreadableWorkflowText } from '../yuyu/YuyuWorkflowText';

/** Computers below 0.2.18 delete every matching workflow file on workflows.remove. */
export function hostRemovesBrokenWorkflowFileSafely(version?: string): boolean {
  const trimmed = (version ?? '').trim();
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(trimmed);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 0) return true;
  if (minor > 2) return true;
  if (minor < 2 || patch < 18) return false;
  return match[4] === undefined || patch > 18;
}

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

  aboutToDisappear(): void {
    this.closed = true;
    this.current = undefined;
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

  private canRemove(row?: UnreadableWorkflow): boolean {
    return !this.closed && !this.unsupported && !!row?.removable && !!row.id &&
      this.store.isHostConnected(this.hostId) &&
      hostRemovesBrokenWorkflowFileSafely(this.store.hostById(this.hostId)?.version) &&
      !this.store.workflowFor(this.hostId, row.id) &&
      !this.store.unreadableWorkflows.some((other: UnreadableWorkflow): boolean =>
        other.hostId === row.hostId && other.id === row.id && other.index !== row.index);
  }

  private cancel(): void {
    this.current = undefined;
    this.confirming = false;
  }

  checkTarget(): void {
    if (this.confirming && !this.current?.()) this.cancel();
  }

  private confirm(): void {
    const row = this.row();
    if (this.removing || !row || !this.canRemove(row)) return;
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
    if (!this.current()) return;
    this.notice = '';
    this.confirming = true;
  }

  private async remove(): Promise<void> {
    const current = this.current;
    const id = this.row()?.id;
    if (!id || !this.confirming || this.removing || !current || !current()) {
      this.cancel();
      return;
    }
    this.confirming = false;
    this.removing = true;
    try {
      const client = this.store.requireHostClient(this.hostId);
      const request = client.wire.removeWorkflow(id);
      const timer = setTimeout((): void => client.cancelRequest(request.id, 'Request timed out'), 15000);
      try {
        // workflowsChanged refreshes the library. Never erase a replacement with the same id locally.
        const reply = await client.call(request, undefined, current, 'noReplay');
        if (!reply.workflowsChanged) throw new Error('Unconfirmed removal');
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      if (!current()) return;
      this.unsupported = error instanceof HostCallError && ['unknown_method', 'method_not_found'].includes(error.code);
      this.notice = this.lang === 'zh-CN' ? '未能确认移除结果，请刷新流程库。' :
        'Removal not confirmed. Refresh the workflow library.';
    } finally {
      this.current = undefined;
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
      }
    }
    .alignItems(HorizontalAlign.Start).width('100%').padding(13)
    .borderRadius(14).backgroundColor(this.palette.card);
  }
}
