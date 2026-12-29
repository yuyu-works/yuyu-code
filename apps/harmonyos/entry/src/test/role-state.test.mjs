import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDraftSessionConfig, startValues } from '@yuyu/kit';
import * as edit from '../main/ets/state/RoleEditor.ts';
import * as session from '../main/ets/state/SessionRoles.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';

const role = {
  slug: 'review', ref: 'review', title: 'Review', description: '', body: 'Read',
  suggests: { agent: 'codex', model: 'LARGE', effort: 'High' }, origin: { kind: 'user' },
  needs: { skills: ['docs', 'analysis'], mcp: ['issues'] },
};

function computer() {
  return {
    calls: [], connection: 1,
    current: { roles: [role], occupiedSlugs: ['code-check', 'code-check-2'], rolesDir: '/roles' },
    generation() { return this.connection; },
    async editable() { return this.current; },
    async save(params) {
      this.calls.push(params);
      return { ...role, ...params, ref: params.slug };
    },
    async remove(slug) { this.calls.push(slug); },
  };
}

test('role edits carry hidden needs and the previous slug on rename and in place', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host, role);
  const draft = edit.roleDraft(role);
  draft.body = 'Edited';
  await editor.save(draft);
  assert.deepEqual(host.calls[0].needs, role.needs);
  assert.equal(host.calls[0].previousSlug, 'review');
  draft.title = 'Code Check!';
  await editor.save(draft);
  assert.equal(host.calls[1].slug, 'code-check-3');
  assert.equal(host.calls[1].previousSlug, 'review');
  assert.equal(edit.roleSlug('审阅', ['role']), 'role-2');
  assert.equal(edit.roleSlug('A'.repeat(70), []), 'a'.repeat(48));
});

test('plugin roles only save as a copy with their needs', async () => {
  const host = computer();
  const plugin = { ...role, origin: { kind: 'plugin', id: 'plugin' } };
  const locked = new edit.RoleEditor(host, plugin);
  await assert.rejects(locked.save(edit.roleDraft(plugin)), /read-only/);
  await assert.rejects(locked.remove(), /read-only/);
  assert.deepEqual(host.calls, []);
  const editor = new edit.RoleEditor(host);
  await editor.save(edit.roleDraft(plugin));
  assert.equal(host.calls[0].slug, 'review-2');
  assert.equal(host.calls[0].previousSlug, undefined);
  assert.deepEqual(host.calls[0].needs, role.needs);
});

test('role instructions enforce the UTF-8 byte limit before contacting the host', async () => {
  const host = computer();
  const draft = edit.roleDraft(role);
  draft.body = '🌐'.repeat(8192);
  assert.equal(edit.roleTooLarge(draft.body), false);
  draft.body += '字';
  assert.equal(edit.roleTooLarge(draft.body), true);
  await assert.rejects(new edit.RoleEditor(host, role).save(draft), /Invalid/);
  assert.deepEqual(host.calls, []);
});

test('role overwrite checks the version shown even after confirmation and preserves unseen changes', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host, role);
  const draft = edit.roleDraft(role);
  draft.body = 'Mine';
  host.current.roles = [{ ...role, body: 'Other' }];
  assert.equal(await editor.save(draft), null);
  assert.equal(editor.latest.body, 'Other');
  host.current.roles = [{ ...role, body: 'Other', needs: { skills: ['new'], mcp: [] } }];
  assert.equal(await editor.save(draft, true), null);
  assert.deepEqual(host.calls, []);
  assert.equal((await editor.save(draft, true)).body, 'Mine');
  assert.deepEqual(host.calls[0].needs.skills, ['new']);
  assert.equal(host.calls.length, 1);
});

test('role deletion and a missing file cannot silently replace the original', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host, role);
  host.current.roles = [];
  assert.equal(await editor.save(edit.roleDraft(role)), null);
  assert.equal(editor.latest, null);
  assert.deepEqual(host.calls, []);
  host.current.roles = [{ ...role, body: 'Other' }];
  assert.equal(await editor.remove(), false);
  assert.deepEqual(host.calls, []);
});

