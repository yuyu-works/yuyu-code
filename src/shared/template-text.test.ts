import { describe, expect, it } from 'vitest'
import type { HostAttention } from './remote/host-admin'
import type { PermissionOption } from './thread'
import en from './locales/en/host.json'
import hosts from './locales/en/hosts.json'
import main from './locales/en/main.json'
import yuyu from './locales/en/yuyu.json'
import extra from './message-templates.json'
import { joinTemplates, listTemplate, template, templateRoots } from './message-templates'
import { resetTimeText, windowTemplate } from './plan-limits'
import {
  alertText,
  codedText,
  listText,
  noticeTemplateText,
  ruleText,
  templateText,
} from './template-text'

const ZH = 'zh-CN'

/** Every text under a value of a catalog, by its key path. */
function textsOf(key: string, value: unknown): [string, string][] {
  if (typeof value === 'string') return [[key, value]]
  return Object.entries(value as object).flatMap(([name, item]) => textsOf(`${key}.${name}`, item))
}

const provider = { provider: 'DeepSeek', model: 'chat' }
const offline = {
  title: 'Could not reach DeepSeek',
  description:
    'Check the network or proxy, then choose Retry.' +
    ' You can also pick another route in Settings › Model providers › DeepSeek.\nHTTP 502 · Bad gateway',
  titleTemplate: { key: 'turnFailure.offline.title', params: provider },
  descriptionTemplate: { key: 'turnFailure.offline.next', params: provider },
  routeTemplate: { key: 'turnFailure.offline.route', params: provider },
  link: null,
  detail: 'HTTP 502 · Bad gateway',
}

