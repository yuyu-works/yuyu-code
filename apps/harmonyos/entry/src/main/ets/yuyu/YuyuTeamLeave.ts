// The phone can end this membership. Task copies on computers always stay there.
import { LastLead } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  OpenTeam, TeamLeavePreview, TeamLeaveProject, TeamObstacle, TeamProject,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { teamProjectName, teamTitle } from './YuyuTeamViewText';
import { teamStepText } from './YuyuTeamStepText';

export interface TeamLeaveStep {
  stage: 'checking' | 'confirm' | 'waiting' | 'sending' | 'blocked';
  scope: string;
  preview: TeamLeavePreview | null;
  problem: TeamObstacle | null;
}

export interface TeamLeaveText {
  title: string;
  message: string;
  action: string;
  cancel: string;
  dissolve?: string;
}

export function teamLeaveScope(open: OpenTeam, projectId: string | null): string {
  const { server, team } = open;
  return JSON.stringify([server.serverId, server.accountId, team.teamId, team.deviceId, projectId]);
}

export function teamLeaveAction(project: boolean, language: string): string {
  return language.toLowerCase().startsWith('zh') ? (project ? '退出项目' : '退出团队') :
    (project ? 'Leave project' : 'Leave team');
}

export function teamLeavePending(confirmed: boolean, language: string): string {
  if (language.toLowerCase().startsWith('zh')) {
    return confirmed ? '已退出。这台手机还没清理完，刷新后会继续清理。' : '还无法确认是否已退出。请联网后刷新，核对期间相关内容会暂时隐藏。';
  }
  return confirmed ? 'You’ve left. Refresh to finish clearing this phone’s copy.' :
    'We couldn’t confirm whether you left. Refresh when online. The affected content stays hidden until then.';
}

export function teamLeaveUnconfirmed(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '暂时无法访问这个项目。这台手机没有收到退出确认，已隐藏项目内容。请向项目负责人核实成员资格。'
    : 'This project is unavailable. The phone didn’t receive confirmation and has hidden its content. ' +
      'Check your membership with a project lead.';
}

function why(problem: TeamObstacle, zh: boolean, team: boolean, hosted: boolean, onlyMember: boolean): string {
  switch (problem.reason) {
    case 'leave-unsupported':
      if (hosted) return zh ? '暂时无法在手机上退出团队。请在电脑上退出。' : 'You can’t leave from this phone yet. Leave from a computer.';
      return zh ? '这台服务器还不支持在手机上退出团队。请在电脑上退出，或请管理员更新服务器。' :
        'This server doesn’t support leaving a team from your phone yet. ' +
        'Leave from your computer, or ask an admin to update the server.';
    case 'team-owner':
      if (onlyMember) {
        return zh ? '团队里只有你一个人，不用转让。到官网「我的账号 › 团队」里解散它就行。' :
          'You’re the only member of this team. You can dissolve it under My account › Teams on the website without transferring ownership.';
      }
      return zh ? '你是团队所有者。先把团队转让给另一位成员；想解散，先移出其他成员，再到官网「我的账号 › 团队」里解散。' :
        'You own this team. Transfer ownership to another member first. To dissolve the team, remove all other members, then go to My account › Teams on the website.';
    case 'last-member':
      return zh ? '项目里只剩你一人。请先添加其他成员并指定负责人，或退出整个团队。' :
        'You’re the only member. Add another member and make them a lead first, or leave the whole team.';
    case 'last-lead': {
      const names = problem instanceof LastLead ? problem.projects : [];
      const lead = zh ? '你是唯一的负责人。请先在电脑上把其他项目成员设为负责人。' :
        'You’re the last lead. Make another project member a lead on a computer first.';
      return [lead, ...names].join('\n');
    }
    case 'restoring':
      return zh ? '服务器正在从备份恢复，请恢复完成后再试。' : 'Try again after the server finishes restoring its backup.';
    case 'sign-in':
      return zh ? '请重新登录后再试。' : 'Sign in again and retry.';
    case 'too-often':
      return teamStepText('tooOften', zh ? 'zh' : 'en');
    case 'not-allowed':
      return zh ? '当前账号或设备无法退出这个团队。' : 'This account or device cannot leave the team.';
    case 'changed':
    case 'gone':
      if (team && problem.reason === 'changed') {
        return zh ? '成员或项目有变化，或确认已过期。请查看最新范围后重新确认。' :
          'Membership changed or the preview expired. Review the projects and confirm again.';
      }
      return zh ? '成员或项目有变化。请刷新后重新确认。' : 'Membership or projects changed. Refresh and confirm again.';
    case 'cannot-keep':
      return zh ? '这台手机暂时无法保存更改。请检查存储空间后刷新。' :
        'This phone couldn’t save the change. Check its storage and refresh.';
    default:
      if (team && problem.reason === 'refused') {
        return zh ? '服务器暂时无法核对退出范围。请刷新团队列表，稍后再试。' :
          'The server can’t verify which projects you’d leave. Refresh the team list and try again later.';
      }
      return zh ? '暂时无法退出。请检查网络，刷新后再试。' : 'Couldn’t leave. Check your connection, refresh and try again.';
  }
}

