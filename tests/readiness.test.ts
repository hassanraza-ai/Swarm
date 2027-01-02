import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentModes } from '../src/shared/protocol.js';
import type { RunnerView } from '../src/shared/views.js';
import { available, managedGaps, readiness } from '../src/web/readiness.js';

const now = Date.now();
const pc: RunnerView = {
  id: 'pc', name: 'Example', revoked: false, lastSeen: new Date(now).toISOString(),
  timed: true, publisher: true, slots: 1, adapters: [{ name: 'test', modes: [...agentModes] }],
};

test('first-room checks reject stale, paused, revoked and untimed runners', () => {
  assert.ok(available(pc, now));
  for (const runner of [{ ...pc, lastSeen: 'invalid' }, { ...pc, lastSeen: new Date(now - 60000).toISOString() },
    { ...pc, lastSeen: new Date(now + 120000).toISOString() }, { ...pc, control: { paused: true, version: 1 } },
    { ...pc, timed: undefined }, { ...pc, revoked: true }]) {
    assert.equal(available(runner, now), false);
    const state = readiness([runner], now);
    assert.ok(!state.count && !state.managed && !state.direct && state.reasons.length);
  }
  assert.ok(readiness([pc, { ...pc, revoked: true }], now).managed);
});

test('lead capabilities stay on one adapter, while other stages can span multiple computers', () => {
  const lead: RunnerView = { ...pc, publisher: false, adapters: [{ name: 'lead', modes: ['delegate', 'draft', 'revise'] }] };
  const helper: RunnerView = { ...pc, id: 'two', adapters: [{ name: 'delegate', modes: ['delegate', 'draft'] },
    { name: 'worker', modes: ['revise', 'investigate', 'critique', 'implement'] }] };
  assert.deepEqual(managedGaps([lead]), ['a publishing computer', 'investigate', 'critique', 'implement']);
  const split = readiness([helper], now);
  assert.ok(split.direct && !split.managed);
  assert.match(split.reasons.join(' '), /one lead adapter/);
  assert.ok(readiness([lead, helper], now).managed);
  assert.equal(readiness([lead, { ...helper, publisher: false }], now).direct, false);
});
