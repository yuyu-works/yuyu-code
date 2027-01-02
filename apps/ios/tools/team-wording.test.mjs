// node --test tools/team-wording.test.mjs
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const { strings } = JSON.parse(read('YuyuCode/Resources/Yuyu.xcstrings'))
const teams = readdirSync(new URL('../YuyuCode/Teams/', import.meta.url))
  .filter((file) => file.endsWith('.swift'))
  .map((file) => read('YuyuCode/Teams/' + file))
  .join('\n')

// Check the catalog values as well as the English keys, including interpolated names.
const localized = (source) =>
  Array.from(source.matchAll(/(?:yuyuText|Text)\(\s*"([^"]+)"/g), ([, literal]) => {
    const key = literal.replace(/\\\([^)]+\)/g, '%@')
    const values = strings[key]?.localizations
    return [values?.en?.stringUnit?.value ?? key, values?.['zh-Hans']?.stringUnit?.value]
  })

test('team pages and notices omit tasks in both languages when assignments are off', () => {
  const visible = teams.replace(/^([ \t]*)if YuyuBrand\.TEAM_TASKS \{\n[\s\S]*?^\1\}/gm, '')
  const copy = localized(visible).flat().join('\n')
  assert.deepEqual(copy.split('\n').filter((line) => /\btasks?\b|任务/i.test(line)), [])
  assert.match(copy, /shared skills and prompts/)
  assert.match(copy, /才看得到共享的技能和提示词/)
  assert.match(copy, /电脑上的代码和未交付的改动都会保留/)
  const brand = read('Packages/YuyuKit/Sources/YuyuKit/Yuyu/YuyuBrand.swift')
  assert.match(brand, /static let TEAM_TASKS = false/)
})

test('the invitation keeps its review and approval guidance for team tasks', () => {
  const copy = localized(read('YuyuCode/Teams/TeamInvitePages.swift')).flat().join('\n')
  assert.match(copy, /Every task waits for your review/)
  assert.match(copy, /每个任务都要你在自己电脑上核对/)
  assert.match(copy, /Task details unlock/)
  assert.match(copy, /才看得到任务内容/)
})
