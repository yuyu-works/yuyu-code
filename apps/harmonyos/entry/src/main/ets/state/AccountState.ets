import { securityLock } from './SecurityLockStore';
import { common } from '@kit.AbilityKit';
import { UIContext } from '@kit.ArkUI';
import { BusinessError, deviceInfo, systemDateTime } from '@kit.BasicServicesKit';
import { i18n } from '@kit.LocalizationKit';
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ACCOUNT_ORIGIN, REPORT_PATH, AccountCrypto, AccountError, AccountResponse, AccountService, AccountSession,
  AccountTransport, AccountViewState, ClientInfo, currentCryptoPrimitives,
  encodeBase64Url, isTeamLeaveStep, SessionRenewal, utf8Encode, YUYU_CONTACT_EMAIL, YUYU_HOST, yuyuShownName, yuyuSiteUrl,
} from '@yuyu/kit';
import type { AccountInstanceConfig, SessionVault } from '@yuyu/kit';
import { SecureAccountVault, SecureSessionVault } from './AccountVault';
import { loadAppearancePrefs } from './AppearancePrefs';
import { getAppVersionName } from './AppVersion';
import { keepRunning } from './BackgroundWork';
import { DaemonRequestStore } from './DaemonRequestStore';
import { DaemonRequests } from './DaemonRequests';

export const ACCOUNT_STATE_KEY: string = 'kettu_account_state';

const ACCOUNT_LOG_DOMAIN: number = 0x0000;
const ACCOUNT_LOG_TAG: string = 'YuyuAccount';

export const SIGN_OUT_CANCEL_COLOR: string = '#666666';
export const SIGN_OUT_CONFIRM_COLOR: string = '#D92D20';

export type AccountOutboundContext = 'account_api' | 'account_revoke' | 'oidc_browser' | 'external_link';

export interface AccountInstanceBinding {
  scopeKey: string;
  filesDir?: string;
  config: AccountInstanceConfig;
  isOutboundAllowed: (url: string, context: AccountOutboundContext) => boolean;
  /** `quiet` and `maxAnswerBytes` as for `AccountTransport`. */
  pinnedRequest?: (
    path: string,
    method: string,
    headers: Record<string, string>,
    body: string,
    quiet: boolean,
    maxAnswerBytes?: number,
  ) => Promise<AccountResponse>;
}

let activeAccountBinding: AccountInstanceBinding | null = null;
let initializedAccountFilesDir: string = '';

class HarmonyAccountTransport implements AccountTransport {
  private readonly boundBinding: AccountInstanceBinding | null;

  constructor(binding: AccountInstanceBinding | null = null) {
    this.boundBinding = binding;
  }

  async request(path: string, method: string, headers: Record<string, string>, body: string | ArrayBuffer,
    quiet: boolean = false, maxAnswerBytes?: number): Promise<AccountResponse> {
    // Without a server of its own, a transport speaks to the official service only, if the active server lets it.
    const binding = this.boundBinding;
    const gate = binding !== null ? binding : activeAccountBinding;
    const origin = binding !== null ? binding.config.origin : ACCOUNT_ORIGIN;
    const context: AccountOutboundContext =
      binding !== null && path === binding.config.revokePath ? 'account_revoke' : 'account_api';
    if (gate !== null && !gate.isOutboundAllowed(origin + path, context)) {
      throw new AccountError('policy_blocked');
    }
    if (typeof body !== 'string' && (binding === null || binding !== activeAccountBinding ||
      binding.config.mode !== 'hosted' || origin !== ACCOUNT_ORIGIN || path !== REPORT_PATH || method !== 'POST')) {
      throw new AccountError('policy_blocked');
    }
    if (binding !== null && binding.config.mode === 'self-hosted') {
      if (typeof body !== 'string') throw new AccountError('policy_blocked');
      if (binding.pinnedRequest === undefined) {
        throw new AccountError('certificate_changed');
      }
      return await binding.pinnedRequest(path, method, headers, body, quiet, maxAnswerBytes);
    }
    const request = http.createHttp();
    const options: http.HttpRequestOptions = {
      method: method === 'POST' ? http.RequestMethod.POST :
        method === 'DELETE' ? http.RequestMethod.DELETE : http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: maxAnswerBytes ?? 64 * 1024,
      connectTimeout: 15000,
      readTimeout: typeof body === 'string' ? 15000 : 120000,
    };
    // HarmonyOS @kit.NetworkKit rejects extraData: "" with error 401 ("parameter error");
    // omit extraData on empty-body POSTs such as /api/v1/relay/token.
    if (method === 'POST' && (typeof body !== 'string' || body.length > 0)) {
      options.extraData = body;
    }
    try {
      const response = await request.request(origin + path, options);
      if (path === '/api/v1/relay/token') {
        const received = response.header as Record<string, string>;
        const date = received?.['date'] ?? received?.['Date'] ?? '';
        const retry = received?.['retry-after'] ?? received?.['Retry-After'] ?? '';
        return { status: response.responseCode, body: response.result as string, headers: { date, 'retry-after': retry } };
      }
      if (response.responseCode === 429 && isTeamLeaveStep(path)) {
        const received = response.header as Record<string, string>;
        const retry = received?.['retry-after'] ?? received?.['Retry-After'] ?? '';
        return { status: 429, body: response.result as string, headers: { 'retry-after': retry } };
      }
      return { status: response.responseCode, body: response.result as string };
    } finally {
      request.destroy();
    }
  }
}

