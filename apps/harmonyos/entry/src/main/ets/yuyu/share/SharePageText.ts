import { formatDiskBytes } from '../../../../../../yuyu_kit/src/main/ets/model/HostLoadModels';
import type { ShareAccess } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { sharingErrorWords } from '../YuyuServerCopy';
import type { Head, Note, Notice, ShareButton, SharePageData, Sub } from './SharePage';
import type { Availability, ShareSnapshot } from './ShareSession';

export interface NoticeText {
  title: string;
  detail?: string;
}

export function levelName(value: ShareAccess, zh: boolean): string {
  if (value === 'code') return zh ? '访问密码' : 'Access code';
  if (value === 'private') return zh ? '私密' : 'Private';
  return zh ? '公开' : 'Public';
}

export function levelHint(value: ShareAccess, zh: boolean): string {
  if (value === 'private') return zh ? '只有你能看' : 'Only you can see it';
  if (value === 'code') return zh ? '有链接和访问密码的人才能看' : 'Anyone with the link and its access code can open it.';
  return zh ? '拿到链接的人都能看' : 'Anyone with the link can open it.';
}

export function statusText(state: Availability, zh: boolean): string {
  switch (state) {
    case 'pending': return zh ? '还没核实上次是否发布成功，点「刷新」再查一次。' :
      'Waiting for the computer to confirm the last publish. Refresh to check again.';
    case 'unreached': return zh ? '暂时连不上分享服务，点「刷新」再查一次。' :
      'Can’t reach the sharing service. Refresh to check again.';
    case 'forbidden': return zh ? '你没有权限管理这台电脑的分享。' : 'You don’t have permission to manage sharing on this computer.';
    case 'unsupported': return zh ? '这台电脑不支持发布页面。' : 'This computer doesn’t support publishing pages.';
    case 'failed': return zh ? '没能从电脑读到分享状态，点「刷新」再查一次。' : 'Couldn’t read the sharing status from the computer. Try refreshing.';
    default: return '';
  }
}

export function readProblem(snapshot: ShareSnapshot, zh: boolean): string {
  const state = snapshot.availability;
  if (state !== 'pending' && state !== 'unreached') return statusText(state, zh);
  const lines: string[] = [];
  if (state === 'pending') lines.push(statusText(state, zh));
  if (snapshot.data.unmatched) lines.push(noticeText('unmatched', snapshot.data, '', zh).title);
  if (snapshot.data.destinationChanged) lines.push(noticeText('destinationChanged', snapshot.data, '', zh).title);
  if (state === 'unreached' || snapshot.plan.refreshProblem === 'unreached') lines.push(statusText('unreached', zh));
  return lines.join('\n');
}

export function heading(head: Head | undefined, data: SharePageData, zh: boolean): string {
  switch (head) {
    case 'private': return levelHint('private', zh);
    case 'code': return zh ? '有密码的人\n才能看' : 'Anyone with\nthe code';
    case 'public': return zh ? '拿到链接的人都能看' : 'Anyone with the link';
    case 'new': return data.unmatched ? (zh ? '要重新发布吗？' : 'Publish again?') : (zh ? '还没发布' : 'Not published yet');
    case 'publishing': return data.failed ? (zh ? '正在核实' : 'Checking status') : (zh ? '正在发布' : 'Publishing');
    case 'publishFailed': return zh ? '没发布成功' : 'It didn’t publish';
    case 'publishUnconfirmed': return zh ? '还没确认\n是否发布成功' : 'Publish status\nunconfirmed';
    case 'accessUnconfirmed': return zh ? '访问方式待确认' : 'Access uncertain';
    case 'updateFailed': return zh ? '第 ' + data.head + ' 版\n没换上去' : 'Version ' + data.head + '\ndidn’t go up';
    case 'takenDown': return zh ? '这一页\n被下架了' : 'This page\nwas taken down';
    case 'nowhere': return zh ? '还没有\n能发布的地方' : 'Nowhere to\npublish yet';
    default: return '';
  }
}

function age(ms: number, zh: boolean, compact: boolean): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return zh ? '刚刚' : (compact ? 'now' : 'just now');
  if (minutes < 60) return minutes + (zh ? ' 分钟前' : (compact ? 'm' : ' min ago'));
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (zh ? ' 小时前' : (compact ? 'h' : ' hr ago'));
  const days = Math.floor(hours / 24);
  if (days === 1) return zh ? '昨天' : (compact ? '1d' : 'yesterday');
  return days + (zh ? ' 天前' : (compact ? 'd' : ' days ago'));
}

