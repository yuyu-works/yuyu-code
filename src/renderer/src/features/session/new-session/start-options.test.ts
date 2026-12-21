import { describe, expect, it } from 'vitest'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import { modelLists, searchModels } from '@renderer/features/session/composer/model-list'
import { itemKey, menuGroups, type MenuAgent } from './start-options'

const contains = (text: string, query: string): boolean =>
  text.toLocaleLowerCase().includes(query.toLocaleLowerCase())

describe('new-session agent menu Doubao model search', () => {
  const doubaoChoice = encodeProviderModelChoice('ark', 'doubao-seed-code')
  const arkCodingChoice = encodeProviderModelChoice('ark-coding', 'ark-code-latest')

  const claudeWithArk: MenuAgent = {
    agentId: 'claude-code',
    name: 'Claude Code',
    choosable: true,
    model: {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: 'claude-sonnet-4-6',
      choices: [
        { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
        { value: doubaoChoice, name: 'doubao-seed-code', group: 'Volcengine Ark' },
        { value: arkCodingChoice, name: 'ark-code-latest', group: 'Ark Coding Plan' },
      ],
    },
  }

  it.each(['豆包', 'doubao'])(
    'finds Ark models attached to another agent when searching %s',
    (q) => {
      const groups = menuGroups([claudeWithArk], 'claude-code', q, contains)
      expect(groups).toEqual([
        {
          agentId: 'claude-code',
          items: [itemKey('claude-code', doubaoChoice), itemKey('claude-code', arkCodingChoice)],
        },
      ])
    },
  )

  it('matches encoded Ark Coding Plan models in composer model search too', () => {
    const lists = modelLists(claudeWithArk.model!.choices!, undefined)
    const found = searchModels(lists.all, '豆包').flatMap((group) =>
      group.items.map((read) => read.value),
    )
    expect(found).toEqual([doubaoChoice, arkCodingChoice])
  })
})