export function teamLeaveText(
  open: OpenTeam, projectId: string | null, step: TeamLeaveStep, language: string, hosted: boolean = false
): TeamLeaveText {
  const zh = language.toLowerCase().startsWith('zh');
  const action = teamLeaveAction(projectId !== null, language);
  const cancel = zh ? '取消' : 'Cancel';
  if (step.problem !== null) {
    const people = open.team.content?.people;
    const onlyMember = people?.length === 1 && people[0].accountId === open.server.accountId;
    const text: TeamLeaveText = {
      title: action, message: why(step.problem, zh, projectId === null, hosted, onlyMember),
      action: '', cancel: zh ? '返回' : 'Back',
    };
    if (hosted && projectId === null && step.problem.reason === 'team-owner') {
      text.dissolve = zh ? '去官网解散' : 'Dissolve on the website';
    }
    return text;
  }
  if (step.stage === 'waiting') {
    const message = zh ? '请求较多，约一分钟后继续核对成员。' :
      'We’ll resume checking members in about a minute.';
    return { title: action, message, action: '', cancel };
  }
  if (step.stage === 'checking' || step.stage === 'sending') {
    const busy = step.stage === 'checking' ? (zh ? '正在核对成员…' : 'Checking members…') :
      (zh ? '正在退出…' : 'Leaving…');
    return { title: busy, message: '', action: '', cancel: step.stage === 'checking' ? cancel : '' };
  }
  const project = open.team.content?.projects.find((p: TeamProject): boolean => p.id === projectId);
  const name = project === undefined ? teamTitle(open.team, language) : teamProjectName(project, language);
  const title = zh ? `${action}「${name}」？` : `${action} “${name}”?`;
  const lines = [projectId === null
    ? (zh ? '你将退出团队及其所有项目。这台手机会清除这个团队的密钥和缓存。重新加入需要新的邀请。' :
      'You’ll leave this team and all its projects. This phone will clear their keys and cached data. ' +
      'You’ll need a new invitation to rejoin.')
    : (zh ? '你仍是团队成员。这台手机只会清除这个项目的密钥和缓存。想再加入，请让项目负责人把你加回来。' :
      'You’ll stay in the team. This phone will clear only this project’s keys and cached data. ' +
      'Ask a project lead to add you back if you want to rejoin.')];
  lines.push(zh ? '你在其中运行的任务会停止。电脑上未交付的代码会保留，请先在电脑上检查需要交付的改动。' :
    'Your running tasks there will stop. Undelivered code stays on your computers. Check any changes you need to deliver before leaving.');
  if (projectId === null && step.preview !== null) {
    const names = new Map<string, string>();
    open.team.content?.projects.forEach((p: TeamProject): void => {
      names.set(p.id, p.name);
    });
    const empty: string[] = [];
    const others: string[] = [];
    step.preview.projects.forEach((p: TeamLeaveProject): void => {
      const name = names.get(p.id);
      const label = name && name !== p.code ? `${name} (${p.code})` : p.code;
      const role = p.role === 'lead' ? (zh ? '负责人' : 'Lead') : (zh ? '成员' : 'Member');
      const count = zh ? `${p.memberCount} 人` : p.memberCount === 1 ? '1 member' : `${p.memberCount} members`;
      (p.willEmpty ? empty : others).push(`${label} · ${role} · ${count}`);
    });
    if (step.preview.projects.length === 0) {
      lines.push(zh ? '你在这个团队没有参与的项目。' : 'You belong to no projects in this team.');
    } else {
      lines.push(zh ? `将退出 ${step.preview.projects.length} 个项目，人数含你本人。` :
        `Projects you’ll leave (${step.preview.projects.length}). Member counts include you.`);
    }
    if (empty.length > 0) {
      if (hosted) {
        lines.push(zh ? '以下项目将没有成员，之后只能用项目恢复码重新打开。' :
          'These projects will have no members. Only a project recovery code can reopen them.');
      } else {
        lines.push(zh ? '以下项目将没有成员，之后只能用项目恢复码或公司的恢复密钥重新打开。' :
          'These projects will have no members. Only a project recovery code or company recovery key can reopen them.');
      }
      lines.push(empty.join('\n'));
    }
    if (others.length > 0) {
      lines.push(zh ? '退出后仍有成员的项目' : 'Projects that will still have members');
      lines.push(others.join('\n'));
    }
  }
  return { title, message: lines.join('\n\n'), action: zh ? `确认${action}` : `Confirm and ${action.toLowerCase()}`, cancel };
}
