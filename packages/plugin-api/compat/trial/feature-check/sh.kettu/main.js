// @ts-check
/// <reference path="../../../../index.d.ts" />

kettu.on('action.run', async () => {
  const info = await kettu.call('yuyu.api.info').catch(() => null)
  if (!info?.platforms?.includes(2) || !info.capabilities?.includes('yuyu.manifest@1')) {
    return { notice: 'Upgrade Yuyu Code' }
  }
  if (info.granted.includes('usage.read')) return { notice: 'Usage available' }
  return { notice: 'No usage access' }
})
