import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const agentMark = readFileSync(new URL('../main/ets/components/AgentMark.ets', import.meta.url), 'utf8');
const lightSvg = readFileSync(new URL('../main/resources/base/media/agent_deveco.svg', import.meta.url), 'utf8');
const darkSvg = readFileSync(new URL('../main/resources/base/media/agent_deveco_dark.svg', import.meta.url), 'utf8');

test('maps deveco harness to light and dark vector media assets', () => {
  assert.match(agentMark, /const harness = agentId\.split\('~'\)\[0\];/);
  assert.match(
    agentMark,
    /case 'deveco':\s*return isDark \? \$r\('app\.media\.agent_deveco_dark'\) : \$r\('app\.media\.agent_deveco'\);/,
  );

  for (const [label, svg, expectedFill] of [
    ['light', lightSvg, '#1F1F1F'],
    ['dark', darkSvg, '#E9E9EA'],
  ]) {
    assert.match(svg, /viewBox="0 0 24 24"/, `${label} svg uses 24x24 viewBox`);
    assert.match(svg, /fill-rule="evenodd"/, `${label} svg uses evenodd fill rule`);
    assert.match(svg, new RegExp(`fill="${expectedFill}"`), `${label} svg uses expected ink color`);
  }

  const lightPath = lightSvg.match(/<path d="([^"]+)"/)?.[1];
  const darkPath = darkSvg.match(/<path d="([^"]+)"/)?.[1];
  assert.ok(lightPath && lightPath.startsWith('M') && lightPath.endsWith('z'));
  assert.equal(lightPath, darkPath);
});
