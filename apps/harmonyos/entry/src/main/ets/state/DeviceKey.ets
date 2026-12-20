// The device-level X25519 key pair for account discovery pairing, as iOS DeviceKey:
// one key for the whole device, generated on first use and kept in the Asset Store.
// When a pairing completes, this same private key is saved into the host's own entry,
// so LiveHost.connect reads it in the format it already knows.

import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { currentCryptoPrimitives, utf8Encode, X25519KeyPair } from '@yuyu/kit';

const DEVICE_KEY_ALIAS: string = 'kettu.device-key';

/** Loads the device's X25519 pair, generating and storing it on first use. */
export async function deviceKey(): Promise<X25519KeyPair> {
  const query: asset.AssetMap = new Map();
  query.set(asset.Tag.ALIAS, utf8Encode(DEVICE_KEY_ALIAS));
  query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
  let privateKey: Uint8Array | null = null;
  try {
    const rows: asset.AssetMap[] = await asset.query(query);
    if (rows.length > 0) {
      privateKey = rows[0].get(asset.Tag.SECRET) as Uint8Array;
    }
  } catch (error) {
    if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
      throw error as Error;
    }
  }
  if (privateKey !== null && privateKey.length === 32) {
    return currentCryptoPrimitives().importX25519KeyPair(privateKey);
  }
  const key: X25519KeyPair = await currentCryptoPrimitives().generateX25519KeyPair();
  const attributes: asset.AssetMap = new Map();
  attributes.set(asset.Tag.ALIAS, utf8Encode(DEVICE_KEY_ALIAS));
  attributes.set(asset.Tag.SECRET, key.privateKey);
  attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
  attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
  attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
  await asset.add(attributes);
  return key;
}
