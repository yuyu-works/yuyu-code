import { expect, it } from 'vitest'
import { sameSymbolKeys, type StringTable } from '../../../tools/yuyu/ios-strings.mjs'

const table = (keys: string[], extractionState?: string): StringTable => ({
  strings: Object.fromEntries(keys.map((key) => [key, extractionState ? { extractionState } : {}])),
})

// Each pair as `xcstringstool generate-symbols` of Xcode 27.2 takes it. The first one reached a
// build of the iOS app, which stopped there.
it('finds the keys of our own that would stop the build of the iOS app', () => {
  const alike = [
    ['The other computer', 'the other computer'],
    ['Resets %@', 'resets %@'],
    ['Not synced', 'Not synced.'],
    ["Can't run", 'Can’t run'],
    ['Sign in', 'Sign-in'],
    ['%@ returned', 'Returned %@'],
  ]
  const apart = [
    ['Checked', 'Checked %@'],
    ['Checked %@', 'Checked · %@'],
    ['%@ left', '%lld left'],
    ['Set up', 'Setup'],
  ]
  for (const pair of alike) expect(sameSymbolKeys(table(pair, 'manual'))).toEqual([pair])
  for (const pair of apart) expect(sameSymbolKeys(table(pair, 'manual'))).toEqual([])
  // Upstream's come from the code, which gives them no symbol. Its app has 83 such pairs.
  for (const pair of alike) expect(sameSymbolKeys(table(pair))).toEqual([])
})
