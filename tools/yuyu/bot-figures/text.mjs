// The names of the Bot avatar sets, outfits, characters and palettes as the desktop's catalogs give
// them, in English and Chinese, for the phone apps' own string tables. It needs no dependency, as the
// HarmonyOS checks install none.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (file) => JSON.parse(readFileSync(`${ROOT}${file}`, 'utf8'))

/**
 * Each label as an English and Chinese pair, for the given sets, outfits, presets and palettes;
 * without them, for every one the catalog names, in its order.
 */
export function avatarText(ids = {}) {
  const catalog = (lang) => read(`src/shared/locales/${lang}/yuyu.json`).avatar
  // The palettes keep the names the upstream catalog gives them.
  const upstream = (lang) => read(`src/shared/locales/${lang}/bots.json`).avatar
  const en = catalog('en')
  const zh = catalog('zh-CN')
  const enUpstream = upstream('en')
  const zhUpstream = upstream('zh-CN')
  const monsters = read('src/shared/yuyu/monster-names.json')
  const { sets = Object.keys(en.sets), outfits = Object.keys(en.outfits) } = ids
  const presets = ids.presets ?? Object.keys(en.plush)
  const palettes = ids.palettes ?? Object.keys(enUpstream.palettes)
  const checked = (pair) => {
    if (pair.some((value) => typeof value !== 'string')) throw new Error('A label is missing')
    return pair
  }
  const both = (pick) => checked([pick(en), pick(zh)])
  const byId = (list, pick) => Object.fromEntries(list.map((id) => [id, both((c) => pick(c, id))]))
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
    palette: checked([enUpstream.paletteLabel, zhUpstream.paletteLabel]),
    palettes: Object.fromEntries(
      palettes.map((id) => [id, checked([enUpstream.palettes[id], zhUpstream.palettes[id]])]),
    ),
  }
}
