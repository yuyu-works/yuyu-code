import type { PublishedArtifact, ShareAccess, SharingStatus } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';

export type Destination = 'kettu' | 'cloudflare';
export type ShareAction = 'publish' | 'update' | 'access:private' | 'access:code' | 'access:public' | 'newCode' | 'unpublish';
export type Scene = 'private' | 'code' | 'public' | 'new' | 'busy' | 'fail' | 'none';
export type Head = ShareAccess | 'new' | 'publishing' | 'publishFailed' | 'updateFailed' | 'takenDown' |
  'nowhere' | 'accessUnconfirmed' | 'publishUnconfirmed';
export type Sub = 'version' | 'auto' | 'watching' | 'onCloudflare' | 'newHint' | 'willBePrivate' |
  'willBeCode' | 'willBePublic' | 'reason' | 'stillOld';
export type Notice = 'failed' | 'closed' | 'cloudOff' | 'otherAccount' | 'companyOff' | 'codeLocked' |
  'newer' | 'nearlyFull' | 'reason' | 'unmatched' | 'accessUnconfirmed' | 'destinationChanged' | 'unreached' | 'checkFailed';
export type Note = 'cdn' | 'cloudflarePublic' | 'takenDown' | 'signInOrCloudflare' | 'cloudOffOrCloudflare' |
  'closedOrCloudflare' | 'companyOff';
export type ShareButton = 'copyLink' | 'copyLinkAndCode' | 'send' | 'publish' | 'publishing' | 'retry' |
  'openSharingSettings' | 'refresh';
type Control = 'on' | 'off' | 'none';

export interface ShareFailure {
  what: ShareAction;
  reason: string;
  error?: Error;
}

export interface SharePageData {
  status?: SharingStatus;
  page?: PublishedArtifact;
  head?: number;
  choice: ShareAccess;
  target?: Destination;
  visitors?: number;
  cloudEnabled: boolean;
  companyOff?: boolean;
  doing?: ShareAction;
  failed?: ShareFailure;
  unmatched?: boolean;
  destinationChanged?: boolean;
  checkFailed?: boolean;
}

export class SharePage {
  scene?: Scene;
  head?: Head;
  sub: Sub[][] = [];
  notice?: Notice;
  refreshProblem?: Notice;
  link: boolean = false;
  open: boolean = false;
  publishTo: boolean = false;
  levels: Control = 'none';
  selected?: ShareAccess;
  spinner?: ShareAccess;
  code: boolean = false;
  note?: Note;
  buttons: ShareButton[] = [];
  unpublish: Control = 'none';
}

export function targets(status: SharingStatus, cloudEnabled: boolean): Destination[] {
  const result: Destination[] = [];
  const cloud = status.kettu;
  if (cloudEnabled && cloud.accountEmail && (cloud.offered === true || cloud.unreached)) result.push('kettu');
  if (status.cloudflare) result.push('cloudflare');
  return result;
}

export function destination(data: SharePageData): Destination | undefined {
  if (data.page) return data.page.target === 'other' ? undefined : data.page.target;
  if (!data.status || data.companyOff) return undefined;
  const offered = targets(data.status, data.cloudEnabled);
  return data.target && offered.includes(data.target) ? data.target : offered[0];
}

export function levelAction(level: ShareAccess): ShareAction {
  return level === 'private' ? 'access:private' : level === 'code' ? 'access:code' : 'access:public';
}

export function actionLevel(action?: ShareAction): ShareAccess | undefined {
  if (action === 'access:code') return 'code';
  if (action === 'access:private') return 'private';
  if (action === 'access:public') return 'public';
  return undefined;
}

export function accessChange(plan: SharePage, next: ShareAccess, ended: boolean): ShareAction | undefined {
  if (plan.levels !== 'on' || plan.selected === next || (plan.link && !ended)) return undefined;
  return levelAction(next);
}

function showFailure(plan: SharePage, failed: ShareFailure): void {
  const updating = failed.what === 'update';
  plan.scene = 'fail';
  plan.head = updating ? 'updateFailed' : failed.reason === 'unconfirmed' ? 'publishUnconfirmed' : 'publishFailed';
  if (['network', 'rate_limited', 'unavailable'].includes(failed.reason)) plan.sub = [['reason']];
  else plan.notice = 'reason';
  if (updating) plan.sub.push(['stillOld']);
  plan.buttons = ['retry'];
}

