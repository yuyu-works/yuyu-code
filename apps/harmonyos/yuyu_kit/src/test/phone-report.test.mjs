import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import * as kit from '../main/ets/index.ts';

const owner = { scope: 'server-a', generation: 3 };
const now = 1_740_000_000_000;

test('report text removes credentials before truncation and preserves ordinary prose', () => {
  const lines = [
    '  Screen froze. 界面卡住。',
    'Authorization: Bearer probeOne',
    'https://alice:probeTwo@server.test/?key=probeThree',
    '{"refreshToken":"probeFour"}',
    '配对码：probeFive',
    'yuyu://pair/probeSix',
    'first.user@company.test',
    'sk-proj-probeSeven',
    'Cookie: session=probeEight',
    '-----BEGIN PRIVATE KEY-----', 'probeNine', '-----END PRIVATE KEY-----',
    'token=probeTen',
    'api_key: probeEleven',
    '密码：probeTwelve',
    'Bearer probeThirteen',
    'ycr_probeFourteen',
    '  Done.  ',
  ];
  const result = kit.safeReportText(lines.join('\n'));
  assert.doesNotMatch(result, /probe|alice|company.test/i);
  assert.match(result, /^Screen froze. 界面卡住。/);
  assert.match(result, /Done\.$/);
  assert.throws(() => kit.makePhoneReport('   ', '', []), /invalid_request/);
  assert.throws(() => kit.makePhoneReport('界'.repeat(10001), '', []), /report_too_large/);
});

test('report previews and archives mask paths next to Chinese text and direct host endpoints', () => {
  const lines = ['无法打开「/Volumes/Work/Plan.pdf」', '保存到/Volumes/Work/notes.txt', '保存在D:\\Work\\notes.txt',
    'direct laptop 51760'];
  const ordinary = ['打开/关闭面板', '中文/英文/日文', 'A direct connection works'];
  const text = [...ordinary, ...lines].join('\n');
  const report = kit.makePhoneReport(text, '', []);
  assert.equal(report.description, ordinary.join('\n') + '\n[redacted]'.repeat(lines.length));
  assert.doesNotMatch(Buffer.from(report.bytes).toString(), /Work|laptop|51760/);
});

test('ordinary English words and counts stay readable in report text', () => {
  const lines = [
    'My screen turns black after the update',
    'It keeps reconnecting every few seconds',
    'Messages appear twice after a restart',
    'The keyboard covers the text area',
    're-render takes seconds',
    'Scroll up and the header stays',
    'After an upgrade the theme resets',
    'after 3 resets the page freezes',
    'Tap 2 menus then back',
    'app crash',
    'the menus',
    'Wait here',
    'Tap 2 tabs',
  ];
  assert.deepEqual(lines.map(kit.safeReportText), lines);
  assert.equal(kit.safeReportText(lines.join('\n')), lines.join('\n'));
});

test('split pairing codes stay out of the phone preview, log and ZIP', () => {
  for (const code of ['ABC2-\nDEF3', 'ABC2\nDEF3', 'abc2 \r\n — def3', 'ABC2 DEF3', 'ABC2DEF3',
    'ABCD-\nEFGH', 'abcd-efgh', 'ABCDEFGH', 'ABCD EFGH', 'ABCD\nEFGH', 'ABC2\u2011DEF3',
    'ABC2-DEF3, ABC2-\nDEF3']) {
    const text = 'Screen froze.\nTest ' + code + '!\nDone.';
    const report = kit.makePhoneReport(text, text, []);
    for (const value of [report.description, report.log, Buffer.from(report.bytes).toString()]) {
      assert.doesNotMatch(value, /ABC2|DEF3|ABCD|EFGH/i);
      assert.match(value, /Screen froze\./);
      assert.match(value, /Done\./);
    }
  }
  assert.equal(kit.safeReportText('abcdefgh'), '[redacted]');
});

test('diagnostics keep only bounded app events for this instance, sign-in and time window', () => {
  const log = new kit.PhoneReportLog();
  for (let i = 0; i < 300; i++) log.record(owner, 'connected', now - 1000 - i);
  assert.ok(log.text(owner, { kind: 'hour' }, now).split('\n').length <= 128);
  log.record(owner, 'disconnected', now - 10);
  log.record(owner, 'probeFromException', now - 9);
  assert.equal(log.text(owner, { kind: 'span', from: now - 10, to: now }, now),
    new Date(now - 10).toISOString() + ' connection disconnected');
  assert.equal(log.text(owner, { kind: 'hour' }, now + 3600001), '');
  assert.equal(log.text({ ...owner, scope: 'other' }, { kind: 'today' }, now), '');
  const next = { ...owner, generation: 4 };
  assert.equal(log.text(next, { kind: 'hour' }, now), '');
  log.record(next, 'connected', now);
  assert.equal(log.text(owner, { kind: 'hour' }, now), '');
  assert.doesNotMatch(log.text(next, { kind: 'twoDays' }, now), /probe|disconnected|server-a/);
});

