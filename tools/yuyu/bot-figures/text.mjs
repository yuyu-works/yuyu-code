// The names of the Bot avatar sets, outfits and characters as the desktop's catalogs give them, in
// English and Chinese, for the phone apps' own string tables.
import { readFileSync } from 'node:fs'
import { ROOT } from './loader.mjs'

const read = (file) => JSON.parse(readFileSync(`${ROOT}${file}`, 'utf8'))

/** Each label as an English and Chinese pair; `ids` lists the sets, outfits and presets. */
export function avatarText({ sets, outfits, presets }) {
  const catalog = (lang) => read(`src/shared/locales/${lang}/yuyu.json`).avatar
  const en = catalog('en')
  const zh = catalog('zh-CN')
  const monsters = read('src/shared/yuyu/monster-names.json')
  const both = (pick) => {
    const pair = [pick(en), pick(zh)]
    if (pair.some((value) => typeof value !== 'string')) throw new Error('A label is missing')
    return pair
  }
  const byId = (ids, pick) => Object.fromEntries(ids.map((id) => [id, both((c) => pick(c, id))]))
  return {
    set: both((c) => c.set),
    sets: byId(sets, (c, id) => c.sets[id]),
    outfit: both((c) => c.outfit),
    outfits: byId(outfits, (c, id) => c.outfits[id]),
    noOutfit: both((c) => c.noOutfit),
    names: {
      geo: Object.fromEntries(presets.map((id) => [id, [monsters[id].en, monsters[id].zh]])),
      blob: byId(presets, (c, id) => c.plush[id]),
    },
  }
}
