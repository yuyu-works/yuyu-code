import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { registeredToolNames } from '../../agent-host/testing/gateway'

const generator = 'tools/yuyu/own-tools.mjs'

it('matches the generated tool names on desktop and all three phones', () => {
  execFileSync(process.execPath, [generator, '--check'])
})

it('includes every registered built-in tool', async () => {
  const names = JSON.parse(readFileSync(new URL('./own-tools.json', import.meta.url), 'utf8'))
  const registered = await registeredToolNames()
  expect(registered.length).toBeGreaterThan(50)
  expect(
    registered.filter((name) => !names.includes(name)),
    `Run node ${generator}`,
  ).toEqual([])
})
