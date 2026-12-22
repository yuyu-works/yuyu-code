// A project's own picture shows as its icon, and changing the project never sends or drops the picture.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { validateProjectIcon as hostValidates } from '../../../../../src/shared/project-icon.ts';
import { all, load, open, textOn } from './ets-page.mjs';

const FILE = 'a1b2c3d4e5f60718.png';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const SVG = 'data:image/svg+xml;base64,PHN2Zy8+';
const picture = (dataUrl, value = FILE) => ({ kind: 'image', value, dataUrl });

test('a picture is read with its small copy, and kept without one this app can show', () => {
  assert.deepEqual(kit.parseProjectIcon(picture(PNG)), picture(PNG));
  const bare = { kind: 'image', value: FILE };
  for (const bad of [undefined, 'https://example.com/a.png', 'data:image/gif;base64,AAAA', 'data:image/png;base64,AAA',
    `data:image/png;base64,${'A'.repeat(44_000)}`, `data:image/svg+xml;base64,${'A'.repeat(24_000)}`]) {
    assert.deepEqual(kit.parseProjectIcon(picture(bad)), bare, String(bad).slice(0, 40));
  }
  for (const file of ['', '../a1b2c3d4e5f60718.png', 'logo.png', 'a1b2c3d4e5f60718.gif']) {
    assert.equal(kit.parseProjectIcon(picture(PNG, file)), undefined);
  }
});

test('only the reference goes back to the computer, which takes it', () => {
  const sent = kit.encodeProjectIcon(picture(PNG));
  assert.deepEqual(sent, { kind: 'image', value: FILE });
  assert.equal(hostValidates(sent).ok, true);
  assert.equal(kit.projectIconsEqual(picture(PNG), sent), true);
  assert.equal(kit.projectIconsEqual(picture(PNG), picture(PNG, 'ffffffffffffffff.png')), false);
  assert.equal(kit.validateProjectIcon(picture(PNG)).valid, true);
});

test('saving a new name leaves the icon alone, and a picked one is sent', async () => {
  const asked = [];
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...kit });
  const sheet = (icon) => open(EditProjectSheet, {
    hostId: 'mac', onSaved() {}, onDismiss() {},
    project: { path: '/code/app', name: 'App', icon },
    store: {
      isHostConnected: () => true, refreshHostProjects: async () => {},
      requestHost: async (_, method, params) => { if (method === 'projects.update') asked.push(params); return {}; },
    },
  });
  const named = sheet(picture(PNG));
  named.nameDraft = 'New';
  await named.save();
  assert.deepEqual([asked[0].name, 'icon' in asked[0]], ['New', false]);
  const cleared = sheet(picture(PNG));
  cleared.iconDraft = undefined;
  await cleared.save();
  assert.equal(asked[1].icon, null);
  const picked = sheet(undefined);
  picked.iconDraft = picture(PNG);
  await picked.save();
  assert.deepEqual(asked[2].icon, { kind: 'image', value: FILE });
});

/** The decoder of the system: what it says about each picture's size, and how often it is asked. */
function pictures(sizes) {
  const made = [];
  const image = {
    createImageSource: () => {
      const size = sizes.shift();
      return {
        getImageInfo: async () => { if (size === undefined) throw new Error('damaged'); return { size }; },
        createPixelMap: async (options) => { const map = { size, options }; made.push(map); return map; },
        release: async () => {},
      };
    },
  };
  const util = { Base64Helper: class { decode = async (text) => new Uint8Array(Buffer.from(text, 'base64')); } };
  return { made, ...load('state/ProjectPictures.ets', { ...kit, image, util }) };
}

test('each picture is read once, and an SVG is drawn large enough', async () => {
  const { made, loadProjectPicture, projectPicture } = pictures([{ width: 64, height: 64 }, { width: 24, height: 12 }]);
  const [first, second] = await Promise.all([loadProjectPicture(PNG), loadProjectPicture(PNG)]);
  assert.ok(first !== undefined && first === second && projectPicture(PNG) === first);
  await loadProjectPicture(SVG);
  assert.deepEqual(made.map(({ options }) => options),
    [undefined, { desiredSize: { width: 128, height: 64 } }]);
});

test('a picture that is damaged or too large shows the folder', async () => {
  const { loadProjectPicture, projectPicture, made } = pictures([undefined, { width: 4000, height: 4000 }]);
  assert.equal(await loadProjectPicture(PNG), undefined);
  assert.equal(await loadProjectPicture('data:image/png;base64,AAAA'), undefined);
  assert.equal(await loadProjectPicture('https://example.com/a.png'), undefined);
  // It is not tried again.
  assert.equal(await loadProjectPicture(PNG), undefined);
  assert.equal(projectPicture(PNG), undefined);
  assert.equal(made.length, 0);

  const mark = async (icon, map) => {
    const { ProjectIconMark } = load('components/ProjectIconMark.ets', {
      ...kit, projectPicture: () => undefined, loadProjectPicture: async () => map,
    });
    const page = open(ProjectIconMark, { icon, palette: {}, fallbackKind: 'folder', markSize: 16, defaultIconTint: '' });
    const folder = all(page, 'ProjectFolderMark').length;
    await new Promise((resolve) => setTimeout(resolve, 1));
    return [folder, all(page, 'Image').length, all(page, 'ProjectFolderMark').length];
  };
  assert.deepEqual(await mark(picture(PNG), { ok: true }), [1, 1, 0]);
  assert.deepEqual(await mark(picture(PNG), undefined), [1, 0, 1]);
  assert.deepEqual(await mark({ kind: 'image', value: FILE }, undefined), [1, 0, 1]);
});
