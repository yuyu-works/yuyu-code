import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('#337-4 & #343-1: friendlyErrorWords maps raw link/host tokens to localized EN/ZH sentences', async () => {
  const mod = await import('../main/ets/state/ErrorWords.ts');
  const { friendlyErrorWords } = mod;

  const rawTokens = [
    'offline',
    'Host is offline',
    'host_offline',
    'unreachable',
    'host_restarted',
    'timeout',
    'Request timed out',
    'unavailable',
    'invalid_message',
    'unknown_method',
    'method_not_found',
    'unauthorized',
    'cancelled',
  ];

  for (const token of rawTokens) {
    const en = friendlyErrorWords(new Error(token), 'en');
    const zh = friendlyErrorWords(new Error(token), 'zh-CN');
    assert.ok(en.length > 20, `EN sentence too short for ${token}: ${en}`);
    assert.ok(zh.length > 8, `ZH sentence too short for ${token}: ${zh}`);
    assert.notEqual(en.toLowerCase(), token.toLowerCase(), `EN returned raw token ${token}`);
    assert.ok(!en.includes('_'), `EN contains raw underscore token for ${token}: ${en}`);
    assert.ok(!zh.includes('_'), `ZH contains raw underscore token for ${token}: ${zh}`);
    assert.ok(/[\u4e00-\u9fff]/.test(zh), `ZH not localized for ${token}: ${zh}`);
  }

  // Bare token in message or empty message with code translates via code.
  const codedToken = Object.assign(new Error('timeout'), { code: 'timeout' });
  assert.match(friendlyErrorWords(codedToken, 'en'), /try again/i);
  assert.match(friendlyErrorWords(codedToken, 'zh-CN'), /重试/);

  const codedEmpty = Object.assign(new Error(''), { code: 'unavailable' });
  assert.match(friendlyErrorWords(codedEmpty, 'en'), /temporarily unavailable/i);
  assert.match(friendlyErrorWords(codedEmpty, 'zh-CN'), /暂时无法处理/);

  const codedPlaceholder = Object.assign(new Error('Host request failed'), { code: 'forbidden' });
  assert.match(friendlyErrorWords(codedPlaceholder, 'en'), /not allow/i);
  assert.match(friendlyErrorWords(codedPlaceholder, 'zh-CN'), /拒绝/);

  // Offline specifically states the computer is not connected.
  assert.match(friendlyErrorWords('offline', 'en'), /not connected/i);
  assert.match(friendlyErrorWords('Host is offline', 'zh-CN'), /未连接/);

  // Non-retryable version error translates even with developer English "Unknown method ...".
  assert.match(friendlyErrorWords('unknown_method', 'en'), /update|won.t help|will not help/i);
  assert.match(friendlyErrorWords('unknown_method', 'zh-CN'), /更新|重试无效/);
  const codedUnknown = Object.assign(new Error('Unknown method "sessions.foo"'), { code: 'unknown_method' });
  assert.match(friendlyErrorWords(codedUnknown, 'en'), /newer version of Yuyu Code/i);
  assert.match(friendlyErrorWords(codedUnknown, 'zh-CN'), /版本过旧/);

  // Human-readable server errors pass through untouched.
  assert.equal(friendlyErrorWords(new Error('Folder does not exist'), 'en'), 'Folder does not exist');
  assert.equal(friendlyErrorWords('目录不存在', 'zh-CN'), '目录不存在');

  // Empty error uses fallback or default sentence.
  assert.equal(friendlyErrorWords('', 'en', 'Custom fallback.'), 'Custom fallback.');
  assert.match(friendlyErrorWords('', 'zh-CN'), /重试/);
});

test('#343-1 follow-up: coded host errors keep specific readable reasons instead of overwriting by code', async () => {
  const { friendlyErrorWords } = await import('../main/ets/state/ErrorWords.ts');

  const ghMissingEn = Object.assign(
    new Error('GitHub CLI (gh) is not installed on this computer.'),
    { code: 'unavailable' },
  );
  const ghMissingZh = Object.assign(
    new Error('这台电脑上未安装 GitHub CLI（gh）。'),
    { code: 'unavailable' },
  );
  assert.equal(friendlyErrorWords(ghMissingEn, 'en'), 'GitHub CLI (gh) is not installed on this computer.');
  assert.equal(friendlyErrorWords(ghMissingZh, 'zh-CN'), '这台电脑上未安装 GitHub CLI（gh）。');

  const signInEn = Object.assign(
    new Error('Sign in to Claude Code on this computer first.'),
    { code: 'forbidden' },
  );
  const signInZh = Object.assign(
    new Error('请先在这台电脑上登录 Claude Code。'),
    { code: 'forbidden' },
  );
  assert.equal(friendlyErrorWords(signInEn, 'en'), 'Sign in to Claude Code on this computer first.');
  assert.equal(friendlyErrorWords(signInZh, 'zh-CN'), '请先在这台电脑上登录 Claude Code。');

  const botGroup = Object.assign(new Error('Save the group first.'), { code: 'unavailable' });
  assert.equal(friendlyErrorWords(botGroup, 'en'), 'Save the group first.');

  const linkRestricted = Object.assign(new Error('This link points outside the project.'), { code: 'forbidden' });
  assert.equal(friendlyErrorWords(linkRestricted, 'en'), 'This link points outside the project.');
});

