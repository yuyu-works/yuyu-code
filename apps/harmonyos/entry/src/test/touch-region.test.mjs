import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { minTouchRegion, TOUCH_TARGET_FLOOR_VP } from '../main/ets/theme/TouchRegion.ts';

const etsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main/ets');

function verticalCoverage(rects, actualHeight) {
  const intervals = rects.map(r => {
    const y = typeof r.y === 'number' ? r.y : 0;
    const h = r.height === '100%' ? actualHeight : Number(r.height);
    return [y, y + h];
  }).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of intervals) {
    if (merged.length > 0 && start <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function hitAtY(rects, actualHeight, y) {
  return rects.some(r => {
    const top = typeof r.y === 'number' ? r.y : 0;
    const h = r.height === '100%' ? actualHeight : Number(r.height);
    return y >= top && y <= top + h;
  });
}

test('minTouchRegion union reaches 48 vp at normal height and covers full height when button grows', () => {
  assert.equal(TOUCH_TARGET_FLOOR_VP, 48);

  for (const minH of [30, 32, 34, 36, 38, 40, 42, 44]) {
    const rects = minTouchRegion(minH);
    assert.equal(rects.length, 2);
    assert.deepEqual(rects[0], { x: 0, y: 0, width: '100%', height: '100%' });

    // Normal height: union is centered and spans at least 48 vp
    const normalCov = verticalCoverage(rects, minH);
    assert.equal(normalCov.length, 1);
    assert.equal(normalCov[0][1] - normalCov[0][0], 48);
    assert.equal(normalCov[0][0], -(48 - minH) / 2);

    // Grown height under large text (e.g. 64 / 72 / 96 vp): entire button including bottom half is tappable
    for (const grownH of [64, 72, 96]) {
      const grownCov = verticalCoverage(rects, grownH);
      assert.equal(grownCov.length, 1);
      assert.ok(grownCov[0][0] <= 0 && grownCov[0][1] >= grownH);
      assert.ok(hitAtY(rects, grownH, 0));
      assert.ok(hitAtY(rects, grownH, grownH / 2));
      assert.ok(hitAtY(rects, grownH, grownH - 1));
      assert.ok(hitAtY(rects, grownH, grownH));
    }
  }

  // Already >= 48 vp tall: no negative pad, still covers full button
  const tall = minTouchRegion(52);
  assert.equal(tall[1].y, 0);
  const tallCov = verticalCoverage(tall, 52);
  assert.deepEqual(tallCov, [[0, 52]]);
});

function walkEts(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walkEts(full, out);
    else if (name.endsWith('.ets')) out.push(full);
  }
  return out;
}

test('variable-height minHeight controls never use a single fixed height:48 responseRegion', () => {
  const offenders = [];
  const singleFixed48 = /\.responseRegion\(\s*\{[^}]*\bwidth\s*:\s*['"]100%['"][^}]*\bheight\s*:\s*48\b[^}]*\}\s*\)/g;
  for (const file of walkEts(etsRoot)) {
    const src = readFileSync(file, 'utf8');
    const rel = path.relative(etsRoot, file);
    for (const m of src.matchAll(singleFixed48)) {
      const before = src.slice(Math.max(0, m.index - 700), m.index);
      const chainStart = Math.max(before.lastIndexOf(';'), before.lastIndexOf('}'));
      const chain = before.slice(chainStart + 1);
      if (/\bminHeight\s*:/.test(chain)) {
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(`${rel}:${line}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Found minHeight controls with single fixed height:48 responseRegion (use minTouchRegion): ${offenders.join(', ')}`,
  );
});
