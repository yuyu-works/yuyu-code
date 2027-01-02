import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { encodeBase64Url, shareAccountOf, utf8Encode } from '@yuyu/kit';
import type { RemoteDesktopQuality } from '@yuyu/kit';
import { accountSession } from './AccountState';
import type { AppStore } from './AppStore';
import { loadStoredStringPref, writeAppearancePref } from './AppearancePrefs';
import type { DesktopChoices } from './DesktopChoices';

export interface DesktopQualityBinding {
  accountKnown: boolean;
  bound: boolean;
  accountId: string;
  pairing: string;
  waitingScope: string;
}

export function emptyDesktopQualityBinding(): DesktopQualityBinding {
  return { accountKnown: false, bound: false, accountId: '', pairing: '', waitingScope: '' };
}

// The pairing contains the server scope and survives app restarts. The visit scope is only a guard.
export function bindDesktopQuality(choices: DesktopChoices, store: AppStore, hostId: string,
  active: () => boolean, waitingScope: string = ''): DesktopQualityBinding {
  const scope = choices.scope;
  const account = shareAccountOf(accountSession.state);
  const chosen = choices.quality;
  choices.saveQuality = undefined;
  choices.qualityCurrent = (id: string): boolean => {
    const current = shareAccountOf(accountSession.state);
    return active() && id === hostId && scope === store.overviewResolutionScope(id) &&
      current.known === account.known && current.id === account.id;
  };
  if (!scope || !account.known) {
    return { accountKnown: account.known, bound: false, accountId: '', pairing: '', waitingScope: '' };
  }
  const pairing = store.hostPairingKey(hostId);
  if (!pairing) {
    return { accountKnown: true, bound: false, accountId: account.id, pairing: '', waitingScope: '' };
  }
  try {
    const md = cryptoFramework.createMd('SHA256');
    md.updateSync({ data: utf8Encode(JSON.stringify([account.id, pairing])) });
    const key = 'rd.q.' + encodeBase64Url(md.digestSync().data);
    choices.saveQuality = (quality: RemoteDesktopQuality): void => writeAppearancePref(key, quality);
    if (chosen === undefined) {
      const saved = loadStoredStringPref(key);
      if (saved === 'auto' || saved === 'smooth' || saved === 'crisp' || saved === 'native') {
        choices.quality = saved;
      }
    }
  } catch {
    // Preference storage is optional for this visit.
  }
  return { accountKnown: true, bound: true, accountId: account.id, pairing, waitingScope };
}

export function syncDesktopQuality(binding: DesktopQualityBinding, choices: DesktopChoices, store: AppStore,
  hostId: string, active: () => boolean): DesktopQualityBinding {
  const scope = store.overviewResolutionScope(hostId);
  const account = shareAccountOf(accountSession.state);
  const pairing = store.hostPairingKey(hostId);
  if (binding.bound) {
    // Account load can notify before AppStore updates overviewResolutionScope for the same account.
    if (binding.waitingScope.length > 0 && scope.length > 0 && scope !== binding.waitingScope &&
      account.known && account.id === binding.accountId && pairing === binding.pairing) {
      choices.scope = scope;
      return bindDesktopQuality(choices, store, hostId, active);
    }
    return binding;
  }
  const learnedScope = !choices.scope && scope.length > 0;
  const learnedAccount = !binding.accountKnown && account.known;
  const learnedPairing = choices.scope.length > 0 && choices.scope === scope &&
    account.known && pairing.length > 0;
  if (!learnedScope && !learnedAccount && !learnedPairing) return binding;
  const waitingScope = learnedAccount && choices.scope.length > 0 && scope === choices.scope && account.id.length > 0
    ? scope : '';
  choices.scope = scope;
  return bindDesktopQuality(choices, store, hostId, active, waitingScope);
}