class HarmonyAccountCrypto implements AccountCrypto {
  randomToken(bytes: number): string {
    return encodeBase64Url(currentCryptoPrimitives().randomBytes(bytes));
  }

  async challenge(verifier: string): Promise<string> {
    return encodeBase64Url(await currentCryptoPrimitives().sha256(utf8Encode(verifier)));
  }
}

type AccountStateObserver = (state: AccountViewState) => void;
const accountStateObservers: AccountStateObserver[] = [];
const beforeAccountState: AccountStateObserver[] = [];

export function observeAccountState(observer: AccountStateObserver, before?: AccountStateObserver): void {
  if (before && !beforeAccountState.includes(before)) beforeAccountState.push(before);
  if (!accountStateObservers.includes(observer)) {
    accountStateObservers.push(observer);
  }
  observer(accountSession.state);
}

/** Takes no secret, and no address a sign-in came back with. */
function logAccount(line: string): void {
  hilog.warn(ACCOUNT_LOG_DOMAIN, ACCOUNT_LOG_TAG, '%{public}s', line);
}

const sessionRenewal: SessionRenewal = new SessionRenewal({
  now: (): number => Date.now(),
  uptime: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
  random: (): number => Math.random(),
  after: (delayMs: number, run: () => void): () => void => {
    const timer = setTimeout(run, delayMs);
    return (): void => clearTimeout(timer);
  },
  keepRunning: (): () => void => keepRunning('Finish renewing the sign-in'),
  clientVersion: (): string => getAppVersionName(),
  log: logAccount,
});

// AppStorage contains the public view state only. Credentials stay inside AccountSession and Asset Store.
const accountVault: SecureAccountVault = new SecureAccountVault();
export const accountTransport: AccountTransport = new HarmonyAccountTransport();
export const accountSession: AccountSession = new AccountSession(
  new AccountService(accountTransport), accountVault, new HarmonyAccountCrypto(),
  (state: AccountViewState): void => {
    // The UI can switch draft owners and dismiss a recording synchronously when this is published.
    for (const prepare of beforeAccountState) prepare(state);
    AppStorage.setOrCreate<AccountViewState>(ACCOUNT_STATE_KEY, state);
    for (let i = 0; i < accountStateObservers.length; i++) {
      accountStateObservers[i](state);
    }
  },
  Date.now, sessionRenewal, logAccount,
);

const daemonRequestStore: DaemonRequestStore = new DaemonRequestStore();
export const daemonRequests: DaemonRequests = new DaemonRequests(
  daemonRequestStore, new HarmonyAccountCrypto(), ACCOUNT_ORIGIN,
);

/** The official service keeps no secrets here. Its refresh token is in the account vault. */
function sessionVault(binding: AccountInstanceBinding): SessionVault | null {
  return binding.config.mode === 'self-hosted' ? new SecureSessionVault(binding.scopeKey) : null;
}