describe("the words of a host's templates", () => {
  it('has words in both languages for every wire key', () => {
    const catalogs = { host: en, hosts, main, yuyu }
    // The two that leave out why something failed, which only the host's own words say.
    const texts = Object.entries(extra)
      .filter(([key]) => key !== 'bot_start_failed' && key !== 'git_status_failed')
      .map(([key, text]): [string, string] => [key, text.en])
    for (const [namespace, roots] of Object.entries(templateRoots)) {
      for (const root of roots) {
        const value = root
          .split('.')
          .reduce<unknown>(
            (at, name) => (at as Record<string, unknown>)[name],
            catalogs[namespace as keyof typeof catalogs],
          )
        texts.push(...textsOf(root, value))
      }
    }
    expect(texts.length).toBeGreaterThan(400)
    const ids: Record<string, string> = { status: 'running', mode: 'plan', limit: 'five_hour' }
    for (const [key, text] of texts) {
      const names = Array.from(text.matchAll(/{{(\w+)}}/g), (match) => match[1]!)
      const params = Object.fromEntries(names.map((name) => [name, ids[name] ?? 1]))
      const wire = key.replace(/_(?:one|other)$/, '')
      for (const locale of ['en', ZH] as const) {
        const words = templateText({ key: wire, params }, locale)
        expect(words, `${key} in ${locale}`).toEqual(expect.stringMatching(/\S/))
        expect(words, `${key} in ${locale}`).not.toMatch(/{{|\bKettu\b/)
      }
      if (names.length > 0) {
        const rest = Object.fromEntries(Object.entries(params).slice(1))
        expect(templateText({ key: wire, params: rest }, ZH), key).toBeNull()
      }
    }
  })

  it('leaves what it cannot word to the host', () => {
    for (const template of [
      undefined,
      null,
      'attention.done',
      { key: 1 },
      { key: 'attention.melted', params: { title: 'Fix login' } },
      { key: 'attention.done' },
      { key: 'attention.done', params: null },
      { key: 'attention.done', params: { title: { text: 'Fix login' } } },
      { key: 'session.busy', params: { status: 'melting' } },
      { key: 'toString' },
      { key: 'bot_start_failed' },
    ]) {
      expect(templateText(template, ZH), JSON.stringify(template)).toBeNull()
    }
    expect(codedText('The merge is not committed yet.', 'merge_melted', undefined, ZH)).toBe(
      'The merge is not committed yet.',
    )
    expect(codedText('No one answered.', undefined, undefined, ZH)).toBe('No one answered.')
  })

  it('words a code, a count and the ids in params', () => {
    expect(codedText('No one answered within 24 hours.', 'bot_no_answer', { hours: 24 }, ZH)).toBe(
      '24 小时内无人回应。',
    )
    const changed = (count: number): string | null =>
      templateText({ key: 'attention.withChanges', params: { text: 'Done.', count } }, 'en')
    expect(changed(1)).toBe('Done. 1 file changed.')
    expect(changed(2)).toBe('Done. 2 files changed.')
    expect(templateText({ key: 'session.busy', params: { status: 'running' } }, ZH)).toBe(
      '会话当前状态：正在运行',
    )
    // Noon on 5 March 2099 in UTC.
    const time = 4_076_395_200_000
    const paused = (params: object): string | null =>
      templateText({ key: 'routines.pausedLeft', params: { percent: 8, time, ...params } }, ZH)
    const at = resetTimeText(time, Date.now(), ZH)
    expect(paused({ limit: 'seven_day_opus', label: 'Weekly · Opus' })).toBe(
      `Opus 每周限额剩余 8% · ${at} 重置`,
    )
    expect(paused({ limit: 'p:3_hour', label: 'Relay · 3 hours' })).toBe(
      `Relay · 3 小时限额剩余 8% · ${at} 重置`,
    )
    expect(paused({ limit: 'melted', label: 'Credits' })).toBe(`Credits限额剩余 8% · ${at} 重置`)
    expect(paused({ limit: 'five_hour', time: 'soon' })).toBeNull()
  })

  it('words the templates in params, or none of it', () => {
    // Noon on 5 March 2099 in UTC.
    const time = 4_076_395_200_000
    const near = (window: string, label = '') =>
      template('planLimitNotice.near', { limit: windowTemplate({ window, label }), percent: '94' })
    const both = (value: unknown) => [templateText(value, 'en'), templateText(value, ZH)]
    expect(both(near('five_hour'))).toEqual(['5-hour limit 94% used', '5 小时限额已用 94%'])
    expect(both(near('p:3_hour', 'Relay · 3 hours'))).toEqual([
      'Relay · 3-hour limit 94% used',
      'Relay · 3 小时限额已用 94%',
    ])
    expect(both(near('melted', 'Credits'))).toEqual([
      'Credits limit 94% used',
      'Credits限额已用 94%',
    ])
    const resets = template('planLimitNotice.resets', {
      account: 'Claude Max',
      time: template('planLimitNotice.resetTime', { time }),
    })
    expect(both(resets)).toEqual([
      `Claude Max · resets ${resetTimeText(time, Date.now(), 'en')}`,
      `Claude Max · ${resetTimeText(time, Date.now(), ZH)} 重置`,
    ])
    // What is inside may be newer than this version too.
    const newer = {
      key: 'planLimitNotice.reached',
      params: { limit: { key: 'planWindow.melted' } },
    }
    expect(templateText(newer, ZH)).toBeNull()
    // A paired host may send one inside another without end.
    let deep: unknown = 'end'
    for (let i = 0; i < 40; i++) deep = { key: 'joined.lines', params: { first: 'a', rest: deep } }
    expect(templateText(deep, ZH)).toBeNull()
  })

  it('words rows and lists as each language writes them', () => {
    const skill = (name: string) => template('commands.added.skill', { name })
    const rows = Array.from({ length: 70 }, (_, index) => skill(`s${index}`))
    expect(templateText(joinTemplates('joined.lines', rows), 'en')).toBe(
      rows.map((_, index) => `the skill s${index}`).join('\n'),
    )
    const list = (count: number, locale: 'en' | typeof ZH) =>
      templateText(listTemplate(rows.slice(0, count)), locale)
    expect([1, 2, 3].map((count) => list(count, 'en'))).toEqual([
      'the skill s0',
      'the skill s0 and the skill s1',
      'the skill s0, the skill s1, and the skill s2',
    ])
    expect(list(3, ZH)).toBe('技能 s0、技能 s1和技能 s2')
  })

  it('words a notice with its page and detail, or not at all', () => {
    const words = noticeTemplateText(offline, ZH)
    expect(words.title).toBe('连不上 DeepSeek')
    expect(words.description).toBe(
      '检查网络或代理后点「重试」。也可以在「设置 › 模型 API › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway',
    )
    expect(noticeTemplateText(offline, 'en')).toEqual({
      title: offline.title,
      description: offline.description,
    })
    const page = 'https://platform.deepseek.com/top_up'
    expect(
      noticeTemplateText({ ...offline, routeTemplate: null, link: page }, ZH).description,
    ).toBe(`检查网络或代理后点「重试」。\n${page}\nHTTP 502 · Bad gateway`)
    // A route this version cannot word, and an older host.
    const route = { key: 'turnFailure.melted.route' }
    expect(noticeTemplateText({ ...offline, routeTemplate: route }, ZH).description).toBeNull()
    expect(noticeTemplateText({}, ZH)).toEqual({ title: null, description: null })
  })

  it('names what an always-allow remembers', () => {
    const option = (mode: string, place = 'permission.place.session') =>
      ({
        label: { key: 'permission.allowAlways' },
        changes: [
          { label: { key: 'permission.addDirectories' }, place: { key: place }, items: ['`/tmp`'] },
          { label: { key: 'permission.setMode', params: { mode } } },
        ],
      }) as PermissionOption['ruleMeta']
    expect(ruleText(option('acceptEdits'), ZH)).toBe(
      '始终允许在本会话中访问 `/tmp`；切换到 接受编辑',
    )
    expect(ruleText(option('acceptEdits'), 'en')).toBe(
      'Always allow access to `/tmp` for this session; switch to Accept edits',
    )
    expect(ruleText(option('melt'), ZH)).toBeNull()
    expect(ruleText(option('plan', 'permission.place.melted'), ZH)).toBeNull()
    expect(
      ruleText(
        { label: { key: 'codex.approval.allowPrefix', params: { command: 'git push' } } },
        ZH,
      ),
    ).toBe('始终允许 `git push`')
    expect(ruleText(undefined, ZH)).toBeNull()
  })

  it('lists the access an agent asks for, or none of it', () => {
    const lines = [
      { key: 'codex.approval.network' },
      { key: 'codex.approval.write', params: { path: '/etc/hosts' } },
    ]
    expect(listText(lines, ZH)).toBe('- 网络访问\n- 写入 /etc/hosts')
    expect(listText(lines, 'en')).toBe('- Network access\n- Write /etc/hosts')
    // One left out would hide what the user allows, so the host's own list stays.
    expect(listText([...lines, { key: 'codex.approval.melt' }], ZH)).toBeNull()
    expect(listText([lines[0], { key: 'codex.approval.write' }], ZH)).toBeNull()
    expect([listText(undefined, ZH), listText([], ZH), listText('all', ZH)]).toEqual([
      null,
      null,
      null,
    ])
    // The list is Markdown, which would drop some of a path or hide the lines after it.
    const reads = (path: string) => listText([{ key: 'codex.approval.read', params: { path } }], ZH)
    expect(reads('/src/**/*_[a].ts')).toBe('- 读取 /src/&#42;&#42;/&#42;&#95;&#91;a&#93;.ts')
    expect(reads('C:\\Users\\me\\.codex')).toBe('- 读取 C:&#92;Users&#92;me&#92;.codex')
    expect(reads('/a <!--\n$b')).toBe('- 读取 /a &#60;!--&#10;&#36;b')
  })

  it('words an alert and keeps what the host hid hidden', () => {
    const alert = {
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Fix login · done',
      titleTemplate: { key: 'attention.done', params: { title: 'Fix login' } },
      body: 'Tests pass. 3 files changed.',
      bodyTemplate: { key: 'attention.withChanges', params: { text: 'Tests pass.', count: 3 } },
    } satisfies HostAttention
    expect(alertText(alert, ZH)).toMatchObject({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Fix login · 已完成',
      body: 'Tests pass.改动了 3 个文件。',
    })
    const { title, body } = alertText(
      { ...alert, titleTemplate: undefined, bodyTemplate: { key: 'attention.melted' } as never },
      ZH,
    )
    expect([title, body]).toEqual([alert.title, alert.body])
    const { titleTemplate, bodyTemplate } = alert
    expect(alertText({ titleTemplate, bodyTemplate }, ZH)).toEqual({ titleTemplate, bodyTemplate })
  })
})