export function subtitle(sub: Sub, data: SharePageData, now: number, zh: boolean, compact: boolean): string {
  const version = data.page?.version ?? 0;
  const time = data.page?.publishedAt ?? 0;
  if (data.doing === 'publish' && data.failed) return zh ? '正在等电脑确认上次发布的结果' : 'Waiting for the computer to confirm the last publish.';
  switch (sub) {
    case 'version': {
      const prefix = zh ? '第 ' + version + ' 版' : (compact ? 'v' : 'Version ') + version;
      if (time <= 0) return prefix;
      const when = age(now - time, zh, compact);
      if (compact) return prefix + ' · ' + when;
      return prefix + (zh ? '，' + when + '发布' : ', ' + when);
    }
    case 'auto': return zh ? '有新版自动换上' : (compact ? 'Auto-updates' : 'Updates itself');
    case 'watching': return String(data.visitors ?? 0) + (zh ? ' 人正在看' : ' viewing');
    case 'onCloudflare': return zh ? '发布在你自己的 Cloudflare 上' : 'On your own Cloudflare';
    case 'newHint': return zh ? '发布后会有一个链接，\n别人用浏览器就能看' : 'You get a link that\nopens in any browser';
    case 'willBePrivate': return zh ? '发好后只有你能看' : 'Only you will see it';
    case 'willBeCode': return zh ? '发好后有密码的人能看' : 'Anyone with the code will see it';
    case 'willBePublic': return zh ? '发好后拿到链接的人都能看' : 'Anyone with the link will see it';
    case 'reason':
      if (data.failed?.reason === 'rate_limited') return zh ? '发得太勤了，过几分钟再试' : 'Too many in a short time. Try again in a few minutes';
      return zh ? '连不上分享服务' : 'Can’t reach the sharing service';
    case 'stillOld': return zh ? '链接上还是第 ' + version + ' 版' : 'The link still shows ' + version;
  }
}

function reasonText(data: SharePageData, computer: string, zh: boolean): string {
  const failed = data.failed;
  if (!failed) return '';
  if (failed.reason === 'unconfirmed') return zh ? '点「再试一次」先核实。如果没发布，会按原设置再试一次。' :
    'Try again to check. If the page wasn’t published, we’ll retry once with the same settings.';
  const generic = zh ? '分享服务暂时不可用，请稍后再试。' : 'Sharing is unavailable. Please try again later.';
  return sharingErrorWords(failed.error ?? failed, zh ? 'zh-CN' : 'en', generic, computer);
}

function noticeText(kind: Notice, data: SharePageData, computer: string, zh: boolean): NoticeText {
  const email = data.page?.accountEmail?.trim();
  const storage = data.status?.kettu.storage;
  const changed = zh ? '发布位置或账号变了，请重新确认后再发布。' : 'The destination or account changed. Check it before publishing again.';
  switch (kind) {
    case 'accessUnconfirmed': {
      const access = data.page?.unconfirmed;
      let risk = zh ? '这一页可能还在线上。' : 'This page may still be online.';
      if (access === 'public') risk = zh ? '拿到链接的人可能都能打开这一页。' : 'Anyone with the link may be able to open this page.';
      if (access === 'code') risk = zh ? '有访问密码的人可能还能打开这一页。' : 'People with an access code may be able to open this page.';
      return { title: risk, detail: zh ? '先刷新确认，再分享。' : 'Refresh to check before sharing.' };
    }
    case 'destinationChanged': return { title: changed };
    case 'unreached': return { title: statusText('unreached', zh) };
    case 'checkFailed': return { title: zh ? '这次没能核实发布状态，点「刷新」可再查一次。' :
      'Couldn’t check the publish status. Refresh to check again.' };
    case 'unmatched': return { title: zh ? '可能已经发布过这一页，电脑找不到唯一对应的页面。' :
      'This page may already be online. The computer couldn’t identify a single match.',
      detail: data.destinationChanged ? changed : zh ? '重新发布前，先到电脑的「设置 › 分享」看看。' :
        'Check Settings › Sharing on your computer before publishing again.' };
    case 'newer': return { title: zh ? '第 ' + data.head + ' 版写好了' : 'Version ' + data.head + ' is ready',
      detail: subtitle('stillOld', data, 0, zh, false) };
    case 'codeLocked': return { title: zh ? '输错太多次，先锁上了' : 'Locked after too many wrong codes',
      detail: zh ? '换一个密码，大家就能再进来' : 'A new code lets people in again' };
    case 'nearlyFull': {
      const left = formatDiskBytes(Math.max(0, (storage?.limit ?? 0) - (storage?.used ?? 0)));
      return { title: zh ? '云端快满了，还剩 ' + left : 'Cloud storage is almost full, ' + left + ' left',
        detail: zh ? '去「设置 › 分享」取消几页就能腾出来' : 'Unpublish a few pages in Settings › Sharing' };
    }
    case 'otherAccount': return { title: zh ? '用' + (email ? ' ' + email + ' ' : '另一个鱼鱼 Code 账号') + '发布的' :
      'Published with ' + (email || 'another Yuyu Code account'),
      detail: zh ? '登录那个账号才能改' : 'Sign in with that account to change it' };
    case 'cloudOff': return { title: zh ? computer + ' 关了云服务' : 'Cloud is off on ' + computer,
      detail: zh ? '在这里先改不了' : 'You can’t change this page here' };
    case 'companyOff': return { title: zh ? '公司关掉了公开分享' : 'Your company has turned off public sharing',
      detail: zh ? '已经分享出去的，还能在这里取消' : 'You can still stop sharing what’s already out' };
    case 'closed': return { title: zh ? '分享服务暂停了' : 'Sharing is paused',
      detail: zh ? '这一页现在打不开，也改不了' : 'This page can’t be opened or changed now' };
    case 'reason': return { title: reasonText(data, computer, zh) };
    case 'failed': {
      let title = zh ? '没取消成' : 'Couldn’t unpublish';
      switch (data.failed?.what) {
        case 'access:code': title = zh ? '没换成访问密码' : 'Couldn’t switch to Access code'; break;
        case 'access:private': title = zh ? '没换成私密' : 'Couldn’t switch to Private'; break;
        case 'access:public': title = zh ? '没换成公开' : 'Couldn’t switch to Public'; break;
        case 'newCode': title = zh ? '密码没换成' : 'Couldn’t change the code'; break;
      }
      return { title, detail: reasonText(data, computer, zh) };
    }
  }
}

