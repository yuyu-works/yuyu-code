// The pages about teams in Node. What they show comes from a desk over a pretend server, and `did` notes what they ask
// the rest of the app for.

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as instanceText from '../main/ets/yuyu/YuyuInstanceText.ts';
import * as teamText from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';

export class Pages {
  did = [];
  language = 'zh-CN';
  network = 'wifi';
  account = { status: 'signedIn', busy: false, error: '', reading: { account: { id: '', name: '陈默' } } };

  constructor(app = null) {
    this.app = app;
    const note = (name, result) => (...args) => {
      this.did.push([name, ...args].join(' '));
      return result;
    };
    this.parts = {
      ...kit, ...instanceText, ...teamText, TEAM_INSTANCES: true, scaledFont: (size) => size, $r: (name) => name,
      getAppVersionName: () => '1.2.0', accountMessage: ({ error }) => `error ${error}`, teamDesk: () => app?.desk ?? null,
      greetingForNow: () => '早上好', backToMyComputers: note('back to my computers'),
      refreshAccount: note('refresh the account', Promise.resolve()), signInAccount: () => note('sign in')(),
      accountSession: { cancel: note('cancel the sign-in') },
      instanceStore: {
        switchInstance: note('switch to', { ok: true }),
        recheckActiveCompanyServer: note('check the server', Promise.resolve()),
      },
    };
    this.load('state/InstanceStore.ets', 'emptyInstanceSnapshot');
    this.load('pages/AccountPage.ets', 'companyAccountView', 'companySignInAgainProblem');
    this.load('components/YuyuControls.ets', 'YuyuButton');
    this.load('components/AccountParts.ets', 'SignInEndsSoonLine');
    this.load('components/TeamParts.ets');
    this.load('components/CompanyServerHome.ets');
    const official = this.parts.emptyInstanceSnapshot();
    const record = {
      ...official.activeInstance, id: 'shanque', mode: 'self-hosted', name: '山雀内网',
      origin: 'https://yuyu.shanque.example', oidcIssuer: 'https://login.shanque.example',
    };
    this.official = { ...official, initialized: true, instances: [official.activeInstance, record] };
    this.company = {
      ...this.official, activeId: record.id, activeInstance: record, serverReachability: 'reachable',
      policy: { ...official.policy, isPrivateInstance: true },
    };
    this.instance = this.company;
  }

  /** Takes what a file declares, or only the names given, for the files that come after it. */
  load(path, ...names) {
    const declared = load(path, this.parts);
    for (const name of names.length > 0 ? names : Object.keys(declared)) this.parts[name] = declared[name];
  }

  /** What every page is given, as things are now. */
  get around() {
    return {
      store: { textSizeIndex: 2, reduceMotion: false, chosenDeviceName: '' }, palette: {}, isDark: false,
      strings: { language: this.language }, language: this.language, instanceState: this.instance,
      account: this.account, hostNetwork: this.network, teamState: this.app?.desk.state() ?? null,
      getUIContext: () => ({ getHostContext: () => ({}) }),
    };
  }

  open(name, props = {}) {
    return open(this.parts[name], { ...this.around, ...props });
  }

  /** Tells a page what has changed since it was opened. */
  update(page) {
    Object.assign(page, this.around);
  }
}