test('role preflight interrupted by a reconnect never writes or mutates the draft', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host, role);
  const draft = edit.roleDraft(role);
  draft.body = 'Still mine';
  const save = editor.save(draft);
  host.connection++;
  await assert.rejects(save, /offline/);
  assert.deepEqual(host.calls, []);
  assert.equal(draft.body, 'Still mine');
});

test('a role created before losing the response is not duplicated on manual retry', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host);
  const draft = edit.roleDraft(role);
  host.save = async params => {
    host.calls.push(params);
    host.current.roles.push({ ...role, ...params, ref: params.slug });
    throw new Error('offline');
  };
  await assert.rejects(editor.save(draft), /offline/);
  assert.equal((await editor.save(draft)).slug, 'review-2');
  assert.equal(host.calls.length, 1);
});

function renameAfter(error) {
  const host = computer();
  const editor = new edit.RoleEditor(host, role);
  const draft = { ...edit.roleDraft(role), title: 'Reader' };
  const save = host.save.bind(host);
  host.save = async params => {
    const target = await save(params);
    host.current.roles.push(target);
    host.save = save;
    throw error;
  };
  return { host, editor, draft };
}

test('a rejected rename never claims an identical role created elsewhere, even if the original disappears', async () => {
  for (const removed of [false, true]) {
    const { host, editor, draft } = renameAfter(new HostCallError('invalid_params', 'Rejected'));
    await assert.rejects(editor.save(draft), /Rejected/);
    if (removed) host.current.roles.shift();
    draft.body = 'More edits';
    assert.equal(await editor.save(draft), null);
    assert.equal(host.calls.length, 1);
    assert.equal(host.current.roles.at(-1).body, 'Read');
  }
});

test('an unreadable rename reply keeps the original attempt for the next check', async () => {
  const client = new HostSessions('one', 'Mac', async () => {}, () => {});
  const request = client.wire.request('roles.save');
  const reply = client.call(request).catch(error => error);
  client.receive({ type: 'error', id: request.id, error: null });
  const { host, editor, draft } = renameAfter(await reply);
  await assert.rejects(editor.save(draft));
  host.current.roles.shift();
  assert.equal((await editor.save(draft))?.slug, 'reader');
  assert.equal(host.calls.length, 1);
});

test('an unconfirmed rename with both names present asks before choosing a free filename', async () => {
  const { host, editor, draft } = renameAfter(new Error('offline'));
  await assert.rejects(editor.save(draft), /offline/);
  assert.equal(await editor.save(draft), null);
  assert.equal(host.calls.length, 1);
  assert.equal((await editor.save(draft, true)).slug, 'reader-2');
  assert.equal(host.calls[1].previousSlug, 'review');
});

test('an unconfirmed rename needs the old filename to be gone, including unreadable files', async () => {
  const { host, editor, draft } = renameAfter(new Error('Request timed out'));
  await assert.rejects(editor.save(draft), /timed out/);
  host.current.roles.shift();
  host.current.occupiedSlugs.push('review');
  assert.equal(await editor.save(draft), null);
  assert.equal(host.calls.length, 1);
});

test('an unconfirmed rename with the old name gone does not write twice', async () => {
  const { host, editor, draft } = renameAfter(new Error('Request cancelled'));
  await assert.rejects(editor.save(draft), /cancelled/);
  host.current.roles.shift();
  assert.equal((await editor.save(draft))?.slug, 'reader');
  assert.equal(host.calls.length, 1);
});

test('role agent honors an exact id before the first matching harness', () => {
  assert.equal(session.roleAgent('codex', ['codex~one', 'codex']), 'codex');
  assert.equal(session.roleAgent('codex', ['pi', 'codex~one', 'codex~two']), 'codex~one');
  assert.equal(session.roleAgent('codex', ['pi']), undefined);
});

test('role selection is scoped to a computer and to the original source', () => {
  const selected = session.chooseSessionRole('one', role);
  assert.equal(session.currentSessionRole(selected, 'two', [role]), null);
  assert.equal(session.currentSessionRole(selected, 'one', []), null);
  assert.equal(session.currentSessionRole(selected, 'one', [{ ...role, origin: { kind: 'plugin' } }]), null);
  assert.equal(session.currentSessionRole(selected, 'one', [role]).role.ref, 'review');
});