export function notice(snapshot: ShareSnapshot, computer: string, zh: boolean): NoticeText {
  const kind = snapshot.plan.notice;
  if (!kind) return { title: '' };
  const words = noticeText(kind, snapshot.data, computer, zh);
  const problem = snapshot.plan.refreshProblem;
  if (problem && problem !== kind) {
    words.detail = (words.detail ? words.detail + '\n' : '') + noticeText(problem, snapshot.data, computer, zh).title;
  }
  return words;
}

export function explanation(note: Note | undefined, computer: string, zh: boolean): string {
  switch (note) {
    case 'companyOff': return zh ? '公司不允许把页面发布到网上。' : 'Your company doesn’t allow publishing pages online.';
    case 'takenDown': return zh ? '这个页面因违反规则被下架，任何人都打不开。如有疑问，请写信到 yu@anzhiyu.com 申诉。取消发布会删掉页面，申诉有结果前先别取消。' :
      'This page was taken down for breaking the rules, so nobody can open it. If this is a mistake, write to yu@anzhiyu.com before you unpublish it, which deletes the page.';
    case 'cdn': return zh ? '页面会从公共 CDN 加载脚本和字体。' : 'The page loads its scripts and fonts from public CDNs.';
    case 'cloudflarePublic': return zh ? 'Cloudflare 上的页面是公开的，拿到链接的人都能打开。' : 'Pages on Cloudflare are public. Anyone with the link can open them.';
    case 'cloudOffOrCloudflare': return zh ? computer + ' 关了云服务。在「设置 › 分享」连上自己的 Cloudflare 账号就能发布。' :
      'Cloud is off on ' + computer + '. Connect a Cloudflare account in Settings › Sharing to publish.';
    case 'closedOrCloudflare': return zh ? '分享服务暂停了。在「设置 › 分享」连上自己的 Cloudflare 账号就能发布。' :
      'Sharing is paused. Connect a Cloudflare account in Settings › Sharing to publish.';
    case 'signInOrCloudflare': return zh ? '让 ' + computer + ' 登录鱼鱼 Code 账号，或者连上你自己的 Cloudflare 账号，就能发布。' :
      'Sign in to Yuyu Code on ' + computer + ', or connect your own Cloudflare account, to publish.';
    default: return '';
  }
}

export function buttonName(button: ShareButton | undefined, zh: boolean): string {
  switch (button) {
    case 'copyLink': return zh ? '复制链接' : 'Copy link';
    case 'copyLinkAndCode': return zh ? '复制链接和密码' : 'Copy link and code';
    case 'send': return zh ? '发给别人' : 'Send';
    case 'publish': return zh ? '发布' : 'Publish';
    case 'publishing': return zh ? '正在发布' : 'Publishing';
    case 'retry': return zh ? '再试一次' : 'Try again';
    case 'refresh': return zh ? '刷新' : 'Refresh';
    case 'openSharingSettings': return zh ? '打开「设置 › 分享」' : 'Open Settings › Sharing';
    default: return '';
  }
}
