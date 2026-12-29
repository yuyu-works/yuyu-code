import { matchesRoutineScopeTarget } from '../main/ets/state/RoutineProtocol.ts';
import { yuyuRoutineText } from '../main/ets/yuyu/YuyuRoutineText.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '@yuyu/kit';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';

const source = readFileSync(new URL('../main/ets/pages/RoutinePage.ets', import.meta.url), 'utf8');
const structBody = source.slice(source.indexOf('export struct RoutinePage {'));

function extractMethod(name) {
  const re = new RegExp(`  (?:private )?(?:async )?${name}\\(`);
  const match = re.exec(structBody);
  if (match === null) return null;
  let depth = 0;
  for (let i = structBody.indexOf('{', match.index); i < structBody.length; i++) {
    if (structBody[i] === '{') depth++;
    if (structBody[i] === '}' && --depth === 0) {
      return structBody.slice(match.index, i + 1);
    }
  }
  throw new Error(`unterminated method: ${name}`);
}

function createRoutinePage(initialPrompt = 'old prompt', initialName = 'Daily check') {
  const names = [
    'aboutToAppear',
    'aboutToDisappear',
    'routine',
    'hostOnline',
    'reloadAll',
    'patchRoutine',
    'setPromptBase', 'syncPrompt', 'savePrompt', 'flushPromptIfNeeded',
    'submitRename',
    'goBack',
  ];
  const methods = names.map((n) => extractMethod(n)).filter((m) => m !== null);

  const deps = {
    friendlyErrorWords, yuyuRoutineText, matchesRoutineScopeTarget,
    RoutinePromptEdit: kit.RoutinePromptEdit,
  };
  const depNames = Object.keys(deps);
  const depValues = depNames.map((k) => deps[k]);

  const clsSrc = stripTypeScriptTypes(`class Page {\n${methods.join('\n\n')}\n}`);
  const Page = new Function(...depNames, `${clsSrc}\nreturn Page;`)(...depValues);
  const page = new Page();

  let currentRoutine = {
    id: 'r1',
    hostId: 'h1',
    name: initialName,
    prompt: initialPrompt, scope: { level: 'read', web: false },
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' } },
    unseen: { failed: 0, ended: 0 },
  };
  let online = true;
  let hostEventListener = null;
  const updateCalls = [];
  let updateImpl = async (patch) => {
    if (patch.prompt !== undefined) currentRoutine = { ...currentRoutine, prompt: patch.prompt };
    if (patch.name !== undefined) currentRoutine = { ...currentRoutine, name: patch.name };
    return currentRoutine;
  };
  let refreshImpl = async () => {};

  Object.assign(page, {
    hostId: 'h1',
    routineId: 'r1',
    lang: 'en',
    promptEdited: false, promptError: '', grantRevision: 0,
    editingPrompt: '',
    promptFocused: false,
    renaming: false,
    renameInput: '',
    renameBase: '',
    draftSchedule: currentRoutine.trigger.schedule,
    refreshing: false,
    errorText: '',
    unsubEvents: null,
    alive: true,
    pendingPromptSaves: 0,
    promptSaveChain: Promise.resolve(),
    promptEdit: kit.RoutinePromptEdit ? new kit.RoutinePromptEdit('') : undefined,
    onBack: () => {},
    loadRuns: async () => {},
    store: {
      hostConnectionGeneration: () => 1,
      routineFor: () => currentRoutine,
      isHostConnected: () => online,
      markRoutineSeen: async () => {},
      onHostEvent: (fn) => {
        hostEventListener = fn;
        return () => {
          hostEventListener = null;
        };
      },
      refreshRoutines: async () => {
        await refreshImpl();
      },
      updateRoutine: async (_hId, _rId, patch) => {
        updateCalls.push(patch);
        currentRoutine = { ...currentRoutine, ...await updateImpl(patch) };
        return currentRoutine;
      },
    },
  });

  page.aboutToAppear();

  const setPromptInput = (val) => {
    page.editingPrompt = val;
    page.promptEdited = val !== page.promptBase?.prompt;
    if (page.promptEdit) page.promptEdit.text = val;
  };

  return {
    page,
    updateCalls,
    setPromptInput,
    setOnline: (v) => { online = v; },
    setUpdateImpl: (fn) => { updateImpl = fn; },
    setRefreshImpl: (fn) => { refreshImpl = fn; },
    emitRemotePrompt: (nextPrompt) => {
      currentRoutine = { ...currentRoutine, prompt: nextPrompt };
      hostEventListener?.('h1', { type: 'routine.changed', raw: {} });
    },
    emitRemoteName: (nextName) => {
      currentRoutine = { ...currentRoutine, name: nextName };
      hostEventListener?.('h1', { type: 'routine.changed', raw: {} });
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('#383 focusing prompt without editing adopts newer remote prompt on blur instead of overwriting', async () => {
  const { page, updateCalls, emitRemotePrompt } = createRoutinePage('old prompt');

  page.promptFocused = true;
  emitRemotePrompt('new prompt from desktop');
  assert.equal(page.editingPrompt, 'new prompt from desktop');

  page.promptFocused = false;
  await page.flushPromptIfNeeded();

  assert.equal(updateCalls.length, 0);
  assert.equal(page.editingPrompt, 'new prompt from desktop');
});

test('#383 failed prompt save keeps unsaved text across remote updates and retries on next leave', async () => {
  const { page, updateCalls, setPromptInput, setUpdateImpl, emitRemotePrompt } = createRoutinePage('old prompt');

  setUpdateImpl(async () => {
    throw new Error('Host response timed out');
  });

  page.promptFocused = true;
  setPromptInput('my edited prompt');
  page.promptFocused = false;
  await page.flushPromptIfNeeded();

  assert.equal(updateCalls.length, 1);
  assert.equal(page.editingPrompt, 'my edited prompt');
  assert.ok(page.promptError.length > 0);

  // Remote change or reload must not overwrite the unsaved edit.
  emitRemotePrompt('remote change');
  assert.equal(page.editingPrompt, 'my edited prompt');
  await page.reloadAll();
  assert.equal(page.editingPrompt, 'my edited prompt');

  // A newer prompt must be reconciled before the next leave can retry.
  assert.equal(await page.flushPromptIfNeeded(), false);
  assert.equal(updateCalls.length, 1);
  assert.equal(page.promptError, yuyuRoutineText('en').promptConflict);
  emitRemotePrompt('old prompt');
  setUpdateImpl(async (patch) => ({ id: 'r1', hostId: 'h1', name: 'Daily check', prompt: patch.prompt }));
  await page.flushPromptIfNeeded();
  assert.equal(updateCalls.length, 2);
  assert.deepEqual(updateCalls[1], { prompt: 'my edited prompt' });
});

test('#383 back-to-back blur and disappear sends only one routines.update', async () => {
  const gate = deferred();
  const { page, updateCalls, setPromptInput, setUpdateImpl } = createRoutinePage('old prompt');
  setUpdateImpl(async (patch) => {
    await gate.promise;
    return { id: 'r1', hostId: 'h1', name: 'Daily check', prompt: patch.prompt };
  });

  page.promptFocused = true;
  setPromptInput('edited once');
  page.promptFocused = false;

  const first = page.flushPromptIfNeeded();
  const second = page.flushPromptIfNeeded();
  gate.resolve();
  await Promise.all([first, second]);

  assert.equal(updateCalls.length, 1);
  assert.deepEqual(updateCalls[0], { prompt: 'edited once' });
});

test('#383 untouched rename modal does not overwrite a newer remote routine name', async () => {
  const { page, updateCalls, emitRemoteName } = createRoutinePage('old prompt', 'Old name');
  page.renameInput = 'Old name';
  page.renameBase = 'Old name';
  page.renaming = true;

  emitRemoteName('Renamed on desktop');
  await page.submitRename();

  assert.equal(updateCalls.length, 0);
});

test('#383 unfocused routine.changed and reloadAll advance base; blank prompt cannot overwrite remote', async () => {
  const { page, updateCalls, setPromptInput, emitRemotePrompt } = createRoutinePage('v1');

  // Unfocused remote change updates both editingPrompt and base.
  emitRemotePrompt('v2');
  assert.equal(page.editingPrompt, 'v2');

  // Focusing and blurring with another remote change still does not write back v2.
  page.promptFocused = true;
  emitRemotePrompt('v3');
  page.promptFocused = false;
  await page.flushPromptIfNeeded();
  assert.equal(updateCalls.length, 0);
  assert.equal(page.editingPrompt, 'v3');

  // A blank draft stays editable without touching the remote prompt.
  page.promptFocused = true;
  setPromptInput('   \n  ');
  page.promptFocused = false;
  assert.equal(await page.flushPromptIfNeeded(), false);
  assert.equal(updateCalls.length, 0);
  assert.equal(page.promptBase.prompt, 'v3');
  assert.equal(page.promptError, yuyuRoutineText('en').promptRequired);
});

test('#383 ScheduleEditor cron input ignores unchanged onChange callbacks', () => {
  const schedSrc = readFileSync(new URL('../main/ets/components/ScheduleEditor.ets', import.meta.url), 'utf8');
  assert.match(schedSrc, /if \(val === this\.cronExpr\) return;/);
});
