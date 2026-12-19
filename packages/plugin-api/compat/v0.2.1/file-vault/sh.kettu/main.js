// @ts-check
/// <reference path="../../../../index.d.ts" />

/** @typedef {import('../../../../index').SyncBackendItem} Item */

const state = { generation: 1, next: 1 }
/** @type {Map<string, Item>} */
const items = new Map()

kettu.on('sync.getStatus', async () => {
  const server = await kettu.call('settings.get', 'server')
  await kettu.call('network.fetch', `${server}/status`)
  return {
    generation: state.generation,
    nextRevision: state.next,
    itemCount: items.size,
    usedBytes: 0,
    quotaBytes: null,
  }
})

kettu.on('sync.listItems', ({ sinceRevision }) => ({
  generation: state.generation,
  latestRevision: state.next - 1,
  hasMore: false,
  items: [...items.values()].filter((item) => item.revision > sinceRevision),
}))

kettu.on('sync.getItem', ({ domain, itemId }) => items.get(`${domain}/${itemId}`) ?? null)

kettu.on('sync.putItem', (request) => {
  const key = `${request.domain}/${request.itemId}`
  const kept = items.get(key)
  if ((kept?.etag ?? null) !== request.expectedEtag) {
    return {
      ok: false,
      conflict: true,
      currentEtag: kept?.etag ?? '',
      currentRevision: kept?.revision ?? 0,
    }
  }
  const revision = state.next++
  const etag = `e${revision}`
  const sizeBytes = request.ciphertextBase64.length
  items.set(key, {
    domain: request.domain,
    itemId: request.itemId,
    schemaVersion: request.schemaVersion,
    ciphertextBase64: request.ciphertextBase64,
    deviceId: request.deviceId ?? null,
    revision,
    etag,
    sizeBytes,
    deleted: false,
    tombstoneExpiresAt: null,
    updatedAt: 1,
  })
  return { ok: true, revision, etag, sizeBytes, updatedAt: 1 }
})

kettu.on('sync.deleteItem', ({ domain, itemId }) => {
  items.delete(`${domain}/${itemId}`)
  const revision = state.next++
  return { ok: true, revision, etag: `e${revision}`, tombstoneExpiresAt: 2 }
})

kettu.on('sync.resetVault', () => {
  items.clear()
  state.next = 1
  return { generation: ++state.generation, nextRevision: 1, updatedAt: 1 }
})