function unpublished(data: SharePageData, status: SharingStatus, plan: SharePage): void {
  const target = destination(data);
  if (!target) {
    if (data.unmatched) plan.notice = 'unmatched';
    plan.scene = 'none';
    plan.head = 'nowhere';
    plan.note = data.companyOff ? 'companyOff' : status.kettu.offered === false ? 'closedOrCloudflare' :
      data.cloudEnabled ? 'signInOrCloudflare' : 'cloudOffOrCloudflare';
    if (!data.companyOff) plan.buttons = ['openSharingSettings'];
    return;
  }
  plan.publishTo = targets(status, data.cloudEnabled).length > 1;
  plan.note = target === 'cloudflare' ? 'cloudflarePublic' : 'cdn';
  if (target === 'kettu') {
    plan.levels = data.doing ? 'off' : 'on';
    plan.selected = data.choice;
  }
  if (data.doing === 'publish') {
    plan.scene = 'busy';
    plan.head = 'publishing';
    plan.sub = [[target === 'cloudflare' || data.choice === 'public' ? 'willBePublic' :
      data.choice === 'code' ? 'willBeCode' : 'willBePrivate']];
    plan.buttons = ['publishing'];
  } else if (data.failed?.what === 'publish' && (!data.target || data.target === target)) {
    showFailure(plan, data.failed);
  } else {
    plan.scene = 'new';
    plan.head = 'new';
    if (data.unmatched) plan.notice = 'unmatched';
    else plan.sub = [['newHint']];
    plan.buttons = ['publish'];
  }
  if (!data.doing && !plan.notice && data.destinationChanged) plan.notice = 'destinationChanged';
}

function published(data: SharePageData, status: SharingStatus, page: PublishedArtifact, plan: SharePage): void {
  plan.link = true;
  const hosted = page.target === 'kettu';
  const closed = status.kettu.offered === false;
  const locked = page.otherAccount || page.target === 'other' || (hosted && (!data.cloudEnabled || closed));
  plan.unpublish = locked || data.doing ? 'off' : 'on';
  if (page.takenDown) {
    plan.scene = 'fail';
    plan.head = 'takenDown';
    plan.note = 'takenDown';
    if (data.failed?.what === 'unpublish') plan.notice = 'failed';
    return;
  }
  plan.open = true;
  if (page.unconfirmed) {
    plan.scene = page.access;
    plan.head = 'accessUnconfirmed';
    plan.notice = 'accessUnconfirmed';
    plan.buttons = ['copyLink'];
    plan.unpublish = 'off';
    return;
  }
  if (data.failed?.what === 'update' && !locked && !data.companyOff) {
    showFailure(plan, data.failed);
    return;
  }
  const access = hosted ? page.access : 'public';
  const follows = hosted && status.auto?.enabled === true;
  plan.scene = access;
  plan.head = access;
  if (hosted) {
    plan.levels = data.companyOff ? 'off' : plan.unpublish;
    plan.selected = access;
    plan.spinner = actionLevel(data.doing);
    plan.code = access === 'code' && !!page.code;
    plan.sub = [['version']];
    const watching = access !== 'private' && (data.visitors ?? 0) > 0;
    if (access === 'public') {
      if (watching) plan.sub[0].push('watching');
      else if (follows) plan.sub[0].push('auto');
    } else {
      if (follows) plan.sub.push(['auto']);
      if (watching) plan.sub.push(['watching']);
    }
  } else {
    plan.sub = [['onCloudflare']];
  }
  const changing = plan.spinner !== undefined || data.doing === 'newCode' || data.doing === 'unpublish';
  plan.buttons = [plan.code && !changing ? 'copyLinkAndCode' : 'copyLink'];
  if (plan.code || (access !== 'private' && data.doing !== 'unpublish' && data.doing !== 'newCode')) {
    plan.buttons.push('send');
  }
  const storage = status.kettu.storage;
  if (data.failed && data.failed.what !== 'publish' && data.failed.what !== 'update') plan.notice = 'failed';
  else if (hosted && closed) plan.notice = 'closed';
  else if (hosted && !data.cloudEnabled) plan.notice = 'cloudOff';
  else if (page.otherAccount) plan.notice = 'otherAccount';
  else if (data.companyOff) plan.notice = 'companyOff';
  else if (access === 'code' && page.codeLocked) plan.notice = 'codeLocked';
  else if (!follows && (data.head ?? 0) > page.version) plan.notice = 'newer';
  else if (hosted && storage && storage.limit > 0 && storage.used / storage.limit >= 0.9) plan.notice = 'nearlyFull';
}

export function sharePage(data: SharePageData): SharePage {
  const plan = new SharePage();
  const status = data.status;
  if (!status) return plan;
  if (data.page) published(data, status, data.page, plan);
  else unpublished(data, status, plan);
  if (data.doing) return plan;
  if (data.cloudEnabled && status.kettu.accountEmail && status.kettu.unreached && (!data.page || data.page.target === 'kettu')) {
    plan.refreshProblem = 'unreached';
  } else if (data.checkFailed) {
    plan.refreshProblem = 'checkFailed';
  }
  if (!plan.notice) plan.notice = plan.refreshProblem;
  if (data.checkFailed || (!data.page && plan.refreshProblem && destination(data) === 'kettu')) {
    plan.levels = plan.levels === 'on' ? 'off' : plan.levels;
    if (plan.unpublish === 'on') plan.unpublish = 'off';
    plan.buttons = ['refresh'];
  }
  return plan;
}

export function canSend(plan: SharePage): boolean {
  return plan.buttons.includes('send') && !plan.spinner && (!plan.code || plan.buttons[0] === 'copyLinkAndCode');
}
