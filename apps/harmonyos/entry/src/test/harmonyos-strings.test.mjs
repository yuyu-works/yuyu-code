import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  buildHarmonyStringsBaseline,
  checkHarmonyStrings,
  STRINGS,
} from '../../../../../tools/yuyu/harmonyos-strings.mjs';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const TABLE = 'entry/src/main/ets/theme/SampleStrings.ets';
const RESOURCE = 'entry/src/main/resources/base/element/string.json';

const UPSTREAM_TABLE = `interface SampleStrings {
  title: string;
  relay: string;
}

const EN: SampleStrings = {
  title: 'Kettu',
  relay: 'Kettu Relay',
};

const ZH: SampleStrings = {
  title: 'Kettu',
  relay: 'Kettu 中继',
};

export const HELP_FAQ_ITEMS = [
  {
    id: 'offline',
    questionEn: 'Why offline?',
    answerEn: 'Enable Kettu Relay.',
    questionZh: '为什么离线？',
    answerZh: '请开启 Kettu 官方中继。',
  },
];
`;

const BRANDED_TABLE = `interface SampleStrings {
  title: string;
  relay: string;
}

const EN: SampleStrings = {
  title: 'Yuyu Code',
  relay: 'Yuyu Code Relay',
};

const ZH: SampleStrings = {
  title: '鱼鱼 Code',
  relay: '鱼鱼 Code 中继',
};

export const HELP_FAQ_ITEMS = [
  {
    id: 'offline',
    questionEn: 'Why offline?',
    answerEn: 'Enable Yuyu Code Relay.',
    questionZh: '为什么离线？',
    answerZh: '请开启鱼鱼 Code 官方中继。',
  },
];
`;

const UPSTREAM_RESOURCE = `${JSON.stringify(
  { string: [{ name: 'app_name', value: 'Kettu' }] },
  null,
  2,
)}\n`;

const BRANDED_RESOURCE = `${JSON.stringify(
  { string: [{ name: 'app_name', value: 'Yuyu Code' }] },
  null,
  2,
)}\n`;

