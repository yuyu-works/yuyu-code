// ArkUI V1 @Builder methods with by-value BotView parameters freeze the initial snapshot and
// never re-render when store.bots updates remotely (e.g. Bot paused/resumed on the computer).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

test('BotChatPage builders read live bot state from store instead of a by-value BotView parameter', () => {
  const src = read('pages/BotChatPage.ets');
  for (const name of ['NavBar', 'StatusBanners', 'BlankChatView', 'FirstComposer']) {
    const match = src.match(new RegExp(`@Builder\\s+private\\s+${name}\\(([^)]*)\\)`));
    assert.ok(match, `${name} @Builder should exist in BotChatPage.ets`);
    assert.equal(match[1].trim(), '', `${name} must not take a by-value BotView parameter (got "${match[1]}")`);
  }
});

test('BotPage BottomGlassBar builder reads live bot state from store instead of a by-value BotView parameter', () => {
  const src = read('pages/BotPage.ets');
  const match = src.match(/@Builder\s+private\s+BottomGlassBar\(([^)]*)\)/);
  assert.ok(match, 'BottomGlassBar @Builder should exist in BotPage.ets');
  assert.equal(match[1].trim(), '', `BottomGlassBar must not take a by-value BotView parameter (got "${match[1]}")`);
});
