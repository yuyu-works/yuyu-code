import { asset } from '@kit.AssetStoreKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { utf8Encode } from '@yuyu/kit';

const PAGE_SIZE: number = 64;

function belongsTo(alias: Uint8Array, prefix: Uint8Array): boolean {
  if (alias.length <= prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (alias[i] !== prefix[i]) return false;
  }
  return true;
}

/** Old damaged copies and relay keys have no group and can outlive their index. Read only aliases,
 * collect matches before changing the result set, and always delete by the full original bytes. */
export async function removeCompanyAliases(scope: string, kind: 'damaged-host' | 'own-relay'): Promise<void> {
  if (!/^inst_[0-9a-f]{24}$/.test(scope)) throw new Error('Invalid company scope');
  const prefix = utf8Encode(`yuyu.inst.${scope}.${kind}.`);
  const aliases: Uint8Array[] = [];
  const query: asset.AssetMap = new Map();
  query.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
  query.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
  query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ATTRIBUTES);
  query.set(asset.Tag.RETURN_LIMIT, PAGE_SIZE);
  for (let offset = 0; ; offset += PAGE_SIZE) {
    query.set(asset.Tag.RETURN_OFFSET, offset);
    let rows: asset.AssetMap[];
    try {
      rows = await asset.query(query);
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) break;
      throw error as Error;
    }
    for (const row of rows) {
      const alias = row.get(asset.Tag.ALIAS);
      if (!(alias instanceof Uint8Array)) throw new Error('Unreadable alias');
      if (belongsTo(alias, prefix)) aliases.push(alias);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  let incomplete = false;
  for (const alias of aliases) {
    const target: asset.AssetMap = new Map();
    target.set(asset.Tag.ALIAS, alias);
    try {
      await asset.remove(target);
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) incomplete = true;
    }
  }
  if (incomplete) throw new Error('Company asset cleanup incomplete');
}