test('#343-1 follow-up: colon prefix matching preserves paths and only matches link tokens without spaces', async () => {
  const { friendlyErrorWords } = await import('../main/ets/state/ErrorWords.ts');

  // "Permission denied: /a/b" keeps the path (and also when paired with code: forbidden).
  assert.equal(friendlyErrorWords('Permission denied: /a/b', 'en'), 'Permission denied: /a/b');
  assert.equal(friendlyErrorWords('Permission denied: /a/b', 'zh-CN'), 'Permission denied: /a/b');
  const codedFs = Object.assign(new Error('Permission denied: /a/b'), { code: 'forbidden' });
  assert.equal(friendlyErrorWords(codedFs, 'en'), 'Permission denied: /a/b');
  assert.equal(friendlyErrorWords(codedFs, 'zh-CN'), 'Permission denied: /a/b');

  // Connection-token prefixes without spaces still translate cleanly.
  assert.match(friendlyErrorWords('timeout: 15000ms', 'en'), /took too long/i);
  assert.match(friendlyErrorWords('timeout: 15000ms', 'zh-CN'), /长时间没有回应/);
  assert.match(friendlyErrorWords('host_restarted: reconnect', 'en'), /connection to this computer broke/i);
  assert.match(friendlyErrorWords('host_restarted: reconnect', 'zh-CN'), /连接中断/);
  assert.match(friendlyErrorWords('offline: relay closed', 'en'), /not connected/i);
  assert.match(friendlyErrorWords('offline: relay closed', 'zh-CN'), /未连接/);
});

test('#343-1 follow-up: friendlyToastErrorWords leaves normal/status toasts untouched and only translates internal tokens', async () => {
  const { friendlyToastErrorWords } = await import('../main/ets/state/ErrorWords.ts');

  for (const statusWord of ['Cancelled', 'Closed', 'Offline', 'Not supported', 'Disconnected', 'Saved', 'Permission denied: /a/b']) {
    assert.equal(friendlyToastErrorWords(statusWord, 'en'), statusWord);
    assert.equal(friendlyToastErrorWords(statusWord, 'zh-CN'), statusWord);
  }

  assert.match(friendlyToastErrorWords('host_restarted', 'en'), /connection to this computer broke/i);
  assert.match(friendlyToastErrorWords('host_restarted', 'zh-CN'), /连接中断/);
  assert.match(friendlyToastErrorWords('timeout', 'en'), /took too long/i);
  assert.match(friendlyToastErrorWords('timeout: 15000ms', 'zh-CN'), /长时间没有回应/);
  assert.match(friendlyToastErrorWords('offline', 'en'), /not connected/i);
  assert.match(friendlyToastErrorWords('Host is offline', 'zh-CN'), /未连接/);
  assert.match(friendlyToastErrorWords('Unknown method "x"', 'zh-CN'), /版本过旧/);
});

test('#343-1 follow-up: remote-service and Cloudflare errors name the right endpoint instead of this computer', async () => {
  const { friendlyServiceErrorWords, cloudflareFailureWords } = await import('../main/ets/state/ErrorWords.ts');

  // SSH server probe errors
  assert.equal(friendlyServiceErrorWords('Connection timed out.', 'en', 'ssh'), 'Connection timed out.');
  assert.equal(friendlyServiceErrorWords('Permission denied.', 'zh-CN', 'ssh'), 'Permission denied.');
  assert.match(friendlyServiceErrorWords('timeout', 'zh-CN', 'ssh'), /SSH 服务器/);
  assert.ok(!friendlyServiceErrorWords('timeout', 'zh-CN', 'ssh').includes('这台电脑'));
  assert.match(friendlyServiceErrorWords('unreachable', 'en', 'ssh'), /SSH server/i);
  assert.ok(!friendlyServiceErrorWords('unreachable', 'en', 'ssh').includes('this computer'));
  assert.match(friendlyServiceErrorWords('unauthorized', 'zh-CN', 'ssh'), /SSH 服务器/);

  // MCP server errors
  const mcpReason = Object.assign(new Error('The file changed. Review it again.'), { code: 'unavailable' });
  assert.equal(friendlyServiceErrorWords(mcpReason, 'en', 'mcp'), 'The file changed. Review it again.');
  assert.match(friendlyServiceErrorWords('timeout', 'zh-CN', 'mcp'), /服务器没有回应/);
  assert.ok(!friendlyServiceErrorWords('timeout', 'zh-CN', 'mcp').includes('这台电脑'));
  assert.match(friendlyServiceErrorWords('unauthorized', 'en', 'mcp'), /server rejected/i);
  assert.ok(!friendlyServiceErrorWords('unauthorized', 'en', 'mcp').includes('this computer'));
  // Host-link failure on an MCP action still names the computer.
  assert.match(friendlyServiceErrorWords('host_restarted', 'zh-CN', 'mcp'), /这台电脑/);
  assert.match(friendlyServiceErrorWords('Host is offline', 'en', 'mcp'), /This computer is not connected/);

  // Model provider errors
  assert.equal(friendlyServiceErrorWords('No API key is stored for Acme', 'en', 'provider'), 'No API key is stored for Acme');
  assert.match(friendlyServiceErrorWords('timeout', 'zh-CN', 'provider'), /供应商没有回应/);
  assert.ok(!friendlyServiceErrorWords('timeout', 'zh-CN', 'provider').includes('这台电脑'));
  assert.match(friendlyServiceErrorWords('unauthorized', 'en', 'provider'), /provider rejected/i);
  assert.ok(!friendlyServiceErrorWords('unauthorized', 'en', 'provider').includes('this computer'));

  // Cloudflare sharing failures
  assert.equal(
    cloudflareFailureWords('The account has no workers.dev subdomain.', 'no_subdomain', 'en'),
    'The account has no workers.dev subdomain.',
  );
  assert.match(cloudflareFailureWords(undefined, 'unavailable', 'zh-CN'), /Cloudflare/);
  assert.ok(!cloudflareFailureWords(undefined, 'unavailable', 'zh-CN').includes('这台电脑'));
  assert.match(cloudflareFailureWords(undefined, 'invalid_token', 'en'), /Cloudflare API token/i);
  assert.match(cloudflareFailureWords(undefined, 'network', 'zh-CN'), /Cloudflare/);
});

