import type { UIContext } from '@kit.ArkUI';
import type { HomeNode, SessionSummary } from '@yuyu/kit';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import type { ThemePalette } from '../../theme/Palette';
import { sessionStrings } from '../../theme/SessionStrings';
import type { AppLanguage } from '../../theme/Strings';
import { workflowCopy } from '../../theme/WorkflowStrings';
import { CatalogHost } from './YuyuCatalogHost';
import type { ListRow } from './YuyuProjectListModel';

// Bot work normally lives outside HomeTree. The existing pin, archive and
// sub-session controls take a node even for a standalone session.
export function workNode(session: SessionSummary): HomeNode {
  const waiting = session.phase === 'needs_you' || session.pendingRequestCount > 0;
  return {
    id: session.id, hostId: session.hostId, hostName: session.hostName, kind: 'session', session,
    projectPath: session.projectPath, scratch: !!session.scratch, createdAt: session.createdAt ?? session.updatedAt,
    updatedAt: session.updatedAt, pinnedAt: session.pinnedAt, pinScope: session.pinScope,
    children: [], subagents: [], needsYou: waiting, ownWaits: waiting, running: session.phase === 'running',
    requests: session.pendingRequestCount, failed: session.phase === 'error', opensByItself: false, group: 'recent',
  };
}

export function listNode(store: AppStore, row: ListRow): HomeNode | undefined {
  if (row.kind === 'task') {
    const task = store.tasks.find(t => t.id === row.id && t.hostId === row.hostId);
    if (!task || task.archivedAt !== undefined || !row.node || row.node.task?.id !== task.id) return undefined;
    return row.node;
  }
  if (row.kind !== 'session' || !row.session) return undefined;
  const session = store.findSession(row.session.id);
  return session && session.hostId === row.hostId && session.archivedAt === undefined ? workNode(session) : undefined;
}

export function confirmNodeDelete(ui: UIContext, store: AppStore, lang: AppLanguage, palette: ThemePalette,
  node: HomeNode, active: () => boolean, confirm: () => void, expired?: () => void): void {
  const id = node.hostId;
  if (!store.isHostConnected(id) || !active()) {
    expired?.();
    return;
  }
  const host = new CatalogHost(store, id);
  const session = node.session ? store.findSession(node.session.id) : undefined;
  const task = node.task ? store.tasks.find(t => t.hostId === id && t.id === node.task?.id) : undefined;
  if (!task && (!session || session.hostId !== id)) return;
  const w = sessionStrings(lang);
  const flow = workflowCopy(lang);
  showAppAlert(ui, {
    title: task ? flow.deleteTask : w.deleteConfirmTitle,
    message: task ? task.title + '\n' + flow.deleteTaskConfirm :
      w.deleteConfirmBody.replace('{title}', session?.title ?? '').replace('{host}', store.hostById(id)?.name ?? ''),
    primaryButton: { value: w.cancelButton, action: () => {} },
    secondaryButton: { value: w.deleteButton, fontColor: palette.dangerStrong, action: confirm },
  }, (): boolean => {
    const current = active() && host.current() && (task ? store.tasks.includes(task) :
      store.findSession(session?.id ?? '') === session);
    if (!current) expired?.();
    return current;
  }, () => confirmNodeDelete(ui, store, lang, palette, node, active, confirm, expired));
}