test('the ZIP and preview use the same screened files with checked CRCs and offsets', () => {
  const photo = Uint8Array.from([255, 216, 255, 224, 0, 250, 255, 217]);
  const report = kit.makePhoneReport('Test 测试\npassword=probeText', 'token=probeLog', [photo]);
  const zip = Buffer.from(report.bytes);
  assert.doesNotMatch(zip.toString(), /probe/);
  assert.doesNotMatch(JSON.stringify(report.files), /probe/);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 3);
  let central = zip.readUInt32LE(end + 16);
  assert.equal(central + zip.readUInt32LE(end + 12), end);
  const entries = new Map();
  for (const file of report.files) {
    assert.equal(zip.readUInt32LE(central), 0x02014b50);
    const start = zip.readUInt32LE(central + 42);
    assert.equal(zip.readUInt32LE(start), 0x04034b50);
    assert.equal(zip.readUInt16LE(start + 8), 0);
    const length = zip.readUInt16LE(start + 26);
    assert.equal(zip.toString('utf8', start + 30, start + 30 + length), file.name);
    assert.equal(zip.toString('utf8', central + 46, central + 46 + length), file.name);
    const bytes = zip.subarray(start + 30 + length, start + 30 + length + file.size);
    assert.equal(crc32(bytes), zip.readUInt32LE(start + 14));
    assert.equal(crc32(bytes), zip.readUInt32LE(central + 16));
    entries.set(file.name, bytes);
    central += 46 + length;
  }
  assert.equal(central, end);
  assert.equal(entries.get('description.txt').toString(), report.description);
  assert.equal(entries.get('phone.log').toString(), report.log);
  assert.deepEqual(entries.get('screenshot-1.jpg'), Buffer.from(photo));
  assert.throws(() => kit.makePhoneReport('test', '', [photo, photo, photo, photo, photo]), /report_too_large/);
  assert.throws(() => kit.makePhoneReport('test', '', [new Uint8Array(0)]), /invalid_image/);
  const large = new Uint8Array(13 * 1024 * 1024);
  large.set([255, 216, 255]);
  large.set([255, 217], large.length - 2);
  assert.throws(() => kit.makePhoneReport('test', '', [large, large, large, large]), /report_too_large/);
});

test('standalone pairing codes, credentials split across lines and account paths are not exported', () => {
  const report = kit.makePhoneReport([
    'The window disappeared.',
    'ABC2-DEF3',
    '2BC3DEF4',
    'abc2 def3',
    'AccessKeyId: privateValue',
    'Yuyu-Session-Proof: privateValue',
    'AKIA' + 'X'.repeat(16),
    'Authorization:',
    '  privateValue',
    'client_secret =',
    '  "privateValue"',
    'accountId: other-account',
    '/Users/other-account/log.txt',
    'C:\\Users\\other-account\\Desktop\\screenshot.jpg',
    'Clicking Send again worked.',
  ].join('\n'), '', []);
  for (const value of [report.description, Buffer.from(report.bytes).toString()]) {
    assert.match(value, /The window disappeared/);
    assert.match(value, /Clicking Send again worked/);
    assert.doesNotMatch(value, /ABC2|DEF3|2BC3|privateValue|AKIA|other-account/i);
  }
});

test('phone log labels use the filter clock, local midnight and the recorded boundaries', () => {
  assert.deepEqual(kit.phoneLogBounds({ kind: 'hour' }, now), { from: now - 3600000, to: now });
  assert.deepEqual(kit.phoneLogBounds({ kind: 'today' }, now), { from: new Date(now).setHours(0, 0, 0, 0), to: now });
  assert.deepEqual(kit.phoneLogBounds({ kind: 'twoDays' }, now), { from: now - 48 * 3600000, to: now });
  assert.deepEqual(kit.phoneLogBounds({ kind: 'span', from: now - 5000, to: now + 1 }, now),
    { from: now - 5000, to: now });
  assert.equal(kit.phoneLogBounds({ kind: 'span' }, now), undefined);
});

test('report text screens network destinations and local files while preserving versions and times', () => {
  const status = '2026-12-29T05:09:17.000Z connection connected\nApp 0.1.30';
  const destinations = [
    'remote 192.0.2.1:445', 'remote [2001:db8::1]:123', 'remote fe80::f%eth0', 'remote ::1',
    'host printer.local', 'host desk.ts.net', 'host machine.lan', 'direct my.work.example 1234',
    'file /tmp/test.png', 'file ~/Desktop/log', 'file D:\\Work\\clip', 'file \\\\shared\\folder',
  ];
  const text = [status, ...destinations].join('\n');
  const report = kit.makePhoneReport(text, text, []);
  const expected = status + '\n[redacted]'.repeat(destinations.length);
  assert.equal(report.description, expected);
  assert.equal(report.log, expected);
  assert.ok(Buffer.from(report.bytes).includes(expected));
});