function makeFixture(t, { table = BRANDED_TABLE, resource = BRANDED_RESOURCE } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-harmonyos-strings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const write = (rel, content) => {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  write(TABLE, table);
  write(RESOURCE, resource);

  const baseline = buildHarmonyStringsBaseline({
    commit: COMMIT,
    files: [TABLE, RESOURCE],
    resources: [[RESOURCE, false]],
    readFile: (path) => (path === TABLE ? UPSTREAM_TABLE : UPSTREAM_RESOURCE),
  });

  const check = (overrides = {}) =>
    checkHarmonyStrings({
      harmonyosDir: dir,
      baseline,
      expectedCommit: COMMIT,
      tables: [TABLE],
      resources: [[RESOURCE, false]],
      upstreamFiles: [TABLE, RESOURCE],
      ownByKey: new Map(),
      harmonyOwnText: new Map(),
      ...overrides,
    });

  return { dir, write, baseline, check };
}

test('the repository HarmonyOS upstream string tables match the committed baseline', () => {
  assert.equal(STRINGS.includes('entry/src/main/ets/theme/RemoteDesktopStrings.ets'), false);
  const result = checkHarmonyStrings();
  assert.equal(result.pendingBrandCount, 0);
  assert.deepEqual(result.errors, []);
});

test('passes for branded upstream tables and declared OWN_BY_KEY / HARMONY_OWN_TEXT overrides', (t) => {
  const f = makeFixture(t);
  assert.deepEqual(f.check(), { errors: [], pendingBrandCount: 0 });

  // Adding a keyed override or whole-string override does not require touching the baseline.
  f.write(
    TABLE,
    BRANDED_TABLE
      .replace("relay: 'Yuyu Code Relay'", "relay: 'Official relay'")
      .replace("answerEn: 'Enable Yuyu Code Relay.'", "answerEn: 'Enable the official relay.'"),
  );
  const result = f.check({
    ownByKey: new Map([[`${TABLE}:en:relay`, 'Official relay']]),
    harmonyOwnText: new Map([['Enable Yuyu Code Relay.', 'Enable the official relay.']]),
  });
  assert.deepEqual(result, { errors: [], pendingBrandCount: 0 });
});

test('rejects extra keys added to upstream string tables', (t) => {
  const f = makeFixture(t, {
    table: BRANDED_TABLE.replace(
      "  relay: 'Yuyu Code Relay',\n};",
      "  relay: 'Yuyu Code Relay',\n  yuyuOnly: 'Extra',\n};",
    ),
  });
  const result = f.check();
  assert.equal(result.pendingBrandCount, 0);
  assert.ok(result.errors.some((e) => e.includes('extra key EN.yuyuOnly')));
});

test('rejects missing upstream keys', (t) => {
  const f = makeFixture(t, {
    table: BRANDED_TABLE.replace("  relay: 'Yuyu Code Relay',\n", ''),
  });
  const result = f.check();
  assert.ok(result.errors.some((e) => e.includes('missing upstream key EN.relay')));
});

test('rejects undeclared value edits in upstream tables and resources', (t) => {
  const f = makeFixture(t, {
    table: BRANDED_TABLE.replace("relay: 'Yuyu Code Relay'", "relay: 'Custom relay'"),
    resource: BRANDED_RESOURCE.replace('Yuyu Code', 'Custom Name'),
  });
  const result = f.check();
  assert.ok(result.errors.some((e) => e.includes('EN.relay differs from upstream')));
  assert.ok(result.errors.some((e) => e.includes('app_name differs from upstream')));
});

test('rejects unapplied OWN_BY_KEY overrides and stale override entries', (t) => {
  const f = makeFixture(t);
  const unapplied = f.check({
    ownByKey: new Map([[`${TABLE}:en:relay`, 'Official relay']]),
  });
  assert.equal(unapplied.pendingBrandCount, 1);
  assert.ok(unapplied.errors.some((e) => e.includes('EN.relay does not match OWN_BY_KEY')));

  const stale = f.check({
    ownByKey: new Map([[`${TABLE}:en:nonExistent`, 'Unused']]),
    harmonyOwnText: new Map([['Never matched', 'Unused']]),
  });
  assert.ok(stale.errors.some((e) => e.includes('OWN_BY_KEY entry') && e.includes('nonExistent')));
  assert.ok(stale.errors.some((e) => e.includes('HARMONY_OWN_TEXT entry')));
});

test('rejects non-string code edits in upstream tables and extra *Strings files in theme/', (t) => {
  const f = makeFixture(t, {
    table: BRANDED_TABLE.replace('interface SampleStrings', 'export interface SampleStrings'),
  });
  const edited = f.check();
  assert.ok(edited.errors.some((e) => e.includes('code outside localized string values differs')));

  f.write(TABLE, BRANDED_TABLE);
  f.write('entry/src/main/ets/theme/YuyuExtraStrings.ets', 'export const EN = {};\n');
  const extraFile = f.check();
  assert.ok(extraFile.errors.some((e) => e.includes('YuyuExtraStrings.ets: not an upstream string table')));
});

test('rejects extra keys in upstream resource JSON and baseline commit drift', (t) => {
  const f = makeFixture(t, {
    resource: `${JSON.stringify(
      {
        string: [
          { name: 'app_name', value: 'Yuyu Code' },
          { name: 'extra_key', value: 'Local only' },
        ],
      },
      null,
      2,
    )}\n`,
  });
  const result = f.check({ expectedCommit: 'fedcba9876543210fedcba9876543210fedcba98' });
  assert.ok(result.errors.some((e) => e.includes('extra key extra_key')));
  assert.ok(result.errors.some((e) => e.includes('does not match tools/yuyu/upstream-bases.json')));
});

test('RequestStrings zh copy uses 智能体 rather than 代理 for coding agents', () => {
  const text = readFileSync(new URL('../main/ets/theme/RequestStrings.ets', import.meta.url), 'utf8');
  assert.equal(text.includes('代理'), false);
});
