import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { formatContextListItem } from '../../../entry/src/main/ets/state/SessionInfoModel.ts';

const samples = JSON.parse(
  readFileSync(new URL('../../../../../src/shared/yuyu/tool-name-samples.json', import.meta.url), 'utf8'),
);

const LANGS = [
  { lang: 'en', zh: false, appName: 'Yuyu Code' },
  { lang: 'zh-CN', zh: true, appName: '鱼鱼 Code' },
];

const AMBIGUOUS_LEGACY_RE = /^kettu[_./]/;

function makePerm(overrides) {
  return {
    requestId: 'req-1',
    sessionId: 's-1',
    actionKind: 'review',
    toolKind: 'other',
    title: '',
    summary: '',
    options: [
      { optionId: 'allow', label: 'Allow once', kind: 'allow_once' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
    ...overrides,
  };
}

function emptyGrantStore() {
  return { hosts: [], projectsByHost: {}, sshServersByHost: {} };
}

function branded(tool, zh) {
  return zh ? `鱼鱼 Code：${tool}` : `Yuyu Code: ${tool}`;
}

test('shared samples: preserve unlisted joined names throughout a title', () => {
  for (const { lang, zh } of LANGS) {
    for (const title of [...samples.flatOthers, ' mcp__github__search,  kettu_notes_add ']) {
      assert.equal(kit.displayYuyuToolTitle(title, zh), title);
      assert.equal(kit.formatToolShortName(title, lang).name, title);
      assert.equal(kit.yuyuActivityTitle({ title, toolKind: 'other' }, zh), title);
      assert.equal(kit.permissionTitle(makePerm({ title }), lang), title);
      const body = (zh ? '想使用 ' : 'Wants to use ') + title;
      assert.equal(kit.yuyuPermissionBody(body, zh), body);
    }
    const label = zh ? '查看会话' : 'List sessions';
    for (const prefix of ['kettu_', 'mcp_kettu_', 'mcp__kettu_']) {
      const title = prefix + 'list_sessions';
      assert.equal(kit.displayYuyuToolTitle(title, zh), branded('list_sessions', zh));
      assert.equal(kit.permissionTitle(makePerm({ title }), lang), title);
      const ref = { server: 'kettu', tool: 'list_sessions' };
      const confirmed = makePerm({ title, displayMcpTool: ref });
      assert.equal(kit.permissionTitle(confirmed, lang), prefix === 'mcp_kettu_' ? label : branded('list_sessions', zh));
      const context = { name: prefix + 'notes_add', detail: 'kettu', tokens: '42' };
      assert.equal(formatContextListItem(context, 'MCP Tools', lang).name, branded('notes_add', zh));
      assert.equal(formatContextListItem({ ...context, detail: undefined }, 'MCP Tools', lang).name, context.name);
    }
    for (const prefix of ['kettu: ', 'kettu：', 'kettu.', 'kettu/', 'mcp__kettu__']) {
      const title = prefix + 'notes_add';
      const shown = branded('notes_add', zh);
      assert.equal(kit.displayYuyuToolTitle(title, zh), shown);
      assert.equal(kit.formatToolShortName(title, lang).name, shown);
      assert.equal(kit.yuyuActivityTitle({ title, toolKind: 'other' }, zh), shown);
    }
    assert.equal(kit.formatToolShortName('kettu_list_sessions', lang).name, label);
    assert.equal(kit.yuyuActivityTitle({ title: 'kettu_list_sessions', toolKind: 'other' }, zh), label);
  }
});

test('show joined plugin names as a pair only in the tool row', () => {
  for (const { lang, zh } of LANGS) {
    for (const prefix of ['kettu_', 'mcp_kettu_']) {
      const title = prefix + 'tidy__sort';
      assert.equal(kit.formatToolShortName(title, lang).name, 'tidy: sort');
      assert.equal(kit.displayYuyuToolTitle(title, zh), title);
      assert.equal(kit.yuyuActivityTitle({ title, toolKind: 'other' }, zh), title);
      const perm = makePerm({ title });
      assert.equal(kit.permissionTitle(perm, lang), title);
      assert.equal(kit.externalApprovalTitle(perm) ?? kit.permissionTitle(perm, lang), title);
      assert.equal(kit.formatToolShortName(title, lang, 'execute').name, title);
      const list = `${title}, kettu_notes_add`;
      assert.equal(kit.formatToolShortName(list, lang).name, list);
    }
    assert.equal(kit.formatToolShortName('kettu_tidy__1', lang).name, 'kettu_tidy__1');
    const title = 'mcp__kettu_tidy__sort';
    assert.deepEqual(kit.formatToolShortName(title, lang), { server: 'kettu_tidy', name: 'Sort', icon: 'mcp' });
    assert.equal(kit.yuyuActivityTitle({ title, toolKind: 'other' }, zh), 'kettu_tidy: sort');
    assert.equal(kit.externalApprovalTitle(makePerm({ title })), 'kettu_tidy: sort');
    assert.equal(kit.displayYuyuToolTitle(title, zh), title);
  }
});

test('wrapped names need one complete joined spelling', () => {
  for (const { lang, zh } of LANGS) {
    for (const prefix of ['mcp_kettu_', 'mcp__kettu_']) {
      for (const suffix of [' notes_add', '\tlist_sessions', ' tidy__sort']) {
        const title = prefix + suffix;
        assert.equal(kit.displayYuyuToolTitle(title, zh), title);
        assert.equal(kit.yuyuActivityTitle({ title, toolKind: 'other' }, zh), title);
        assert.equal(kit.formatToolShortName(title, lang).name, title);
        for (const list of [`kettu: browser_tabs, ${title}`, `mcp__github__search, ${title}`]) {
          assert.equal(kit.displayYuyuToolTitle(list, zh), list);
          assert.equal(kit.yuyuActivityTitle({ title: list, toolKind: 'other' }, zh), list);
          assert.equal(kit.formatToolShortName(list, lang).name, list);
        }
      }
    }
  }
});

test('approval titles label listed dotted calls and keep the original action and line checks', () => {
  for (const { lang, zh } of LANGS) {
    const label = branded('list_sessions', zh);
    for (const [title, shown] of [
      ['kettu.list_sessions', label],
      ['kettu.list_sessions, github.search', `${label}, github.search`],
      ['kettu.json, kettu.list_sessions, kettu.notes_add', `kettu.json, ${label}, kettu.notes_add`],
      ['kettu.json', 'kettu.json'],
      ['kettu.notes_add', 'kettu.notes_add'],
      ['kettu.list_sessions, github.search()', 'kettu.list_sessions, github.search()'],
      ['kettu.list_sessions,\ngithub.search', 'kettu.list_sessions,\ngithub.search'],
    ]) {
      const perm = makePerm({ title });
      assert.equal(kit.permissionTitle(perm, lang), shown);
      assert.equal(perm.title, title);
      assert.equal(kit.permissionSubject(perm, '', lang), title);
      assert.equal(kit.permissionNotice(perm, '', zh).allowOnce, false);
      assert.equal(kit.permissionTitle(makePerm({ title, toolKind: 'execute' }), lang), title);
    }
    for (const n of [1, 4]) {
      const title = Array(n).fill('kettu.list_sessions').join(', ');
      const perm = makePerm({ title, risk: 'safe' });
      const req = { kind: 'permission', entry: { permission: perm } };
      assert.equal(kit.permissionTitle(perm, lang), Array(n).fill(label).join(', '));
      assert.equal(kit.permissionFitsLine(perm), n === 1);
      assert.equal(kit.mayAllowPermission(perm, 'line'), n === 1);
      assert.equal(kit.isBatchSafePermission(req), n === 1);
    }
  }
  assert.deepEqual(kit.mcpToolOfTitle('kettu_notes_add'), { server: 'kettu', tool: 'notes_add' });
});

test('shared samples: own built-in tools never expose kettu across display, tool rows, activities, and approvals (en & zh-CN)', () => {
  for (const { lang, zh, appName } of LANGS) {
    for (const sample of samples.own) {
      // 1. displayYuyuToolTitle (context lists, templates, generic display)
      const shown = kit.displayYuyuToolTitle(sample.title, zh);
      assert.doesNotMatch(shown, /kettu/i, `displayYuyuToolTitle(${sample.title}, ${lang}) -> ${shown}`);
      assert.ok(shown.includes(appName), `displayYuyuToolTitle(${sample.title}, ${lang}) missing ${appName}: ${shown}`);
      for (const tool of sample.tools) {
        assert.ok(shown.includes(tool), `displayYuyuToolTitle(${sample.title}, ${lang}) missing ${tool}: ${shown}`);
      }

      // 2. Session tool row (formatToolShortName)
      const row = kit.formatToolShortName(sample.title, lang);
      assert.doesNotMatch(row.name, /kettu/i, `formatToolShortName(${sample.title}, ${lang}) -> ${row.name}`);
      assert.equal(row.server, undefined, `formatToolShortName(${sample.title}, ${lang}) should not set external server`);
      if (sample.title.includes('a_tool_added_later')) {
        assert.ok(row.name.includes(appName), `unregistered row missing ${appName}: ${row.name}`);
        for (const tool of sample.tools) {
          assert.ok(row.name.includes(tool), `unregistered row missing ${tool}: ${row.name}`);
        }
      }

      // 3. Running activity text (yuyuActivityTitle)
      const activity = kit.yuyuActivityTitle({ title: sample.title, toolKind: 'other' }, zh);
      assert.doesNotMatch(activity, /kettu/i, `yuyuActivityTitle(${sample.title}, ${lang}) -> ${activity}`);
      if (sample.title.includes('a_tool_added_later')) {
        assert.ok(activity.includes(appName), `unregistered activity missing ${appName}: ${activity}`);
        for (const tool of sample.tools) {
          assert.ok(activity.includes(tool), `unregistered activity missing ${tool}: ${activity}`);
        }
      }

      // 4. Approval cards without host server id
      const permNoRef = makePerm({ title: sample.title, toolKind: 'other' });
      const titleNoRef = kit.permissionTitle(permNoRef, lang);
      const headlineNoRef = kit.permissionHeadline(permNoRef, '', zh);
      const noticeNoRef = kit.permissionNotice(permNoRef, '', zh);
      if (AMBIGUOUS_LEGACY_RE.test(sample.title)) {
        const title = sample.title.startsWith('kettu.') ? branded(sample.tools[0], zh) : sample.title;
        assert.equal(titleNoRef, title);
        assert.equal(headlineNoRef, sample.title, `ambiguous approval headline must stay verbatim: ${sample.title}`);
        assert.equal(noticeNoRef.body, sample.title, `ambiguous notice body must stay verbatim: ${sample.title}`);

        // With explicit host server id kettu, server name is replaced while raw target/key stay intact.
        const rawTool = sample.title.slice('kettu.'.length);
        const permWithRef = makePerm({
          title: sample.title,
          toolKind: 'other',
          mcpTool: { server: 'kettu', tool: rawTool },
        });
        const refTitle = kit.permissionTitle(permWithRef, lang);
        const refHeadline = kit.permissionHeadline(permWithRef, '', zh);
        assert.doesNotMatch(refTitle, /kettu/i, `permissionTitle with ref (${sample.title}, ${lang}) -> ${refTitle}`);
        assert.ok(refTitle.includes(appName), `permissionTitle with ref missing ${appName}: ${refTitle}`);
        assert.doesNotMatch(refHeadline, /kettu/i, `permissionHeadline with ref (${sample.title}, ${lang}) -> ${refHeadline}`);
        assert.equal(kit.permissionTarget(permWithRef).text, `kettu: ${rawTool}`);
        assert.ok(kit.permissionOpenKey(permWithRef).includes(`kettu: ${rawTool}`));
      } else {
        assert.doesNotMatch(titleNoRef, /kettu/i, `permissionTitle(${sample.title}, ${lang}) -> ${titleNoRef}`);
        assert.doesNotMatch(headlineNoRef, /kettu/i, `permissionHeadline(${sample.title}, ${lang}) -> ${headlineNoRef}`);
        assert.doesNotMatch(noticeNoRef.body, /kettu/i, `permissionNotice.body(${sample.title}, ${lang}) -> ${noticeNoRef.body}`);
        assert.doesNotMatch(noticeNoRef.expanded, /kettu/i, `permissionNotice.expanded(${sample.title}, ${lang}) -> ${noticeNoRef.expanded}`);
        if (sample.title.includes('a_tool_added_later')) {
          assert.ok(titleNoRef.includes(appName), `unregistered approval title missing ${appName}: ${titleNoRef}`);
          for (const tool of sample.tools) {
            assert.ok(titleNoRef.includes(tool), `unregistered approval title missing ${tool}: ${titleNoRef}`);
          }
        }
        // Settled Bot work request without active permission object also hides kettu.
        const settledWr = {
          id: 'wr-1',
          workSessionId: 'ws-1',
          workSessionTitle: 'Work',
          toolKind: 'other',
          toolTitle: sample.title,
          locations: [],
        };
        const wrTitle = kit.botWorkRequestTitle(settledWr, lang);
        assert.doesNotMatch(wrTitle, /kettu/i, `settled botWorkRequestTitle(${sample.title}, ${lang}) -> ${wrTitle}`);
        // Raw permission data & verification keys remain untouched.
        assert.equal(permNoRef.title, sample.title);
        assert.ok(kit.permissionTarget(permNoRef).text.startsWith('kettu: '));
      }
    }
  }
});

test('shared samples: script call lists rename own tools and preserve external calls (en & zh-CN)', () => {
  for (const { lang, zh, appName } of LANGS) {
    for (const sample of samples.lists) {
      const display = kit.displayYuyuToolTitle(sample.title, zh);
      assert.doesNotMatch(display, /kettu/i, `displayYuyuToolTitle(${sample.title}, ${lang}) -> ${display}`);
      assert.ok(display.includes(appName), `displayYuyuToolTitle(${sample.title}, ${lang}) missing ${appName}: ${display}`);
      for (const tool of sample.tools) {
        assert.ok(display.includes(tool), `displayYuyuToolTitle(${sample.title}, ${lang}) missing ${tool}: ${display}`);
      }
      for (const keep of sample.keeps ?? []) {
        assert.ok(display.includes(keep), `displayYuyuToolTitle(${sample.title}, ${lang}) lost ${keep}: ${display}`);
      }

      const row = kit.formatToolShortName(sample.title, lang);
      assert.doesNotMatch(row.name, /kettu/i, `formatToolShortName(${sample.title}, ${lang}) -> ${row.name}`);
      for (const keep of sample.keeps ?? []) {
        assert.ok(row.name.includes(keep), `formatToolShortName(${sample.title}, ${lang}) lost ${keep}: ${row.name}`);
      }
      if (sample.title.includes('a_tool_added_later')) {
        assert.ok(row.name.includes(appName), `formatToolShortName list missing ${appName}: ${row.name}`);
        assert.ok(row.name.includes('a_tool_added_later'), `formatToolShortName list missing tool: ${row.name}`);
      }

      const activity = kit.yuyuActivityTitle({ title: sample.title, toolKind: 'other' }, zh);
      assert.doesNotMatch(activity, /kettu/i, `yuyuActivityTitle(${sample.title}, ${lang}) -> ${activity}`);
      for (const keep of sample.keeps ?? []) {
        assert.ok(activity.includes(keep), `yuyuActivityTitle(${sample.title}, ${lang}) lost ${keep}: ${activity}`);
      }
      if (sample.title.includes('a_tool_added_later')) {
        assert.ok(activity.includes(appName), `yuyuActivityTitle list missing ${appName}: ${activity}`);
        assert.ok(activity.includes('a_tool_added_later'), `yuyuActivityTitle list missing tool: ${activity}`);
      }
    }
  }
});

test('shared samples: external tools, user text, commands, and paths stay unchanged without app name (en & zh-CN)', () => {
  for (const { lang, zh } of LANGS) {
    for (const sample of samples.others) {
      const display = kit.displayYuyuToolTitle(sample.title, zh);
      assert.doesNotMatch(display, /Yuyu Code|鱼鱼 Code/, `displayYuyuToolTitle(${sample.title}, ${lang}) -> ${display}`);
      for (const keep of sample.keeps) {
        assert.ok(display.includes(keep), `displayYuyuToolTitle(${sample.title}, ${lang}) lost ${keep}: ${display}`);
      }

      const activity = kit.yuyuActivityTitle({ title: sample.title, toolKind: 'other' }, zh);
      assert.doesNotMatch(activity, /Yuyu Code|鱼鱼 Code/, `yuyuActivityTitle(${sample.title}, ${lang}) -> ${activity}`);
      for (const keep of sample.keeps) {
        assert.ok(activity.includes(keep), `yuyuActivityTitle(${sample.title}, ${lang}) lost ${keep}: ${activity}`);
      }

      const row = kit.formatToolShortName(sample.title, lang);
      const rowShown = row.server ? `${row.server}: ${row.name}` : row.name;
      assert.doesNotMatch(rowShown, /Yuyu Code|鱼鱼 Code/, `formatToolShortName(${sample.title}, ${lang}) -> ${rowShown}`);

      const perm = makePerm({ title: sample.title, toolKind: 'other' });
      if (sample.title.startsWith('mcp__')) {
        const [server, tool] = sample.keeps;
        assert.equal(display, sample.title);
        assert.equal(activity, `${server}: ${tool}`);
        assert.equal(kit.externalApprovalTitle(perm), `${server}: ${tool}`);
        assert.equal(row.server, server);
        assert.equal(row.name, tool[0].toUpperCase() + tool.slice(1).replaceAll('_', ' '));
      }
      const title = kit.permissionTitle(perm, lang);
      const headline = kit.permissionHeadline(perm, '', zh);
      const notice = kit.permissionNotice(perm, '', zh);
      assert.doesNotMatch(title, /Yuyu Code|鱼鱼 Code/, `permissionTitle(${sample.title}, ${lang}) -> ${title}`);
      assert.doesNotMatch(headline, /Yuyu Code|鱼鱼 Code/, `permissionHeadline(${sample.title}, ${lang}) -> ${headline}`);
      assert.doesNotMatch(notice.expanded, /Yuyu Code|鱼鱼 Code/, `permissionNotice(${sample.title}, ${lang}) -> ${notice.expanded}`);
      for (const keep of sample.keeps) {
        assert.ok(headline.includes(keep), `permissionHeadline(${sample.title}, ${lang}) lost ${keep}: ${headline}`);
      }
    }
  }
});

test('shared samples: Bot MCP grants rename kettu server/tool and preserve external grants and raw ids (en & zh-CN)', () => {
  const store = emptyGrantStore();
  for (const { lang, appName } of LANGS) {
    for (const sample of samples.grants) {
      const grant = { kind: 'mcp_tool', server: sample.server, tool: sample.tool };
      const labels = [
        ['botGrantDisplayLabel', kit.botGrantDisplayLabel(grant, store, 'h1', lang)],
        ['botChangeDefaultGrantLabel', kit.botChangeDefaultGrantLabel(grant, undefined, lang)],
        ['botGrantDisplayName', kit.botGrantDisplayName(grant, lang)],
      ];
      for (const [fn, shown] of labels) {
        if (sample.shows) {
          assert.doesNotMatch(shown, /kettu/i, `${fn}(${sample.server}/${sample.tool}, ${lang}) -> ${shown}`);
          assert.ok(shown.includes(appName), `${fn} missing ${appName}: ${shown}`);
          for (const part of sample.shows) {
            assert.ok(shown.includes(part), `${fn} missing ${part}: ${shown}`);
          }
        } else {
          assert.doesNotMatch(shown, /Yuyu Code|鱼鱼 Code/, `${fn}(${sample.server}/${sample.tool}, ${lang}) -> ${shown}`);
          for (const keep of sample.keeps) {
            assert.ok(shown.includes(keep), `${fn} lost ${keep}: ${shown}`);
          }
        }
      }
    }
  }

  // Raw grant keys, ids, and revocation matching stay on raw server/tool values.
  const ownGrant = { kind: 'mcp_tool', server: 'kettu', tool: 'read_kettu_guide' };
  const extGrant = { kind: 'mcp_tool', server: 'github', tool: 'kettu_search' };
  assert.equal(kit.botGrantId(ownGrant), 'mcp_tool:kettu\0read_kettu_guide');
  assert.ok(kit.botGrantKey(ownGrant, 0).startsWith('mcp_tool:kettu\0read_kettu_guide'));
  const ownClick = { kind: 'mcp_tool', server: 'kettu', tool: 'browser_click' };
  const forkClick = { kind: 'mcp_tool', server: 'kettu-fork', tool: 'browser_click' };
  const afterRevokeOwn = kit.removeBotMcpToolGrant([ownClick, forkClick], 'kettu', 'browser_click');
  assert.deepEqual(JSON.parse(JSON.stringify(afterRevokeOwn)), [forkClick]);
  assert.deepEqual(kit.removeBotMcpToolGrant([ownGrant, extGrant], 'kettu', 'read_kettu_guide'), [extGrant]);
  assert.deepEqual(kit.removeBotMcpToolGrant([ownGrant, extGrant], 'Yuyu Code', 'read_guide'), [ownGrant, extGrant]);
});

test('shared samples: host templates replace kettu server/tool without mutating params (en & zh-CN)', () => {
  for (const { lang, appName } of LANGS) {
    for (const sample of samples.templates) {
      const params = { ...sample.params };
      const shown = kit.hostMessageText({ key: sample.key, params }, lang);
      assert.equal(typeof shown, 'string', `hostMessageText(${sample.key}, ${lang}) returned undefined`);
      assert.deepEqual(params, sample.params, 'hostMessageText must not mutate params');
      if (sample.shows) {
        assert.doesNotMatch(shown, /kettu/i, `hostMessageText(${sample.key}, ${lang}) -> ${shown}`);
        assert.ok(shown.includes(appName), `hostMessageText(${sample.key}, ${lang}) missing ${appName}: ${shown}`);
        for (const part of sample.shows) {
          assert.ok(shown.includes(part), `hostMessageText(${sample.key}, ${lang}) missing ${part}: ${shown}`);
        }
      } else {
        assert.doesNotMatch(shown, /Yuyu Code|鱼鱼 Code/, `hostMessageText(${sample.key}, ${lang}) -> ${shown}`);
        for (const keep of sample.keeps) {
          assert.ok(shown.includes(keep), `hostMessageText(${sample.key}, ${lang}) lost ${keep}: ${shown}`);
        }
      }
    }

    // SSH server alias named "kettu" must NOT be renamed.
    const sshText = kit.hostMessageText({ key: 'attention.botSshAccess', params: { bot: 'Ops', server: 'kettu' } }, lang);
    assert.ok(sshText.includes('kettu'), `attention.botSshAccess should keep SSH alias kettu: ${sshText}`);
    assert.doesNotMatch(sshText, /Yuyu Code|鱼鱼 Code/, `attention.botSshAccess must not rename SSH alias: ${sshText}`);

    // attention.wantsToUse renames own tool title and leaves external tools alone.
    const wantsOwn = kit.hostMessageText({ key: 'attention.wantsToUse', params: { tool: 'kettu: a_tool_added_later' } }, lang);
    assert.doesNotMatch(wantsOwn, /kettu/i);
    assert.ok(wantsOwn.includes(appName) && wantsOwn.includes('a_tool_added_later'), wantsOwn);
    const wantsExt = kit.hostMessageText({ key: 'attention.wantsToUse', params: { tool: 'github: kettu_search' } }, lang);
    assert.ok(wantsExt.includes('github: kettu_search'), wantsExt);
    assert.doesNotMatch(wantsExt, /Yuyu Code|鱼鱼 Code/);

    // permissionRuleText (Rule 4) renames ONLY backticked mcp__kettu__ rules in permission.addRules.
    const ruleOwn = kit.permissionRuleText({
      label: { key: 'permission.allowAlways', params: {} },
      changes: [{
        label: { key: 'permission.addRules', params: {} },
        place: { key: 'permission.place.project', params: {} },
        items: [
          '`mcp__kettu__browser_click`',
          '`mcp__kettu__read_kettu_guide(artifacts)`',
          '`kettu: browser_click`',
          '`kettu_sync`',
          '`cat ~/kettu/notes.md`',
        ],
      }],
    }, lang);
    assert.ok(ruleOwn.includes(appName), ruleOwn);
    assert.ok(ruleOwn.includes('browser_click') && ruleOwn.includes('read_guide(artifacts)'), ruleOwn);
    assert.ok(ruleOwn.includes('`kettu: browser_click`'), ruleOwn);
    assert.ok(ruleOwn.includes('`kettu_sync`'), ruleOwn);
    assert.ok(ruleOwn.includes('`cat ~/kettu/notes.md`'), ruleOwn);
    assert.doesNotMatch(ruleOwn, /mcp__kettu__/);

    // Command prefix approval option keeps raw command text.
    const prefixCmd = kit.hostMessageText({
      key: 'codex.approval.allowPrefix',
      params: { command: 'kettu_sync' },
    }, lang);
    assert.ok(prefixCmd.includes('kettu_sync'), prefixCmd);
    assert.doesNotMatch(prefixCmd, /Yuyu Code|鱼鱼 Code/);

    const dirRule = kit.permissionRuleText({
      label: { key: 'permission.allowAlways', params: {} },
      changes: [{
        label: { key: 'permission.addDirectories', params: {} },
        place: { key: 'permission.place.session', params: {} },
        items: ['`kettu: folder`'],
      }],
    }, lang);
    assert.ok(dirRule.includes('`kettu: folder`'), dirRule);
  }
});

test('mismatched host mcpTool ref replaces only kettu server name and keeps tool name verbatim', () => {
  const perm = makePerm({
    title: 'mcp__kettu__terminal_run',
    toolKind: 'other',
    displayMcpTool: { server: 'kettu', tool: 'terminal_read' },
  });
  assert.equal(kit.permissionTitle(perm, 'en'), 'Yuyu Code: terminal_read');
  assert.equal(kit.permissionTitle(perm, 'zh-CN'), '鱼鱼 Code：terminal_read');
  assert.equal(kit.permissionTargetLine(kit.permissionTarget(perm), false), 'Yuyu Code: terminal_read');
  assert.equal(kit.permissionTargetLine(kit.permissionTarget(perm), true), '鱼鱼 Code：terminal_read');
  assert.equal(kit.permissionTarget(perm).text, 'kettu: terminal_read');
  assert.equal(kit.permissionTargetLine(kit.permissionTarget(perm), false, 'raw'), 'kettu: terminal_read');

  const guide = makePerm({
    title: 'other_title',
    toolKind: 'other',
    mcpTool: { server: 'kettu', tool: 'read_kettu_guide' },
  });
  assert.equal(kit.permissionTitle(guide, 'en'), 'Yuyu Code: read_guide');
  assert.equal(kit.permissionTitle(guide, 'zh-CN'), '鱼鱼 Code：read_guide');
  assert.equal(kit.permissionTarget(guide).text, 'kettu: read_kettu_guide');
});

test('Marketplace built-in MCP server never displays Kettu MCP even when host sends Kettu title', () => {
  const summary = kit.buildInstalledSummary({
    mcpStatus: {
      servers: [{ name: 'kettu', title: 'Kettu', builtIn: true, running: true, tools: [] }],
    },
  });
  const builtIn = summary.items.find((item) => item.id === 'builtin:kettu-mcp');
  assert.ok(builtIn, 'built-in item exists with raw protocol id');
  assert.equal(builtIn.name, 'Yuyu Code MCP');
  assert.doesNotMatch(builtIn.name, /kettu/i);
});

test('displayYuyuToolMediaName sanitizes built-in tool media names without touching external tools', () => {
  assert.equal(kit.displayYuyuToolMediaName('kettu: browser_screenshot', false), 'Yuyu Code-browser_screenshot');
  assert.equal(kit.displayYuyuToolMediaName('mcp__kettu__read_kettu_guide', true), '鱼鱼 Code-read_guide');
  assert.equal(kit.displayYuyuToolMediaName('mcp__github__kettu_search', false), 'mcp__github__kettu_search');
  assert.equal(kit.displayYuyuToolMediaName('kettu-fork: shot', false), 'kettu-fork: shot');
});

test('shared samples: kinds follow Rule 1 across displayYuyuToolTitle, formatToolShortName, permissionTitle, and yuyuActivityTitle (en & zh-CN)', () => {
  for (const { lang, zh, appName } of LANGS) {
    for (const sample of samples.kinds) {
      const display = kit.displayYuyuToolTitle(sample.title, zh, sample.kind, sample.rawInput);
      const short = kit.formatToolShortName(sample.title, lang, sample.kind, sample.rawInput);
      const perm = makePerm({ title: sample.title, toolKind: sample.kind, rawInput: sample.rawInput });
      const permShown = kit.permissionTitle(perm, lang);
      const actShown = kit.yuyuActivityTitle({ title: sample.title, toolKind: sample.kind, detail: '' }, zh);

      if (sample.shows) {
        assert.doesNotMatch(display, /kettu/i, `displayYuyuToolTitle(${sample.kind}, ${sample.title}, ${lang}) -> ${display}`);
        assert.ok(display.includes(appName), `displayYuyuToolTitle missing ${appName}: ${display}`);
        for (const word of sample.shows) {
          assert.ok(display.includes(word), `displayYuyuToolTitle missing ${word}: ${display}`);
        }
        assert.doesNotMatch(short.name, /kettu/i, `formatToolShortName(${sample.kind}, ${sample.title}, ${lang}) -> ${short.name}`);
        assert.equal(short.server, undefined);
        // Approval headings use the listed dotted names for script calls.
        if (!AMBIGUOUS_LEGACY_RE.test(sample.title)) {
          assert.doesNotMatch(permShown, /kettu/i, `permissionTitle(${sample.kind}, ${sample.title}, ${lang}) -> ${permShown}`);
          assert.doesNotMatch(actShown, /kettu/i, `yuyuActivityTitle(${sample.kind}, ${sample.title}, ${lang}) -> ${actShown}`);
        } else {
          const dotted = sample.kind === 'other' && sample.title.startsWith('kettu.');
          assert.equal(permShown, dotted ? branded(sample.shows[0], zh) : sample.title);
        }
      } else {
        assert.equal(display, sample.title, `displayYuyuToolTitle(${sample.kind}, ${sample.title}, ${lang}) must stay verbatim`);
        assert.doesNotMatch(display, /Yuyu Code|鱼鱼 Code/);
        assert.equal(short.name, sample.title, `formatToolShortName(${sample.kind}, ${sample.title}, ${lang}) must stay verbatim`);
        assert.equal(short.server, undefined);
        assert.equal(permShown, sample.title, `permissionTitle(${sample.kind}, ${sample.title}, ${lang}) must stay verbatim`);
        assert.equal(actShown, sample.title, `yuyuActivityTitle(${sample.kind}, ${sample.title}, ${lang}) must stay verbatim`);
        for (const keep of sample.keeps) {
          assert.ok(display.includes(keep));
        }
      }
    }

    // Bare built-in names are ambiguous: unchanged under execute/read, renamed under other/switch_mode/unset.
    assert.equal(kit.displayYuyuToolTitle('read_kettu_guide', zh, 'execute'), 'read_kettu_guide');
    assert.equal(kit.displayYuyuToolTitle('call_kettu_tool', zh, 'read'), 'call_kettu_tool');
    assert.equal(kit.formatToolShortName('read_kettu_guide', lang, 'execute').name, 'read_kettu_guide');
    assert.doesNotMatch(kit.displayYuyuToolTitle('read_kettu_guide', zh, 'switch_mode'), /kettu/i);
    assert.doesNotMatch(kit.formatToolShortName('read_kettu_guide', lang, 'switch_mode').name, /kettu/i);

    // Unambiguous mcp__kettu__ under read renames on permissionTitle, while think stays untouched per existing tests.
    const readPerm = makePerm({ title: 'mcp__kettu__read_artifact', toolKind: 'read' });
    assert.doesNotMatch(kit.permissionTitle(readPerm, lang), /kettu/i);
    const thinkPerm = makePerm({ title: 'mcp__kettu__terminal_run', toolKind: 'think' });
    assert.equal(kit.permissionTitle(thinkPerm, lang), 'mcp__kettu__terminal_run');
  }
});

test('shared samples: bodies follow Rule 2 in yuyuPermissionBody and raw commands in permissionNotice stay unbranded (en & zh-CN)', () => {
  for (const { lang, zh, appName } of LANGS) {
    for (const sample of samples.bodies) {
      const shown = kit.yuyuPermissionBody(sample.body, zh);
      if (sample.shows) {
        assert.doesNotMatch(shown, /kettu/i, `yuyuPermissionBody(${sample.body}, ${lang}) -> ${shown}`);
        assert.ok(shown.includes(appName), `yuyuPermissionBody(${sample.body}, ${lang}) missing ${appName}: ${shown}`);
        for (const word of sample.shows) {
          assert.ok(shown.includes(word), `yuyuPermissionBody(${sample.body}, ${lang}) missing ${word}: ${shown}`);
        }
      } else {
        assert.equal(shown, sample.body, `yuyuPermissionBody(${sample.body}, ${lang}) must stay verbatim`);
        assert.doesNotMatch(shown, /Yuyu Code|鱼鱼 Code/);
        for (const keep of sample.keeps) {
          assert.ok(shown.includes(keep));
        }
      }
    }

    // Raw commandPreview and execute commands in permissionNotice never run through branding.
    const previewPerm = makePerm({ title: 'Run', toolKind: 'execute', commandPreview: 'kettu_sync' });
    assert.equal(kit.permissionNotice(previewPerm, '', zh).body, 'kettu_sync');
    const bashExec = makePerm({ title: 'Bash', toolKind: 'execute', command: 'kettu_sync', rawInput: 'kettu_sync' });
    const bashNotice = kit.permissionNotice(bashExec, '', zh);
    assert.ok(bashNotice.body.includes('kettu_sync'), bashNotice.body);
    assert.doesNotMatch(bashNotice.body, /Yuyu Code|鱼鱼 Code/);
    assert.equal(bashNotice.allowOnce, true);

    const bareExec = makePerm({ title: 'kettu_sync', toolKind: 'execute', rawInput: 'kettu_sync' });
    const bareNotice = kit.permissionNotice(bareExec, '', zh);
    assert.ok(bareNotice.body.includes('kettu_sync'), bareNotice.body);
    assert.doesNotMatch(bareNotice.body, /Yuyu Code|鱼鱼 Code/);
  }
});

test('yuyuActivityTitle follows Rule 1 across read, search, fetch, switch_mode, unset, and think kinds (en & zh-CN)', () => {
  for (const { lang, zh, appName } of LANGS) {
    const readArtifactLabel = zh ? '读取产物' : 'Read artifact';
    const expectedAdded = zh ? `${appName}：a_tool_added_later` : `${appName}: a_tool_added_later`;

    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__kettu__read_artifact', toolKind: 'read', detail: '' }, zh),
      readArtifactLabel,
      `read + mcp__kettu__read_artifact (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu: read_artifact', toolKind: 'read', detail: '' }, zh),
      readArtifactLabel,
      `read + kettu: read_artifact (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu: a_tool_added_later', toolKind: 'search', detail: '' }, zh),
      expectedAdded,
      `search + kettu: a_tool_added_later (${lang})`,
    );
    for (const kind of ['edit', 'delete', 'move']) {
      assert.equal(
        kit.yuyuActivityTitle({ title: 'mcp__kettu__a_tool_added_later', toolKind: kind, detail: '' }, zh),
        expectedAdded,
        `${kind} + mcp__kettu__a_tool_added_later (${lang})`,
      );
    }

    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu.log', toolKind: 'read', detail: '' }, zh),
      'kettu.log',
      `read + kettu.log (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu.dev', toolKind: 'fetch', detail: '' }, zh),
      'kettu.dev',
      `fetch + kettu.dev (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu_a_tool_added_later', toolKind: 'switch_mode', detail: '' }, zh),
      'kettu_a_tool_added_later',
      `switch_mode + kettu_a_tool_added_later (${lang})`,
    );
    for (const unsetKind of ['', undefined]) {
      assert.equal(
        kit.yuyuActivityTitle({ title: 'kettu_a_tool_added_later', toolKind: unsetKind, detail: '' }, zh),
        'kettu_a_tool_added_later',
        `unset(${String(unsetKind)}) + kettu_a_tool_added_later (${lang})`,
      );
    }
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__github__kettu_search', toolKind: 'read', detail: '' }, zh),
      'mcp__github__kettu_search',
      `read + mcp__github__kettu_search (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__github__search_issues', toolKind: 'execute', detail: '' }, zh),
      'github: search_issues',
      `execute + mcp__github__search_issues (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__kettu__read_artifact, mcp__github__search_issues', toolKind: 'execute', detail: '' }, zh),
      `${readArtifactLabel}, github: search_issues`,
      `execute + mixed own and external (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'kettu.log', toolKind: 'execute', detail: '' }, zh),
      'kettu.log',
      `execute + kettu.log (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__kettu__terminal_run', toolKind: 'think', detail: '' }, zh),
      'mcp__kettu__terminal_run',
      `think + mcp__kettu__terminal_run (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__kettu__read_artifact\nline2', toolKind: 'read', detail: '' }, zh),
      'mcp__kettu__read_artifact\nline2',
      `multiline title stays verbatim (${lang})`,
    );
    assert.equal(
      kit.yuyuActivityTitle({ title: 'mcp__kettu__read_artifact', toolKind: 'read', detail: '  kettu.log  ' }, zh),
      'kettu.log',
      `detail wins over title (${lang})`,
    );
  }
});

test('list key helpers use raw grant/approval titles and UI language instead of branded display labels', () => {
  // 1. Bot change grant line keys (botChangeGrantLineKey)
  const store = emptyGrantStore();
  const makeChangeEntry = (grants) => ({
    id: 'ch-1',
    action: 'create',
    bot: {
      id: 'b1', name: 'Helper', handle: 'helper', description: '', agentId: 'claude-code',
      avatar: { kind: 'preset', preset: 'fox' },
      limits: { maxConcurrent: 1, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
      grants,
    },
  });
  const ownGrant = { kind: 'mcp_tool', server: 'kettu', tool: 'read_kettu_guide' };
  const twinGrant = { kind: 'mcp_tool', server: 'Yuyu Code', tool: 'read_guide' };
  const sumOwnEn = kit.analyzeBotChange(makeChangeEntry([ownGrant]), 'en', (a) => a, (g) => kit.botGrantDisplayLabel(g, store, 'h1', 'en'));
  const sumOwnZh = kit.analyzeBotChange(makeChangeEntry([ownGrant]), 'zh-CN', (a) => a, (g) => kit.botGrantDisplayLabel(g, store, 'h1', 'zh-CN'));
  const sumTwinEn = kit.analyzeBotChange(makeChangeEntry([twinGrant]), 'en', (a) => a, (g) => kit.botGrantDisplayLabel(g, store, 'h1', 'en'));
  assert.equal(sumOwnEn.grantLines[0].label, sumTwinEn.grantLines[0].label);
  const keyOwnEn = kit.botChangeGrantLineKey(sumOwnEn.grantLines[0], 'en');
  const keyOwnZh = kit.botChangeGrantLineKey(sumOwnZh.grantLines[0], 'zh-CN');
  const keyTwinEn = kit.botChangeGrantLineKey(sumTwinEn.grantLines[0], 'en');
  assert.notEqual(keyOwnEn, keyTwinEn, 'same display label with different raw grant must produce distinct keys');
  assert.notEqual(keyOwnEn, keyOwnZh, 'switching language must change grant row key');
  assert.doesNotMatch(keyOwnEn, /Yuyu Code|鱼鱼 Code/);
  assert.ok(keyOwnEn.includes('kettu / read_kettu_guide'), keyOwnEn);
  assert.notEqual(
    kit.botChangeGrantLineKey(sumOwnEn.grantLines[0], 'en', 'dock-'),
    kit.botChangeGrantLineKey(sumTwinEn.grantLines[0], 'en', 'dock-'),
  );

  // Late-arriving SSH name updates rawLabel and key.
  const sshGrant = { kind: 'ssh', serverId: 'ssh-1', level: 'exec' };
  const sshBefore = kit.analyzeBotChange(makeChangeEntry([sshGrant]), 'en', (a) => a, () => 'ssh-1');
  const sshAfter = kit.analyzeBotChange(makeChangeEntry([sshGrant]), 'en', (a) => a, () => 'Prod (10.0.0.1)');
  assert.notEqual(
    kit.botChangeGrantLineKey(sshBefore.grantLines[0], 'en'),
    kit.botChangeGrantLineKey(sshAfter.grantLines[0], 'en'),
  );

  // 2. Swarm approval row key (swarmApprovalRowKey) & lane popover key (swarmLanePopoverKey)
  const appOwn = {
    memberName: 'worker', sessionId: 'h1/s1', entryId: 'e1', requestId: 'r1',
    title: 'Browser tabs', rawTitle: 'kettu: browser_tabs', requestedAt: 100,
  };
  const appTwin = {
    memberName: 'worker', sessionId: 'h1/s1', entryId: 'e1', requestId: 'r1',
    title: 'Browser tabs', rawTitle: 'Browser tabs', requestedAt: 100,
  };
  const appRenamedRaw = {
    ...appOwn, title: 'Browser click', rawTitle: 'kettu: browser_click',
  };
  assert.notEqual(kit.swarmApprovalRowKey(appOwn, 'en'), kit.swarmApprovalRowKey(appTwin, 'en'));
  assert.notEqual(kit.swarmApprovalRowKey(appOwn, 'en'), kit.swarmApprovalRowKey(appOwn, 'zh-CN'));
  assert.notEqual(kit.swarmApprovalRowKey(appOwn, 'en'), kit.swarmApprovalRowKey(appRenamedRaw, 'en'));
  assert.doesNotMatch(kit.swarmApprovalRowKey(appOwn, 'en'), /Browser tabs/);

  const taskOwn = { id: 'ask-1', agentId: 'worker', status: 'waiting', title: 'Browser tabs', rawTitle: 'kettu: browser_tabs', start: 100, approval: appOwn };
  const taskTwin = { id: 'ask-1', agentId: 'worker', status: 'waiting', title: 'Browser tabs', rawTitle: 'Browser tabs', start: 100, approval: appTwin };
  const taskUpdated = { id: 'ask-1', agentId: 'worker', status: 'waiting', title: 'Browser click', rawTitle: 'kettu: browser_click', start: 100, approval: appRenamedRaw };
  assert.notEqual(
    kit.swarmLanePopoverKey(taskOwn, 'ask-k', false, 'en'),
    kit.swarmLanePopoverKey(taskTwin, 'ask-k', false, 'en'),
  );
  assert.notEqual(
    kit.swarmLanePopoverKey(taskOwn, 'ask-k', false, 'en'),
    kit.swarmLanePopoverKey(taskOwn, 'ask-k', false, 'zh-CN'),
  );
  assert.notEqual(
    kit.swarmLanePopoverKey(taskOwn, 'ask-k', false, 'en'),
    kit.swarmLanePopoverKey(taskUpdated, 'ask-k', false, 'en'),
  );
  assert.doesNotMatch(kit.swarmLanePopoverKey(taskOwn, 'ask-k', false, 'en'), /Browser tabs/);
});

test('shared samples: BUILTIN_SKILL_IDS matches tool-name-samples builtinSkills', () => {
  assert.ok(Array.isArray(samples.builtinSkills) && samples.builtinSkills.length > 0);
  assert.deepEqual(kit.BUILTIN_SKILL_IDS, samples.builtinSkills);
});

test('plugin denial strict branding, built-in skill names, and kind-aware workflow tools work in en and zh-CN', () => {
  for (const [lang, zh, appName, sep] of [
    ['en', false, 'Yuyu Code', ': '],
    ['zh-CN', true, '鱼鱼 Code', '：'],
  ]) {
    // Plugin denial request: strict execute mode brands only explicit built-in MCP tool ids.
    assert.equal(
      kit.displayYuyuToolTitle('mcp__kettu__list_sessions', zh, 'execute'),
      `${appName}${sep}list_sessions`,
      `denial mcp (${lang})`,
    );
    assert.equal(
      kit.displayYuyuToolTitle('kettu: browser_navigate', zh, 'execute'),
      `${appName}${sep}browser_navigate`,
      `denial colon (${lang})`,
    );
    assert.equal(
      kit.displayYuyuToolTitle('mcp__kettu__list_sessions, mcp__github__list_issues', zh, 'execute'),
      `${appName}${sep}list_sessions, mcp__github__list_issues`,
      `denial mixed (${lang})`,
    );
    for (const verbatim of [
      'kettu/log',
      'kettu_sync',
      'echo kettu: x',
      'mcp__github__list_issues',
      'mcp__github__kettu_search',
    ]) {
      assert.equal(
        kit.displayYuyuToolTitle(verbatim, zh, 'execute'),
        verbatim,
        `denial verbatim ${verbatim} (${lang})`,
      );
    }

    // Built-in skills screen helper rewrites any `kettu-` prefix from the host's built-in list.
    assert.equal(kit.displayBuiltinSkillName('kettu-artifacts'), 'yuyu-artifacts');
    assert.equal(kit.displayBuiltinSkillName('kettu-future-builtin'), 'yuyu-future-builtin');
    assert.equal(kit.displayBuiltinSkillName('my-kettu-tool'), 'my-kettu-tool');
    assert.equal(kit.displayBuiltinSkillName('code-review'), 'code-review');

    // Workflow skill helpers check the built-in allowlist (case-insensitive, kettu-* or yuyu-*).
    for (const known of ['kettu-artifacts', 'yuyu-artifacts', 'Kettu-Artifacts', 'Yuyu-Artifacts']) {
      assert.equal(kit.isBuiltinSkill(known), true, `isBuiltinSkill(${known})`);
      assert.equal(kit.displayWorkflowSkillName(known), 'yuyu-artifacts', `workflowSkill(${known})`);
    }
    for (const unknown of ['kettu-release-notes', 'kettu-x', 'yuyu-foo', 'my-kettu-tool', 'code-review']) {
      assert.equal(kit.isBuiltinSkill(unknown), false, `isBuiltinSkill(${unknown})`);
      assert.equal(kit.displayWorkflowSkillName(unknown), unknown, `workflowSkill(${unknown})`);
    }

    // Workflow tools preserve kind so MCP servers and skills are branded without guessing.
    const wf = {
      name: 'Demo',
      description: '',
      steps: [
        {
          id: 's1',
          by: 'agent',
          tools: {
            mcp: ['kettu', 'Kettu', 'kettu-artifacts', 'github'],
            skills: [
              'kettu-artifacts',
              'yuyu-artifacts',
              'Kettu-Artifacts',
              'kettu-release-notes',
              'kettu-x',
              'yuyu-foo',
              'kettu',
              'my-kettu-tool',
              'code-review',
            ],
          },
        },
      ],
    };
    const items = kit.workflowUsedTools(wf);
    assert.deepEqual(items, [
      { kind: 'mcp', name: 'kettu' },
      { kind: 'mcp', name: 'Kettu' },
      { kind: 'mcp', name: 'kettu-artifacts' },
      { kind: 'mcp', name: 'github' },
      { kind: 'skill', name: 'kettu-artifacts' },
      { kind: 'skill', name: 'yuyu-artifacts' },
      { kind: 'skill', name: 'Kettu-Artifacts' },
      { kind: 'skill', name: 'kettu-release-notes' },
      { kind: 'skill', name: 'kettu-x' },
      { kind: 'skill', name: 'yuyu-foo' },
      { kind: 'skill', name: 'kettu' },
      { kind: 'skill', name: 'my-kettu-tool' },
      { kind: 'skill', name: 'code-review' },
    ]);
    assert.deepEqual(
      items.map((item) => kit.displayWorkflowUsedTool(item, zh)),
      [
        appName,
        appName,
        'kettu-artifacts',
        'github',
        'yuyu-artifacts',
        'yuyu-artifacts',
        'yuyu-artifacts',
        'kettu-release-notes',
        'kettu-x',
        'yuyu-foo',
        'kettu',
        'my-kettu-tool',
        'code-review',
      ],
      `workflow display (${lang})`,
    );
  }

  // Workflow tool ForEach keys stay raw, separate same-display entries, and update on language switch.
  const ownMcp = { kind: 'mcp', name: 'kettu' };
  const twinMcp = { kind: 'mcp', name: 'Yuyu Code' };
  const ownSkill = { kind: 'skill', name: 'kettu-artifacts' };
  const twinSkill = { kind: 'skill', name: 'yuyu-artifacts' };
  assert.notEqual(kit.workflowUsedToolKey(ownMcp, 'en'), kit.workflowUsedToolKey(twinMcp, 'en'));
  assert.notEqual(kit.workflowUsedToolKey(ownMcp, 'en'), kit.workflowUsedToolKey(ownMcp, 'zh-CN'));
  assert.doesNotMatch(kit.workflowUsedToolKey(ownMcp, 'en'), /Yuyu Code|鱼鱼 Code/);
  assert.ok(kit.workflowUsedToolKey(ownMcp, 'en').includes('kettu'));
  assert.notEqual(kit.workflowUsedToolKey(ownSkill, 'en'), kit.workflowUsedToolKey(twinSkill, 'en'));
  assert.doesNotMatch(kit.workflowUsedToolKey(ownSkill, 'en'), /yuyu-artifacts/);
  assert.ok(kit.workflowUsedToolKey(ownSkill, 'en').includes('kettu-artifacts'));
});
