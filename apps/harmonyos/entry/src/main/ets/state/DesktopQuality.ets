import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { encodeBase64Url, shareAccountOf, utf8Encode } from '@yuyu/kit';
import type { RemoteDesktopQuality } from '@yuyu/kit';
import { accountSession } from './AccountState';
import type { AppStore } from './AppStore';
import { loadStoredStringPref, writeAppearancePref } from './AppearancePrefs';
import type { DesktopChoices } from './DesktopChoices';

// The pairing contains the server scope and survives app restarts. The visit scope is only a guard.
export function bindDesktopQuality(choices: DesktopChoices, store: AppStore, hostId: string,
  active: () => boolean): void {
  const scope = choices.scope;
  const account = shareAccountOf(accountSession.state);
  choices.quality = undefined;
  choices.saveQuality = undefined;
  choices.qualityCurrent = (id: string): boolean => {
    const current = shareAccountOf(accountSession.state);
    return active() && id === hostId && scope === store.overviewResolutionScope(id) &&
      current.known === account.known && current.id === account.id;
  };
  if (!scope || !account.known) return;
  try {
    const pairing = store.hostPairingKey(hostId);
    if (!pairing) return;
    const md = cryptoFramework.createMd('SHA256');
    md.updateSync({ data: utf8Encode(JSON.stringify([account.id, pairing])) });
    const key = 'rd.q.' + encodeBase64Url(md.digestSync().data);
    choices.saveQuality = (quality: RemoteDesktopQuality): void => writeAppearancePref(key, quality);
    const saved = loadStoredStringPref(key);
    if (saved === 'auto' || saved === 'smooth' || saved === 'crisp' || saved === 'native') {
      choices.quality = saved;
    }
  } catch {
    // Preference storage is optional for this visit.
  }
}
