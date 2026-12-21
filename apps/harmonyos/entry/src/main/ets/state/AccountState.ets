import { common } from '@kit.AbilityKit';
import { UIContext } from '@kit.ArkUI';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { i18n } from '@kit.LocalizationKit';
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ACCOUNT_ORIGIN, AccountCrypto, AccountError, AccountResponse, AccountService, AccountSession,
  AccountTransport, AccountViewState, ClientInfo, currentCryptoPrimitives,
  encodeBase64Url, utf8Encode, YUYU_CONTACT_EMAIL, YUYU_HOST, yuyuShownName, yuyuSiteUrl,
} from '@yuyu/kit';
import { SecureAccountVault } from './AccountVault';
import { loadAppearancePrefs } from './AppearancePrefs';
import { getAppVersionName } from './AppVersion';
import { DaemonRequestStore } from './DaemonRequestStore';
import { DaemonRequests } from './DaemonRequests';

export const ACCOUNT_STATE_KEY: string = 'kettu_account_state';

const ACCOUNT_LOG_DOMAIN: number = 0x0000;
const ACCOUNT_LOG_TAG: string = 'YuyuAccount';

export const SIGN_OUT_CANCEL_COLOR: string = '#666666';
export const SIGN_OUT_CONFIRM_COLOR: string = '#D92D20';

class HarmonyAccountTransport implements AccountTransport {
  async request(path: string, method: string, headers: Record<string, string>, body: string): Promise<AccountResponse> {
    const request = http.createHttp();
    const options: http.HttpRequestOptions = {
      method: method === 'POST' ? http.RequestMethod.POST :
        method === 'DELETE' ? http.RequestMethod.DELETE : http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: 64 * 1024,
      connectTimeout: 15000,
      readTimeout: 15000,
    };
    // HarmonyOS @kit.NetworkKit rejects extraData: "" with error 401 ("parameter error");
    // omit extraData on empty-body POSTs such as /api/v1/relay/token.
    if (method === 'POST' && body.length > 0) {
      options.extraData = body;
    }
    try {
      const response = await request.request(ACCOUNT_ORIGIN + path, options);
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

export function observeAccountState(observer: AccountStateObserver): void {
  if (!accountStateObservers.includes(observer)) {
    accountStateObservers.push(observer);
  }
  observer(accountSession.state);
}

// AppStorage contains the public view state only. Credentials stay inside AccountSession and Asset Store.
const accountVault: SecureAccountVault = new SecureAccountVault();
export const accountTransport: AccountTransport = new HarmonyAccountTransport();
export const accountSession: AccountSession = new AccountSession(
  new AccountService(accountTransport), accountVault, new HarmonyAccountCrypto(),
  (state: AccountViewState): void => {
    AppStorage.setOrCreate<AccountViewState>(ACCOUNT_STATE_KEY, state);
    for (let i = 0; i < accountStateObservers.length; i++) {
      accountStateObservers[i](state);
    }
  },
);

const daemonRequestStore: DaemonRequestStore = new DaemonRequestStore();
export const daemonRequests: DaemonRequests = new DaemonRequests(
  daemonRequestStore, new HarmonyAccountCrypto(), ACCOUNT_ORIGIN,
);

export function initializeAccount(filesDir: string): void {
  daemonRequestStore.initialize(filesDir);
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

export async function confirmAccountSignOut(
  context: UIContext,
  zh: boolean,
  cancelColor: string = SIGN_OUT_CANCEL_COLOR,
  confirmColor: string = SIGN_OUT_CONFIRM_COLOR,
): Promise<boolean> {
  const title = zh ? '退出鱼鱼 Code 登录？' : 'Sign out of Yuyu Code?';
  const message = zh ? '通过中继连接的电脑会保留，重新登录后可再次连接。' :
    'Computers reached through the relay stay on this device and connect again once you sign in.';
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
      if (isDialogCancelError(error as Object)) {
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
  });
}

export async function openAccountDevices(context: common.Context | undefined, zh: boolean): Promise<void> {
  if (context === undefined) {
    throw new AccountError('browser');
  }
  await (context as common.UIAbilityContext).openLink(yuyuSiteUrl('/account/devices/', zh));
}

export async function openAccountManage(context: common.Context | undefined, zh: boolean): Promise<void> {
  if (context === undefined) {
    throw new AccountError('browser');
  }
  await (context as common.UIAbilityContext).openLink(yuyuSiteUrl('/account/', zh));
}

export function accountMessage(state: AccountViewState, zh: boolean): string {
  const brand = yuyuShownName(zh);
  switch (state.error) {
    case 'storage':
      return zh ? '无法安全保存登录信息。请重试或清除本机登录信息。' : 'Could not save sign-in securely. Retry or clear saved sign-in.';
    case 'network':
      return zh ? '无法连接账号服务，请检查网络后重试。' : 'Could not reach the account service. Check your connection and retry.';
    case 'browser':
      return zh ? '无法打开登录网页，请重试。' : 'Could not open the sign-in page. Please retry.';
    case 'device_limit':
      return zh ? `已达到设备数量上限，请在 ${YUYU_HOST} 账号页面移除旧设备。` : `Device limit reached. Remove an old device on your ${YUYU_HOST} account page.`;
    case 'account_disabled':
      return zh ? `此账号已停用，请联系 ${YUYU_CONTACT_EMAIL}。` : `This account has been disabled. Contact ${YUYU_CONTACT_EMAIL}.`;
    case 'expired':
    case 'invalid_token':
      return zh ? '登录已失效，请重新登录。' : 'Your sign-in has ended. Please sign in again.';
    case 'invalid_grant':
      if (state.reason === 'signed_out_from_account_page') {
        return zh ? `此设备已在${brand} 网站上退出登录。` : `This device was signed out on the ${brand} website.`;
      }
      if (state.reason === 'signed_out_by_admin') {
        return zh ? `${brand} 支持团队已结束此设备的登录。` : `The ${brand} support team ended the sign-in on this device.`;
      }
      return zh ? '登录已失效，请重新登录。' : 'Your sign-in has ended. Please sign in again.';
    case 'revocation':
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