test('#343-7: formatCount chooses singular and plural templates cleanly', async () => {
  const mod = await import('../main/ets/state/CountWords.ts');
  const { formatCount } = mod;

  assert.equal(formatCount(1, '{n} needs you', '{n} need you'), '1 needs you');
  assert.equal(formatCount(7, '{n} needs you', '{n} need you'), '7 need you');
  assert.equal(formatCount(0, '{n} needs you', '{n} need you'), '0 need you');

  assert.equal(
    formatCount(
      1,
      '1 item changed on two computers at once. Resolve it on the computer.',
      '{n} items changed on two computers at once. Resolve them on the computer.',
    ),
    '1 item changed on two computers at once. Resolve it on the computer.',
  );
  assert.equal(
    formatCount(
      3,
      '1 item changed on two computers at once. Resolve it on the computer.',
      '{n} items changed on two computers at once. Resolve them on the computer.',
    ),
    '3 items changed on two computers at once. Resolve them on the computer.',
  );

  assert.equal(formatCount(1, '{count} needs you', '{count} need you'), '1 needs you');
  assert.equal(formatCount(4, '{count} needs you', '{count} need you'), '4 need you');
  assert.equal(formatCount(1, '%d needs you', '%d need you'), '1 needs you');
  assert.equal(formatCount(7, '%d needs you', '%d need you'), '7 need you');
});

test('#343-7: theme string files have no awkward (s) templates', () => {
  for (const rel of [
    'entry/src/main/ets/theme/ProvidersThemesStrings.ets',
    'entry/src/main/ets/theme/RequestStrings.ets',
  ]) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!src.includes('(s)'), `${rel} still contains "(s)"`);
  }
});

test('friendlyErrorWords, friendlyServiceErrorWords and friendlyToastErrorWords never leak Host request failed', async () => {
  const { friendlyErrorWords, friendlyServiceErrorWords, friendlyToastErrorWords } =
    await import('../main/ets/state/ErrorWords.ts');
  const { HostCallError } = await import('../main/ets/state/HostSessions.ts');
  const { setShownLanguage } = await import('../../../yuyu_kit/src/main/ets/index.ts');

  setShownLanguage('en');
  const internal = new HostCallError('internal', 'Host request failed');
  const zhInternal = friendlyErrorWords(internal, 'zh-CN');
  assert.match(zhInternal, /[\u4e00-\u9fff]/);
  assert.ok(!zhInternal.includes('Host request failed'), zhInternal);

  const customPlaceholder = Object.assign(new Error('Host request failed'), { code: 'custom_unmapped' });
  assert.equal(friendlyErrorWords(customPlaceholder, 'zh-CN', '自定义兜底'), '自定义兜底');
  assert.match(friendlyErrorWords(customPlaceholder, 'zh-CN'), /[\u4e00-\u9fff]/);
  assert.equal(friendlyServiceErrorWords(customPlaceholder, 'zh-CN', 'ssh', '服务兜底'), '服务兜底');

  const sshTimeout = new HostCallError('timeout', '');
  const zhSsh = friendlyServiceErrorWords(sshTimeout, 'zh-CN', 'ssh');
  assert.match(zhSsh, /SSH 服务器/);
  assert.ok(!zhSsh.includes('This computer'), zhSsh);

  const zhToast = friendlyToastErrorWords('Host request failed', 'zh-CN');
  assert.match(zhToast, /[\u4e00-\u9fff]/);
  assert.ok(!zhToast.includes('Host request failed'), zhToast);
});
