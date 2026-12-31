import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepsWorkspacePick, newSessionWorkspace, newWorktreeBase } from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const samples = JSON.parse(
  readFileSync(new URL('../../../../../src/shared/yuyu/new-session-workspace-samples.json', import.meta.url), 'utf8'),
);

test('a new session follows the project and then the computer, as on the desktop', () => {
  assert.equal(samples.places.length, 20);
  for (const { name, picked, project, computer, remembered, place, keeps } of samples.places) {
    const own = project ?? undefined;
    const global = computer ?? undefined;
    assert.equal(newSessionWorkspace(picked ?? undefined, own, global, remembered ?? undefined), place, name);
    assert.equal(keepsWorkspacePick(own, global), keeps, name);
  }
});

test('a new worktree is cut only from a commit', () => {
  assert.equal(samples.bases.length, 7);
  for (const { name, status, base } of samples.bases) {
    assert.equal(newWorktreeBase(status ?? undefined), base ?? undefined, name);
  }
});

test('the last pick is kept for each project, account and computer', () => {
  const disk = new Map();
  const { projectWorkspace, keepProjectWorkspace } = load('state/ProjectWorkspaces.ets', {
    loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
    writeAppearancePref: (key, value) => disk.set(key, value),
  });
  assert.equal(projectWorkspace('me', 'h1', '/a'), undefined);
  keepProjectWorkspace('me', 'h1', '/a', 'worktree');
  keepProjectWorkspace('me', 'h1', '/b', 'local');
  assert.equal(projectWorkspace('me', 'h1', '/a'), 'worktree');
  assert.equal(projectWorkspace('me', 'h1', '/b'), 'local');
  assert.equal(projectWorkspace('me', 'h2', '/a'), undefined);
  assert.equal(projectWorkspace('you', 'h1', '/a'), undefined);
  disk.set('project-workspaces', 'not json');
  assert.equal(projectWorkspace('me', 'h1', '/a'), undefined);
});
