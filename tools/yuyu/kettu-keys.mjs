// @ts-check
/**
 * Kettu's own update keys, public as its app carries them. A release whose app trusts one of them
 * would take Kettu's updates, or anything else Kettu signs, so release.mjs and a test refuse
 * src/main/update-keys.json with any of them in it.
 */
export const KETTU_KEYS = [
  'mbjyfCLJHNberjr8TWr/k/YbSXQTTchNtEYaGqfS21I=',
  'KQ/ndn+tsvHi6WILWZFVuhMpM96vLjLXmvXmV1ehydc=',
  'Jutv7q78TIU724QaBcg0aRixSF3E3zdLsOWEL7wnqYo=',
  'YwOvIHBivDNPekAiKDhUwPCVLY1rbiNbvJngk445BK8=',
  '/XE9vGhTib7FACS1YQvX0deSZjTUfiwmNbAP4qrCCnQ=',
  'yk+c7SttMFCg8XmHlfDxTEdfzHyPKCIpvTExpsorTNA=',
]

/**
 * The public keys Kettu signs its relay's region list with. An app that has them built in would
 * refuse the list of our own relay, so a test refuses them on all three platforms.
 */
export const KETTU_REGION_KEYS = [
  'KzQciiotgrhYBuE9ORd809wCrytrmi_fp-zqZkpjS90',
  'IhKnOcq-e_NDb-mUBQywPg89-eHA5YXBAjwo4M06kIA',
]

/** @param {Record<string, Record<string, string>>} keys src/main/update-keys.json */
export function kettuKeysIn(keys) {
  return Object.entries(keys).flatMap(([family, pair]) =>
    Object.entries(pair)
      .filter(([, key]) => KETTU_KEYS.includes(key))
      .map(([name]) => `${family}.${name}`),
  )
}
