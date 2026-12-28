import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';

const source = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const text = source('pages/HostGeneralSettingsPage.ets');
const strings = source('theme/HostAdminStrings.ets');

/** The text from `start` to the brace that closes the first one opened after it. */
function block(from) {
  let depth = 0;
  for (let i = text.indexOf('{', from); i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  throw new Error('the method does not end');
}

/** The words of a key in English and Chinese. */
function words(key) {
  const found = [...strings.matchAll(new RegExp(`^  ${key}: (['"])(.*)\\1,$`, 'gm'))].map((match) => match[2]);
  assert.equal(found.length, 2, key);
  return found;
}

/** The page's own saving, over a computer that answers with `refuse`. */
function page(refuse = () => undefined) {
  const names = ['problemText', 'shellEdited', 'worktreeEdited', 'currentPath', 'syncPaths', 'pathConflict', 'canSavePaths', 'saveTextFields'];
  const methods = names.map((name) => new RegExp(`private (async )?${name}\\(`).exec(text))
    .filter((match) => match !== null).map((match) => block(match.index));
  const copy = new Proxy({}, { get: (_, key) => words(key)[0] });
  const toasts = [];
  const sent = [];
  const made = new Function('hostAdminStrings', 'showAppToast', 'friendlyErrorWords',
    `${stripTypeScriptTypes(`${block(text.indexOf('function pathDiffers('))} class Page { ${methods.join('\n')} }`)}\nreturn new Page();`,
  )(() => copy, (message) => toasts.push(message), friendlyErrorWords);
  const settings = { terminal: { shellPath: '' }, git: { worktreeRoot: '' } };
  const answer = async (key, value) => {
    sent.push([key, value]);
    const reason = refuse(key, value);
    if (reason !== undefined) throw new Error(reason);
    if (key === 'shell') settings.terminal.shellPath = value;
    else settings.git.worktreeRoot = value;
  };
  return Object.assign(made, {
    toasts, sent, saving: false, strings: { language: 'en' }, hostId: 'h1',
    shellProblem: '', worktreeProblem: '', shellPathDraft: '', worktreeDirDraft: '',
    settings: () => settings, fresh: true, shellBase: '', worktreeBase: '',
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
    store: {
      hostOnline: () => true, refreshHostSettings: async () => true,
      setHostShellPath: (_id, path) => answer('shell', path),
      updateHostSettingsPatch: (_id, patch) => answer('folder', patch.git.worktreeRoot),
    },
  });
}

test('saving says that it is saved', async () => {
  const general = page();
  general.shellPathDraft = ' /bin/zsh ';
  general.worktreeDirDraft = '/work/trees';
  await general.saveTextFields();
  assert.deepEqual(general.sent, [['shell', '/bin/zsh'], ['folder', '/work/trees']]);
  assert.deepEqual(general.toasts, ['Saved']);
  assert.deepEqual([general.shellProblem, general.worktreeProblem, general.saving], ['', '', false]);
});

test('a refused field says why and does not hold back the other one', async () => {
  const general = page((key) => key === 'shell' ? '/bin:/usr/bin is not a program.' : undefined);
  general.shellPathDraft = '/bin:/usr/bin';
  general.worktreeDirDraft = '/work/trees';
  await general.saveTextFields();
  assert.deepEqual(general.sent.map(([key]) => key), ['shell', 'folder']);
  assert.deepEqual(general.toasts, ['Worktree folder saved. Shell not saved.']);
  assert.equal(general.shellProblem, '/bin:/usr/bin is not a program.');
  assert.equal(general.worktreeProblem, '');
  assert.equal(general.shellPathDraft, '/bin:/usr/bin');

  general.shellPathDraft = '/bin/zsh';
  general.store.setHostShellPath = async (_id, path) => { general.settings().terminal.shellPath = path; };
  await general.saveTextFields();
  assert.deepEqual([general.shellProblem, general.toasts.at(-1)], ['', 'Saved']);
});

test('a refusal without a reason, or with the computer away, still says something', async () => {
  for (const [reason, said] of [['', words('generalRefused')[0]], ['offline', words('hostOfflineNotice')[0]]]) {
    const general = page(() => reason);
    general.worktreeDirDraft = '/work/trees';
    await general.saveTextFields();
    assert.equal(general.worktreeProblem, said);
    assert.deepEqual(general.toasts, ['Not saved: Worktree folder']);
  }
});

test('the examples are values the computer takes', () => {
  for (const hint of words('generalShellHint')) assert.match(hint, /\/bin\/zsh/);
  for (const hint of words('generalWorktreeHint')) assert.match(hint, /\/Users\/me\/worktrees/);
});