export function applyAccountInstanceBinding(binding: AccountInstanceBinding): void {
  activeAccountBinding = binding;
  if (initializedAccountFilesDir.length === 0 && binding.filesDir !== undefined && binding.filesDir.length > 0) {
    initializedAccountFilesDir = binding.filesDir;
  }
  const scopedVault = new SecureAccountVault();
  if (initializedAccountFilesDir.length > 0) {
    scopedVault.initialize(initializedAccountFilesDir, binding.scopeKey);
  }
  const service = new AccountService(
    new HarmonyAccountTransport(binding),
    (): number => Date.now(),
    binding.config,
  );
  accountSession.setLanguage(accountLanguage());
  accountSession.reconfigure(service, scopedVault, sessionVault(binding));
}

/** The server that `accountSession` asks, by the name its things are kept under. */
export function accountScopeKey(): string {
  return activeAccountBinding?.scopeKey ?? '';
}

export function isActiveAccountSelfHosted(): boolean {
  return activeAccountBinding !== null && activeAccountBinding.config.mode === 'self-hosted';
}

/**
 * Revokes and expires an active self-hosted company session before switching to another server.
 * Never alters official hosted sign-in state or vault.
 */
export function leaveActiveSelfHostedAccount(): void {
  if (!isActiveAccountSelfHosted()) {
    return;
  }
  void accountSession.expireAndRevokeSelfHostedOnLeave().catch((): void => {});
}

export function initializeAccount(filesDir: string): void {
  const alreadyBoundSameDir = initializedAccountFilesDir === filesDir && activeAccountBinding !== null;
  initializedAccountFilesDir = filesDir;
  daemonRequestStore.initialize(filesDir);
  if (activeAccountBinding !== null) {
    if (alreadyBoundSameDir) {
      return;
    }
    const scopedVault = new SecureAccountVault();
    scopedVault.initialize(filesDir, activeAccountBinding.scopeKey);
    const service = new AccountService(
      new HarmonyAccountTransport(activeAccountBinding),
      (): number => Date.now(),
      activeAccountBinding.config,
    );
    accountSession.setLanguage(accountLanguage());
    accountSession.reconfigure(service, scopedVault, sessionVault(activeAccountBinding));
    return;
  }
  accountVault.initialize(filesDir);
  accountSession.setLanguage(accountLanguage());
  accountSession.initialize();
}

function accountLanguage(): string {
  const preference = loadAppearancePrefs().language;
  const language = preference === 'system' ? i18n.System.getSystemLanguage() : preference;
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export async function refreshAccount(language: string = accountLanguage()): Promise<void> {
  if (activeAccountBinding !== null) {
    const url = activeAccountBinding.config.origin + activeAccountBinding.config.mePath;
    if (!activeAccountBinding.isOutboundAllowed(url, 'account_api')) {
      return;
    }
  }
  accountSession.setLanguage(language);
  await accountSession.check();
}

export async function signInAccount(context: common.Context | undefined, language: string, name?: string | null): Promise<void> {
  accountSession.setLanguage(language);
  const client: ClientInfo = {
    kind: 'harmonyos', name: name || deviceInfo.marketName || deviceInfo.productModel,
    os: `HarmonyOS ${deviceInfo.osFullName}`, arch: deviceInfo.abiList,
    version: getAppVersionName(),
  };
  await accountSession.signIn(client, async (url: string): Promise<void> => {
    if (activeAccountBinding !== null && !activeAccountBinding.isOutboundAllowed(url, 'oidc_browser')) {
      throw new AccountError('policy_blocked');
    }
    if (context === undefined) {
      throw new AccountError('browser');
    }
    await (context as common.UIAbilityContext).openLink(url);
  });
}

function normalizeDialogColor(color: string, fallback: string): string {
  const trimmed = color.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function errorCodeOf(error: Object | null | undefined): number {
  if (error === null || error === undefined) {
    return 0;
  }
  const biz = error as BusinessError;
  return typeof biz.code === 'number' ? biz.code : 0;
}

function errorMessageOf(error: Object | null | undefined): string {
  if (error === null || error === undefined) {
    return '';
  }
  const biz = error as BusinessError;
  return typeof biz.message === 'string' ? biz.message : '';
}

function isDialogCancelError(error: Object | null | undefined): boolean {
  if (errorCodeOf(error) !== 0) {
    return false;
  }
  return errorMessageOf(error).toLowerCase().includes('cancel');
}

function showSignOutAlertDialog(
  context: UIContext,
  title: string,
  message: string,
  cancelText: string,
  confirmText: string,
  cancelColor: string,
  confirmColor: string,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject): void => {
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(confirmed);
    };
    try {
      context.showAlertDialog({
        title: title,
        message: message,
        autoCancel: true,
        primaryButton: {
          value: cancelText,
          fontColor: cancelColor,
          action: (): void => { finish(false); },
        },
        secondaryButton: {
          value: confirmText,
          fontColor: confirmColor,
          action: (): void => { finish(true); },
        },
        cancel: (): void => { finish(false); },
      });
    } catch (error) {
      settled = true;
      reject(error as Error);
    }
  });
}

