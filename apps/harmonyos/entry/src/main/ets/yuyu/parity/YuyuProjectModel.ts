import {
  activeProjectOwnerByPath, canRemoveWorktree, isWorktreeLive, projectGroupPath,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { HomeNode, Project, ProjectRepository, ProjectSessionGroup, SessionSummary } from '../../../../../../yuyu_kit/src/main/ets/index';

export interface ProjectEditStart {
  action: 'rescan' | 'add' | 'ignore';
  repository?: string;
}

export function projectCheckText(zh: boolean): string {
  return zh ? '核对项目列表后才能移除项目。' : 'Wait for the project list to refresh before removing this project.';
}

export function projectChangedText(zh: boolean): string {
  return zh ? '项目已变，请重新打开' : 'The project changed. Reopen it to continue.';
}

export function repositoryKey(path: string, repoPath: string): string {
  const root = path.replace(/[\\/]+$/, '').replace(/\\/g, '/') + '/';
  const found = repoPath.replace(/\\/g, '/');
  return found.startsWith(root) ? found.slice(root.length) : repoPath;
}

// The menu and the live editor must agree, including after a rescan or an unsaved folder edit.
export function discoveredRepositories(project: Project, repositories: ProjectRepository[] = project.repositories ?? [],
  folders: string[] = project.folders ?? [], ignored: string[] = project.ignoreRepositories ?? []): ProjectRepository[] {
  return repositories.filter(repo => repo.path !== project.path && repo.source === 'discovered' &&
    !ignored.includes(repositoryKey(project.path, repo.path)) && !folders.includes(repo.path));
}

export interface ProjectTree {
  path: string;
  sessions: SessionSummary[];
  removable?: SessionSummary;
}

export function projectTrees(hostId: string, path: string, projects: Project[], sessions: SessionSummary[]): ProjectTree[] {
  if (!path) return [];
  const groups = new Map<string, ProjectTree>();
  const owners = activeProjectOwnerByPath(projects);
  const seen = new Set<string>();
  for (const session of sessions) {
    const tree = session.worktree;
    if (session.hostId !== hostId || !tree || !isWorktreeLive(tree) || session.archivedAt !== undefined ||
      seen.has(session.id) || projectGroupPath(owners, session.projectPath, session.scratch) !== path) continue;
    seen.add(session.id);
    let group = groups.get(tree.path);
    if (!group) {
      group = { path: tree.path, sessions: [] };
      groups.set(tree.path, group);
    }
    group.sessions.push(session);
    if (!group.removable && !session.parentId && !tree.externalWorktree && canRemoveWorktree(tree)) {
      group.removable = session;
    }
  }
  return Array.from(groups.values()).sort((a, b) => a.path.localeCompare(b.path));
}

export function treeState(state: string, chinese: boolean): string {
  switch (state) {
    case 'setup-failed': return chinese ? '设置失败' : 'Setup failed';
    case 'creating': return chinese ? '正在创建' : 'Creating';
    case 'setup': return chinese ? '正在设置' : 'Setting up';
    case 'missing': return chinese ? '找不到目录' : 'Folder missing';
    case 'ready':
    case 'active': return chinese ? '可用' : 'Ready';
    default: return chinese ? '状态未知' : 'Unknown';
  }
}

export function projectActivityGroups(nodes: HomeNode[]): ProjectSessionGroup[] {
  const groups: ProjectSessionGroup[] = [];
  const waiting = nodes.filter(node => node.needsYou);
  const running = nodes.filter(node => !node.needsYou && node.running);
  if (waiting.length) groups.push({ key: 'needs_you', kind: 'all', nodes: waiting });
  if (running.length) groups.push({ key: 'running', kind: 'all', nodes: running });
  return groups;
}

export function projectListMessage(language: string, reason: 'failed' | 'search' | 'running'): string {
  const zh = language === 'zh-CN';
  if (reason === 'running') return zh ? '正在运行' : 'Running';
  if (reason === 'failed') return zh ? '没读到会话' : 'Couldn’t read sessions';
  return zh ? '没有匹配的会话' : 'No matching sessions';
}
