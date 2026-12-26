// The agents here are fakes that act directly on the store. No model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createAutopilot, dueTurns } from '../src/autopilot.js';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twoseal-ap-')), store = new Store(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true }); });
  const p = store.createProject('claude', { name: 'P', description: 'd' });
  return { store, task_id: store.createTask('claude', { project_id: p.id, title: 'T', description: 'd' }).id };
}
test('two agents go from task to signed decision with nobody in between', async (t) => {
  const { store, task_id } = setup(t), alerts = [], order = [];
  store.submitProposal('claude', { task_id, content: 'a', recommendation: 'a' });
  let busy = 0;
  const run = async (agent) => {
    assert.equal(busy++, 0, 'one run at a time'); order.push(agent);
    store.acknowledge(agent, store.readMessages(agent).messages.map((m) => m.id));
    const d = store.deliberation(agent, task_id);
    if (d.phase === 'proposing') store.submitProposal(agent, { task_id, content: 'b', recommendation: 'b' });
    else if (d.phase === 'critiquing' && d.round === 1) store.submitCritique(agent, { task_id, content: 'c' });
    else if (d.phase === 'revising') store.submitRevision(agent, { task_id, content: 'r', recommendation: 'x' });
    else if (d.phase === 'awaiting_signature') store.recordDecision(agent, { task_id, decision_id: d.decisions.at(-1).id, verdict: 'accept' });
    else store.recordDecision(agent, { task_id, decision: 'x', rationale: 'y' });
    busy--; return { ok: true };
  };
  const pilot = createAutopilot(store, { run, check: async () => true, onNotify: (...a) => alerts.push(a[0]) });
  for (let i = 0; i < 20 && await pilot.step(); i++);
  assert.equal(store.deliberation('human', task_id).phase, 'closed');
  assert.deepEqual(dueTurns(store), []);
  assert.deepEqual(alerts, ['Claude and ChatGPT have finished']);
  assert.ok(order.includes('claude') && order.includes('chatgpt'));
});
test('a stuck agent stops after two runs, and a missing sign-in never runs', async (t) => {
  const { store } = setup(t), alerts = []; let runs = 0;
  const opt = { run: async () => { runs++; return { ok: true }; }, onNotify: (...a) => alerts.push(a[0]) };
  const off = createAutopilot(store, { ...opt, check: async () => false });
  assert.equal(await off.step(), false); assert.equal(runs, 0); assert.match(alerts[0], /sign-in/);
  const on = createAutopilot(store, { ...opt, check: async () => true });
  for (let i = 0; i < 5; i++) await on.step();
  assert.equal(runs, 2); assert.match(alerts.at(-1), /stuck/);
});
test('a question for the person raises an alert', async (t) => {
  const { store, task_id } = setup(t), alerts = [];
  const pilot = createAutopilot(store, { agents: [], onNotify: (...a) => alerts.push(a[0]) });
  store.postMessage('chatgpt', { task_id, type: 'question', content: 'Which app?', recipient: 'human' });
  await pilot.step(); assert.deepEqual(alerts, ['ChatGPT needs something from you']);
  store.humanMessage(task_id, 'Photoshop'); assert.ok(store.readMessages('claude').messages.some((m) => m.sender === 'human'));
});
