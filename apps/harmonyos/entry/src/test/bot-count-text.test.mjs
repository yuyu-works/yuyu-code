import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';

test('formatBotCount chooses singular for 1 and plural for 0 and greater than 1 in English', () => {
  assert.equal(formatBotCount(0, '{n} line', '{n} lines'), '0 lines');
  assert.equal(formatBotCount(1, '{n} line', '{n} lines'), '1 line');
  assert.equal(formatBotCount(2, '{n} line', '{n} lines'), '2 lines');
  assert.equal(formatBotCount(12, '{n} line', '{n} lines'), '12 lines');

  assert.equal(formatBotCount(1, '{n} memory', '{n} memories'), '1 memory');
  assert.equal(formatBotCount(3, '{n} memory', '{n} memories'), '3 memories');

  assert.equal(
    formatBotCount(1, '{n} file · {size} · On {host}', '{n} files · {size} · On {host}')
      .replace('{size}', '1.8 KB')
      .replace('{host}', 'Mac Studio'),
    '1 file · 1.8 KB · On Mac Studio',
  );
  assert.equal(
    formatBotCount(2, '{n} file · {size} · On {host}', '{n} files · {size} · On {host}')
      .replace('{size}', '3.6 KB')
      .replace('{host}', 'Mac Studio'),
    '2 files · 3.6 KB · On Mac Studio',
  );

  assert.equal(formatBotCount(1, '{n} call turned away', '{n} calls turned away'), '1 call turned away');
  assert.equal(formatBotCount(4, '{n} call turned away', '{n} calls turned away'), '4 calls turned away');

  assert.equal(
    formatBotCount(1, '{n} active job is still finishing.', '{n} active jobs are still finishing.'),
    '1 active job is still finishing.',
  );
  assert.equal(
    formatBotCount(2, '{n} active job is still finishing.', '{n} active jobs are still finishing.'),
    '2 active jobs are still finishing.',
  );

  assert.equal(
    formatBotCount(1, 'Paused · {n} external call turned away', 'Paused · {n} external calls turned away'),
    'Paused · 1 external call turned away',
  );
  assert.equal(formatBotCount(1, 'Search {n} chat', 'Search {n} chats'), 'Search 1 chat');
  assert.equal(formatBotCount(1, '+{n} retry', '+{n} retries'), '+1 retry');
  assert.equal(formatBotCount(1, 'Removed {n} temp item', 'Removed {n} temp items'), 'Removed 1 temp item');
  assert.equal(formatBotCount(1, '{n} file', '{n} files'), '1 file');
  assert.equal(formatBotCount(2, '{n} file', '{n} files'), '2 files');

  assert.equal(formatBotCount(1, '{n} chat', '{n} chats'), '1 chat');
  assert.equal(formatBotCount(2, '{n} chat', '{n} chats'), '2 chats');
});

test('formatBotCount keeps Chinese count strings unchanged for 0, 1, and many', () => {
  assert.equal(formatBotCount(0, '{n} 行', '{n} 行'), '0 行');
  assert.equal(formatBotCount(1, '{n} 行', '{n} 行'), '1 行');
  assert.equal(formatBotCount(5, '{n} 行', '{n} 行'), '5 行');
  assert.equal(formatBotCount(1, '{n} 条记忆', '{n} 条记忆'), '1 条记忆');
  assert.equal(
    formatBotCount(1, '{n} 个文件 · {size} · 位于 {host}', '{n} 个文件 · {size} · 位于 {host}')
      .replace('{size}', '1.8 KB')
      .replace('{host}', 'Mac Studio'),
    '1 个文件 · 1.8 KB · 位于 Mac Studio',
  );
  assert.equal(formatBotCount(1, '{n} 个文件', '{n} 个文件'), '1 个文件');
  assert.equal(formatBotCount(1, '已拦截 {n} 次外部调用', '已拦截 {n} 次外部调用'), '已拦截 1 次外部调用');
});
