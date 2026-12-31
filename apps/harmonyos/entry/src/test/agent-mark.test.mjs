import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const agentMark = readFileSync(new URL('../main/ets/components/AgentMark.ets', import.meta.url), 'utf8');
const devecoLightSvg = readFileSync(new URL('../main/resources/base/media/agent_deveco.svg', import.meta.url), 'utf8');
const devecoDarkSvg = readFileSync(new URL('../main/resources/base/media/agent_deveco_dark.svg', import.meta.url), 'utf8');

function loadAgentMarkMedia() {
  const marker = agentMark.indexOf('@Component');
  assert.ok(marker > 0, 'AgentMark.ets should contain @Component');
  const fnSource = agentMark
    .slice(0, marker)
    .replace(/^export /gm, '');
  const factory = new Function(
    '$r',
    stripTypeScriptTypes(fnSource) + '\nreturn { agentMarkMedia };',
  );
  return factory((name) => name).agentMarkMedia;
}

test('maps deveco harness to light and dark vector media assets', () => {
  assert.match(agentMark, /const harness = agentId\.split\('~'\)\[0\];/);
  assert.match(
    agentMark,
    /case 'deveco':\s*return isDark \? \$r\('app\.media\.agent_deveco_dark'\) : \$r\('app\.media\.agent_deveco'\);/,
  );

  for (const [label, svg, expectedFill] of [
    ['light', devecoLightSvg, '#1F1F1F'],
    ['dark', devecoDarkSvg, '#E9E9EA'],
  ]) {
    assert.match(svg, /viewBox="0 0 24 24"/, `${label} svg uses 24x24 viewBox`);
    assert.match(svg, /fill-rule="evenodd"/, `${label} svg uses evenodd fill rule`);
    assert.match(svg, new RegExp(`fill="${expectedFill}"`), `${label} svg uses expected ink color`);
  }

  const lightPath = devecoLightSvg.match(/<path d="([^"]+)"/)?.[1];
  const darkPath = devecoDarkSvg.match(/<path d="([^"]+)"/)?.[1];
  assert.ok(lightPath && lightPath.startsWith('M') && lightPath.endsWith('z'));
  assert.equal(lightPath, darkPath);
});

test('agentMarkMedia maps openclaw and openclaw profiles to light and dark media assets', () => {
  const agentMarkMedia = loadAgentMarkMedia();

  assert.equal(agentMarkMedia('openclaw', false), 'app.media.agent_openclaw');
  assert.equal(agentMarkMedia('openclaw', true), 'app.media.agent_openclaw_dark');
  assert.equal(agentMarkMedia('openclaw~work', false), 'app.media.agent_openclaw');
  assert.equal(agentMarkMedia('openclaw~work', true), 'app.media.agent_openclaw_dark');

  assert.equal(agentMarkMedia('deveco', false), 'app.media.agent_deveco');
  assert.equal(agentMarkMedia('claude-code', false), 'app.media.agent_claude_code');
  assert.equal(agentMarkMedia('codex~personal', true), 'app.media.agent_codex_dark');
  assert.equal(agentMarkMedia('unknown-harness', false), null);
});

test('OpenClaw light and dark SVG assets match the desktop color mark', () => {
  const desktop = readFileSync(new URL('../../../../../src/renderer/src/components/agents/marks/openclaw.tsx', import.meta.url), 'utf8');
  const colorPaths = [...desktop.split('const MONO')[0].matchAll(/'(M[^']+)'/g)].map((m) => m[1]);
  assert.ok(colorPaths.length > 0);

  for (const file of ['agent_openclaw.svg', 'agent_openclaw_dark.svg']) {
    const svg = readFileSync(new URL(`../main/resources/base/media/${file}`, import.meta.url), 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/);
    assert.match(svg, /stop-color="#FF4D4D"/);
    assert.deepEqual([...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]), colorPaths);
  }
});

test('agentMarkMedia maps doubao and trae harnesses and profiles to light and dark media assets', () => {
  const agentMarkMedia = loadAgentMarkMedia();

  assert.equal(agentMarkMedia('doubao', false), 'app.media.agent_doubao');
  assert.equal(agentMarkMedia('doubao', true), 'app.media.agent_doubao_dark');
  assert.equal(agentMarkMedia('doubao~work', false), 'app.media.agent_doubao');
  assert.equal(agentMarkMedia('doubao~work', true), 'app.media.agent_doubao_dark');

  assert.equal(agentMarkMedia('trae', false), 'app.media.agent_trae');
  assert.equal(agentMarkMedia('trae', true), 'app.media.agent_trae_dark');
  assert.equal(agentMarkMedia('trae~work', false), 'app.media.agent_trae');
  assert.equal(agentMarkMedia('trae~work', true), 'app.media.agent_trae_dark');
});

test('Doubao and TRAE light and dark SVG assets exist and match desktop vector geometry', () => {
  const doubaoDesktop = readFileSync(new URL('../../../../../src/renderer/src/components/agents/marks/doubao.tsx', import.meta.url), 'utf8');
  const traeDesktop = readFileSync(new URL('../../../../../src/renderer/src/components/agents/marks/trae.tsx', import.meta.url), 'utf8');
  const desktopDoubaoPaths = [...doubaoDesktop.matchAll(/'(M[^']+)'/g)].map((m) => m[1]);
  const desktopTraePath = traeDesktop.match(/'(M[^']+)'/)?.[1];
  assert.equal(desktopDoubaoPaths.length, 4);
  assert.ok(desktopTraePath);

  for (const [file, ink] of [
    ['agent_doubao.svg', '#1F1F1F'],
    ['agent_doubao_dark.svg', '#E9E9EA'],
  ]) {
    const svgPath = new URL(`../main/resources/base/media/${file}`, import.meta.url);
    assert.equal(existsSync(svgPath), true, `${file} must exist`);
    const svg = readFileSync(svgPath, 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/);
    assert.match(svg, /fill-rule="evenodd"/);
    assert.match(svg, new RegExp(`fill="${ink}"`));
    assert.match(svg, /fill-opacity="0\.5"/);
    const svgPaths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(svgPaths, desktopDoubaoPaths);
    const opacities = [...svg.matchAll(/<path [^>]*>/g)].map(([path]) => path.includes('fill-opacity="0.5"'));
    assert.deepEqual(opacities, [true, false, false, true]);
  }

  for (const [file, ink] of [
    ['agent_trae.svg', '#1F1F1F'],
    ['agent_trae_dark.svg', '#E9E9EA'],
  ]) {
    const svgPath = new URL(`../main/resources/base/media/${file}`, import.meta.url);
    assert.equal(existsSync(svgPath), true, `${file} must exist`);
    const svg = readFileSync(svgPath, 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/);
    assert.match(svg, /fill-rule="evenodd"/);
    assert.match(svg, new RegExp(`fill="${ink}"`));
    const svgPathD = svg.match(/<path d="([^"]+)"/)?.[1];
    assert.equal(svgPathD, desktopTraePath);
  }
});