let signOutDialogGeneration: number = 0;

export async function confirmAccountSignOut(
  context: UIContext,
  zh: boolean,
  cancelColor: string = SIGN_OUT_CANCEL_COLOR,
  confirmColor: string = SIGN_OUT_CONFIRM_COLOR,
): Promise<boolean> {
  const owner = accountSession.state.reading?.account.id;
  if (!owner || securityLock.snapshot().locked) return false;

  // Both native dialogs can answer after a lock cycle or after a newer prompt was dismissed.
  const dialog = ++signOutDialogGeneration;
  const locks = securityLock.lockCount;
  const session = accountSession.sessionGeneration;
  const current = (): boolean => dialog === signOutDialogGeneration &&
    locks === securityLock.lockCount && !securityLock.snapshot().locked &&
    session === accountSession.sessionGeneration && accountSession.state.status === 'signedIn' &&
    owner === accountSession.state.reading?.account.id;

  const selfHosted = isActiveAccountSelfHosted();
  const title = selfHosted
    ? (zh ? '退出公司服务器登录？' : 'Sign out of company server?')
    : (zh ? '退出鱼鱼 Code 登录？' : 'Sign out of Yuyu Code?');
  const message = selfHosted
    ? (zh ? '本机登录状态会被清除，已配对的电脑会保留，重新登录后可再次连接。'
      : 'Your local sign-in will be cleared. Paired computers stay saved and reconnect once you sign in again.')
    : (zh ? '通过中继连接的电脑会保留，重新登录后可再次连接。'
      : 'Computers reached through the relay stay on this device and connect again once you sign in.');
  const cancelText = zh ? '取消' : 'Cancel';
  const confirmText = zh ? '退出登录' : 'Sign out';
  const resolvedCancelColor = normalizeDialogColor(cancelColor, SIGN_OUT_CANCEL_COLOR);
  const resolvedConfirmColor = normalizeDialogColor(confirmColor, SIGN_OUT_CONFIRM_COLOR);

  return accountSession.confirmSignOut(async (): Promise<boolean> => {
    try {
      const result = await context.getPromptAction().showDialog({
        title: title,
        message: message,
        buttons: [
          { text: cancelText, color: resolvedCancelColor },
          { text: confirmText, color: resolvedConfirmColor },
        ],
      });
      return result.index === 1;
    } catch (error) {
      if (isDialogCancelError(error as Object) || !current()) {
        return false;
      }
      hilog.error(
        ACCOUNT_LOG_DOMAIN,
        ACCOUNT_LOG_TAG,
        'showDialog for sign-out failed code %{public}d: %{public}s',
        errorCodeOf(error as Object),
        errorMessageOf(error as Object),
      );
      return showSignOutAlertDialog(
        context,
        title,
        message,
        cancelText,
        confirmText,
        resolvedCancelColor,
        resolvedConfirmColor,
      );
    }
  }, current);
}

/** Opens a page of the official account, unless the server in use, or the lack of one, rules that out. */
async function openOfficialAccountPage(context: common.Context | undefined, url: string): Promise<void> {
  if (isActiveAccountSelfHosted() ||
    (activeAccountBinding !== null && !activeAccountBinding.isOutboundAllowed(url, 'external_link'))) {
    throw new AccountError('policy_blocked');
  }
  if (context === undefined) {
    throw new AccountError('browser');
  }
  await (context as common.UIAbilityContext).openLink(url);
}

export async function openAccountDevices(context: common.Context | undefined, zh: boolean): Promise<void> {
  await openOfficialAccountPage(context, yuyuSiteUrl('/account/devices/', zh));
}

export async function openAccountTeams(context: common.Context | undefined, zh: boolean): Promise<void> {
  await openOfficialAccountPage(context, yuyuSiteUrl('/account/teams/', zh));
}

