import { taskpool } from '@kit.ArkTS';
import type { RelayVault } from '@yuyu/kit';
import { SecureAccountVault } from './AccountVault';

@Concurrent
function readRelay(cacheDir: string, binding: string): string | null {
  return SecureAccountVault.relayVault(cacheDir).read(binding);
}

export function relayVault(cacheDir: string): RelayVault {
  const vault = SecureAccountVault.relayVault(cacheDir);
  vault.readAsync = async (binding: string): Promise<string | null> => {
    return await taskpool.execute(readRelay, cacheDir, binding) as string | null;
  };
  return vault;
}