const model = { id: 'm', category: 'model', value: 'm1', choices: [
  { name: 'Small', value: 'm1' }, { name: 'Large', value: 'm2' },
] };
const effort = { id: 'e', category: 'thought_level', value: 'low', choices: [
  { name: 'Low', value: 'low' }, { name: 'High', value: 'hi' },
] };
const options = picks => resolveDraftSessionConfig([], [model], picks, { m2: effort });

test('role options apply by id or name with the effort for the suggested model', () => {
  const selected = session.chooseSessionRole('one', role);
  const picks = new Map();
  assert.deepEqual(session.roleConfig(selected, picks, () => [], true), []);
  const actual = session.roleConfig(selected, picks, options, true);
  assert.deepEqual(startValues(actual, picks), { m: 'm2', e: 'hi' });
  assert.equal(picks.size, 0);
  assert.deepEqual(startValues(session.roleConfig(selected, picks, options, false), picks), { m: 'm1' });
  const wrong = session.chooseSessionRole('one', { ...role, suggests: { model: 'larg' } });
  assert.deepEqual(startValues(session.roleConfig(wrong, picks, options, true), picks), { m: 'm1' });
});

test('late role suggestions cannot replace a manual model or effort', () => {
  const selected = session.chooseSessionRole('one', role);
  const picks = new Map([['m', 'm1']]);
  assert.equal(session.roleConfig(selected, picks, options, true)[0].value, 'm1');
  const changed = session.withManualOption(selected, 'model');
  assert.equal(session.roleConfig(changed, new Map(), options, true)[0].value, 'm1');
  const explicit = new Map([['e', 'low']]);
  assert.equal(session.roleConfig(selected, explicit, options, true)[1].value, 'low');
});

test('role retries recognize the file after host whitespace normalization', async () => {
  const host = computer();
  const editor = new edit.RoleEditor(host);
  const draft = edit.roleDraft(role);
  draft.title = '  Code   reader ';
  draft.body = 'One\r\nTwo\r\n';
  draft.suggests.model = ' Large ';
  host.save = async params => {
    host.calls.push(params);
    host.current.roles.push({
      ...role, ...params, ref: params.slug, title: 'Code reader', body: 'One\nTwo',
      suggests: { ...params.suggests, model: 'Large' },
    });
    throw new Error('offline');
  };
  await assert.rejects(editor.save(draft), /offline/);
  assert.equal(draft.body, 'One\r\nTwo\r\n');
  assert.equal((await editor.save(draft)).slug, 'code-reader');
  assert.equal(host.calls.length, 1);
});

test('sessionRoleRef qualifies unqualified roles and currentSessionRole tracks ref changes across conflicts', () => {
  const barePlugin = {
    ref: 'inspect',
    title: 'Inspect',
    description: '',
    suggests: {},
    origin: { kind: 'plugin', id: 'p1', name: 'kit', title: 'Kit' },
  };
  const qualifiedPlugin = { ...barePlugin, ref: 'kit:inspect' };
  const personal = { ref: 'user:inspect', title: 'Personal', description: '', suggests: {}, origin: { kind: 'user' } };
  const otherPlugin = {
    ref: 'other:inspect',
    title: 'Other',
    description: '',
    suggests: {},
    origin: { kind: 'plugin', id: 'p2', name: 'other', title: 'Other' },
  };

  assert.equal(session.sessionRoleRef(barePlugin), 'kit:inspect');
  assert.equal(session.sessionRoleRef(qualifiedPlugin), 'kit:inspect');
  assert.equal(session.sessionRoleRef(role), 'user:review');
  assert.equal(session.sessionRoleRef(personal), 'user:inspect');

  const selected = session.chooseSessionRole('one', barePlugin);
  const kept = session.currentSessionRole(selected, 'one', [personal, otherPlugin, qualifiedPlugin]);
  assert.equal(kept?.role.ref, 'kit:inspect');
  assert.equal(kept?.role.origin.id, 'p1');
  assert.equal(session.currentSessionRole(selected, 'one', [personal, otherPlugin]), null);
  const backToBare = session.currentSessionRole(kept, 'one', [barePlugin]);
  assert.equal(backToBare?.role.ref, 'inspect');
});