export async function openAccountManage(context: common.Context | undefined, zh: boolean): Promise<void> {
  await openOfficialAccountPage(context, yuyuSiteUrl('/account/', zh));
}

export function accountMessage(state: AccountViewState, zh: boolean): string {
  const brand = yuyuShownName(zh);
  const selfHosted = state.mode === 'self-hosted' || isActiveAccountSelfHosted();
  switch (state.error) {
    case 'storage':
      return zh ? '无法安全保存登录信息。请重试或清除本机登录信息。' : 'Could not save sign-in securely. Retry or clear saved sign-in.';
    case 'network':
      return zh ? '无法连接账号服务，请检查网络后重试。' : 'Could not reach the account service. Check your connection and retry.';
    case 'browser':
      return zh ? '无法打开登录网页，请重试。' : 'Could not open the sign-in page. Please retry.';
    case 'wrong_server':
      return zh ? '没登录成功，再试一次。' : 'Couldn’t sign in. Try again.';
    case 'client_upgrade_required':
      return zh ? '当前应用版本过低，请更新到服务器要求的版本后再登录。'
        : 'This app version is too old for this server. Update to the required version first.';
    case 'certificate_changed':
      return zh ? '服务器证书已变化，已暂停请求。请先重新核对证书。'
        : 'The server certificate changed. Requests are paused until you verify the new certificate.';
    case 'policy_blocked':
      return zh ? '公司设置限制了这项操作。' : 'This action is restricted by your company’s settings.';
    case 'instance_mismatch':
      return zh ? '这个地址对应的服务器变了，已取消本次登录。'
        : 'This address now points to a different server. Sign-in was cancelled.';
    case 'device_limit':
      if (selfHosted) {
        return zh ? '已达到设备数量上限，请联系公司 IT 管理员。' : 'Device limit reached. Contact your IT administrator.';
      }
      return zh ? `已达到设备数量上限，请在 ${YUYU_HOST} 账号页面移除旧设备。` : `Device limit reached. Remove an old device on your ${YUYU_HOST} account page.`;
    case 'group_not_allowed':
      return zh ? '你的公司账号还没开通访问权限，请联系公司 IT。'
        : 'Your company account does not have access yet. Contact your IT administrator.';
    case 'provider_failed':
      return zh ? '公司登录服务未能完成验证，请稍后重试或联系公司 IT。'
        : 'Your company sign-in service could not complete sign-in. Retry later or contact IT.';
    case 'account_disabled':
      if (selfHosted) {
        return zh ? '此公司账号已停用，请联系公司 IT 管理员。' : 'This company account has been disabled. Contact your IT administrator.';
      }
      return zh ? `此账号已停用，请联系 ${YUYU_CONTACT_EMAIL}。` : `This account has been disabled. Contact ${YUYU_CONTACT_EMAIL}.`;
    case 'expired':
    case 'invalid_token':
      return zh ? '登录已失效，请重新登录。' : 'Your sign-in has ended. Please sign in again.';
    case 'invalid_grant':
      if (!selfHosted && state.reason === 'signed_out_from_account_page') {
        return zh ? `此设备已在${brand} 网站上退出登录。` : `This device was signed out on the ${brand} website.`;
      }
      if (!selfHosted && state.reason === 'signed_out_by_admin') {
        return zh ? `${brand} 支持团队已结束此设备的登录。` : `The ${brand} support team ended the sign-in on this device.`;
      }
      return zh ? '登录已失效，请重新登录。' : 'Your sign-in has ended. Please sign in again.';
    case 'revocation':
      if (selfHosted) {
        return zh ? '本机已退出。服务端撤销失败，请联系公司 IT 或稍后重试。'
          : 'Signed out locally. Remote revocation failed. Contact your IT administrator or retry later.';
      }
      return zh ? `本机已退出。服务端撤销失败，可在 ${YUYU_HOST} 设备页面移除此设备。` : `Signed out locally. Remote revocation failed. Remove this device on ${YUYU_HOST}.`;
    case 'service':
      return zh ? '账号服务未能完成请求，请重试。' : 'The account service could not complete the request. Please retry.';
  }
  if (state.status === 'signingIn') {
    return zh ? '请在浏览器中完成登录，或取消。' : 'Finish signing in in your browser, or cancel.';
  }
  if (state.busy) {
    return zh ? '正在更新账号…' : 'Updating account…';
  }
  return '';
}
