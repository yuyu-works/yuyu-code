import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

test('shared routine-agent samples match host rules', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/yuyu/routine-agent-samples.json', import.meta.url), 'utf8'),
  );
  assert.equal(fixture.cases.length, 20);

  for (const sample of fixture.cases) {
    const knownList = sample.agentOptions ?? fixture.agentOptions;
    const targetAgent = sample.routine.inheritBotAgent === true ? sample.bot.agentId : sample.routine.agentId;
    const known = knownList.find(entry => entry.agentId === targetAgent);
    const actual = kit.routineRunAgent(
      sample.bot.agentId,
      sample.bot.model ?? undefined,
      sample.bot.effort ?? undefined,
      sample.routine.agentId,
      sample.routine.options,
      sample.routine.inheritBotAgent,
      known,
    );
    assert.equal(actual.agentId, sample.run.agentId, `agentId: ${sample.name}`);
    assert.equal(actual.followsBot, sample.run.followsBot, `followsBot: ${sample.name}`);
    const ids = actual.options.map(opt => opt.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate option id: ${sample.name}`);
    const actualOptions = Object.fromEntries(actual.options.map(opt => [opt.id, opt.value]));
    assert.deepEqual(actualOptions, sample.run.options, `options: ${sample.name}`);
  }
});

test('routineRunAgentId follows Bot only when inherited and loaded', () => {
  const bot = { id: 'b1', agentId: 'claude-code' };
  const following = { id: 'r1', agentId: 'codex', botId: 'b1', inheritBotAgent: true };
  assert.equal(kit.routineRunAgentId(following, bot), 'claude-code');
  assert.equal(kit.routineRunAgentId(following, undefined), 'codex');
  assert.equal(kit.routineRunAgentId({ ...following, inheritBotAgent: false }, bot), 'codex');
  assert.equal(kit.routineRunAgentId({ ...following, inheritBotAgent: undefined }, bot), 'codex');
});
