// Protocol tests. Both clients here are SIMULATED, so passing proves the bridge works,
// not that the real Claude or ChatGPT apps are connected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, Store } from '../src/store.js';
import { createDashboard } from '../src/dashboard-server.js';
import { watch } from '../src/handoff.js';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twoseal-test-'));
  const open = async (agent) => {
    const c = new Client({ name: `simulated-${agent}`, version: '0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src/bridge.js'), '--agent', agent], env: { PATH: process.env.PATH, TWOSEAL_DATA_DIR: dir, TWOSEAL_SHARED_DIR: path.join(dir, 'Twoseal Shared') } }));
    const call = async (name, args = {}) => {
      const r = await c.callTool({ name, arguments: args });
      if (r.isError) throw new Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    return { call, client: c, close: () => c.close() };
  };
  const claude = await open('claude'), gpt = await open('chatgpt');
  const p = await claude.call('create_project', { name: 'P', description: 'd' });
  const task = await claude.call('create_task', { project_id: p.id, title: 'T', description: 'd' });
  t.after(async () => { await claude.close(); await gpt.close(); fs.rmSync(dir, { recursive: true }); });
  return { dir, open, claude, gpt, p, task_id: task.id };
}
const round1 = async ({ claude, gpt, task_id }, issues = true) => {
  await claude.call('submit_proposal', { task_id, content: 'SECRET-A', recommendation: 'use A' });
  await gpt.call('submit_proposal', { task_id, content: 'SECRET-B', recommendation: 'use B' });
  await claude.call('submit_critique', { task_id, content: 'c', disagreements: issues ? [{ topic: 'cost', argument: 'B costs more' }] : [] });
  const d = await gpt.call('submit_critique', { task_id, content: 'g', disagreements: issues ? [{ topic: 'speed', argument: 'A is slower' }] : [] });
  return d.issues.map((i) => i.id);
};

test('all requested tools exist', async (t) => {
  const { claude } = await setup(t);
  const names = (await claude.client.listTools()).tools.map((x) => x.name);
  for (const n of 'create_project get_project_context create_task get_task post_agent_message read_agent_messages respond_to_agent request_review submit_proposal submit_critique submit_revision record_decision get_deliberation_status get_shared_files save_project_artifact'.split(' ')) assert.ok(names.includes(n), n);
});

test('messages: delivery, redelivery until acknowledged, replies, duplicates, restart', async (t) => {
  const s = await setup(t); const { claude, gpt, task_id } = s;
  const m = await claude.call('post_agent_message', { task_id, content: 'hello', dedupe_key: 'k1' });
  for (const k of ['project_id', 'task_id', 'sender', 'recipient', 'type', 'content', 'created_at', 'status']) assert.ok(m[k], k);
  assert.equal((await claude.call('post_agent_message', { task_id, content: 'hello', dedupe_key: 'k1' })).id, m.id);
  await assert.rejects(claude.call('post_agent_message', { task_id, content: 'different', dedupe_key: 'k1' }), /already used/);
  const u = await claude.call('post_agent_message', { task_id, content: 'no key' });
  assert.equal((await claude.call('post_agent_message', { task_id, content: 'no key' })).id, u.id);
  const first = (await gpt.call('read_agent_messages')).messages;
  assert.equal(first.length, 3); assert.equal(first[1].status, 'delivered');
  await gpt.close();
  const gpt2 = await s.open('chatgpt'); t.after(() => gpt2.close());
  assert.equal((await gpt2.call('read_agent_messages')).messages.length, 3, 'unacknowledged messages survive a crash');
  const r = await gpt2.call('respond_to_agent', { message_id: m.id, content: 'hi back' });
  assert.equal(r.sender, 'chatgpt'); assert.equal(r.reply_to, m.id);
  await gpt2.call('acknowledge_messages', { message_ids: [first[0].id, u.id] });
  assert.equal((await gpt2.call('read_agent_messages')).messages.length, 0);
  assert.ok((await claude.call('read_agent_messages')).messages.some((x) => x.content === 'hi back'));
  await assert.rejects(claude.call('acknowledge_messages', { message_ids: [m.id] }), /not you/);
  await assert.rejects(claude.call('post_agent_message', { task_id, content: 'x', recipient: 'claude' }));
});

test('concurrent writers lose nothing', async (t) => {
  const { claude, gpt, task_id } = await setup(t);
  await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? claude : gpt).call('post_agent_message', { task_id, content: `m${i}` })));
  assert.equal((await claude.call('get_task', { task_id })).messages.filter((m) => /^m\d+$/.test(m.content)).length, 60);
});

test('proposals are sealed until both are in', async (t) => {
  const { claude, gpt, task_id } = await setup(t);
  await claude.call('submit_proposal', { task_id, content: 'SECRET-A', recommendation: 'REC-A' });
  for (const [n, a] of [['get_task', { task_id }], ['get_deliberation_status', { task_id }], ['read_agent_messages', {}]]) {
    const s = JSON.stringify(await gpt.call(n, a)); assert.ok(!s.includes('SECRET-A') && !s.includes('REC-A'), n);
  }
  await assert.rejects(claude.call('submit_critique', { task_id, content: 'x' }), /cannot critique now/);
  assert.match(JSON.stringify(await gpt.call('submit_proposal', { task_id, content: 'B', recommendation: 'b' })), /SECRET-A/);
});

test('disagreement survives into a final decision', async (t) => {
  const s = await setup(t); const { claude, gpt, task_id } = s;
  const [cost, speed] = await round1(s);
  await assert.rejects(claude.call('submit_revision', { task_id, content: 'r', recommendation: 'A2' }), /every open issue/);
  await assert.rejects(claude.call('record_decision', { task_id, decision: 'x', rationale: 'y' }), /must finish/);
  await claude.call('submit_revision', { task_id, content: 'r', recommendation: 'A2', issue_positions: [{ issue_id: cost, stance: 'open', comment: 'still' }, { issue_id: speed, stance: 'resolved', comment: 'ok' }] });
  let d = await gpt.call('submit_revision', { task_id, content: 'r', recommendation: 'B2', issue_positions: [{ issue_id: cost, stance: 'resolved', comment: 'fine' }, { issue_id: speed, stance: 'resolved', comment: 'ok' }] });
  assert.equal(d.open_disagreements, 1, 'one agent alone cannot resolve an issue');
  d = await claude.call('record_decision', { task_id, decision: 'do A2', rationale: 'why' });
  assert.equal(d.outcome, 'undecided');
  const draft = d.decisions[0].id;
  await assert.rejects(claude.call('record_decision', { task_id, decision_id: draft, verdict: 'accept' }), /Only chatgpt/);
  await assert.rejects(gpt.call('record_decision', { task_id, decision_id: draft, verdict: 'reject' }), /Say why/);
  await gpt.call('record_decision', { task_id, decision_id: draft, verdict: 'reject', reservations: 'cost' });
  d = await gpt.call('record_decision', { task_id, decision: 'do A2 with a cap', rationale: 'why' });
  d = await claude.call('record_decision', { task_id, decision_id: d.decisions[1].id, verdict: 'accept' });
  assert.equal(d.phase, 'closed'); assert.equal(d.round, 1);
  assert.ok(!(await claude.call('read_agent_messages')).messages.some((m) => m.type === 'action_needed'), 'prompts already acted on are cleared'); assert.equal(d.outcome, 'agreed_with_reservations');
  assert.equal((await claude.call('get_task', { task_id })).task.status, 'decided');
  await assert.rejects(gpt.call('submit_critique', { task_id, content: 'x' }), /already has a final/);
  await assert.rejects(gpt.call('update_task', { task_id, status: 'open' }), /only be marked done/);
});

test('full agreement, no agreement and a second round', async (t) => {
  const s = await setup(t); const { claude, gpt, task_id, p } = s;
  await round1(s, false);
  for (const a of [claude, gpt]) await a.call('submit_revision', { task_id, content: 'r', recommendation: 'same' });
  await claude.call('submit_critique', { task_id, content: 'again' });
  await assert.rejects(gpt.call('record_decision', { task_id, decision: 'x', rationale: 'y' }), /half-finished/);
  await gpt.call('submit_critique', { task_id, content: 'again' });
  for (const a of [gpt, claude]) await a.call('submit_revision', { task_id, content: 'r2', recommendation: 'same' });
  let d = await gpt.call('record_decision', { task_id, decision: 'same', rationale: 'y' });
  assert.equal((await claude.call('record_decision', { task_id, decision_id: d.decisions[0].id, verdict: 'accept' })).outcome, 'full_agreement');
  const t2 = (await gpt.call('create_task', { project_id: p.id, title: 'T2', description: 'd' })).id;
  await round1({ claude, gpt, task_id: t2 }, false);
  for (const a of [claude, gpt]) await a.call('submit_revision', { task_id: t2, content: 'r', recommendation: 'mine' });
  d = await claude.call('record_decision', { task_id: t2, kind: 'no_agreement', decision: 'We differ', rationale: 'y' });
  assert.equal((await gpt.call('record_decision', { task_id: t2, decision_id: d.decisions[0].id, verdict: 'accept' })).outcome, 'no_agreement');
});

test('both share one folder, and nothing outside it can be read or written', async (t) => {
  const { dir, claude, gpt, p, task_id } = await setup(t), shared = path.join(dir, 'Twoseal Shared');
  const save = (c, name, content) => c.call('save_project_artifact', { project_id: p.id, task_id, name, content }), open = (name) => gpt.call('get_shared_files', { name });
  assert.equal((await save(claude, 'plan.md', 'one')).name, 'plan.md'); assert.equal((await save(gpt, 'plan.md', 'two')).name, 'plan (2).md');
  assert.equal(fs.readFileSync(path.join(shared, 'plan.md'), 'utf8'), 'one'); assert.equal((await open('plan.md')).content, 'one');
  assert.equal((await save(claude, 'plan.md', 'one')).duplicate, true);
  fs.mkdirSync(path.join(shared, 'sub')); fs.writeFileSync(path.join(shared, 'sub/dropped by user.txt'), 'hi'); assert.equal((await open('sub/dropped by user.txt')).content, 'hi');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x'); fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(shared, 'link.txt')); fs.symlinkSync(dir, path.join(shared, 'up'));
  for (const bad of ['../secret.txt', path.join(dir, 'secret.txt'), 'link.txt', 'up/secret.txt']) await assert.rejects(open(bad), /inside the shared folder/);
  assert.deepEqual((await gpt.call('get_shared_files')).files.map((f) => f.name).sort(), ['plan (2).md', 'plan.md', 'sub/dropped by user.txt']);
  await assert.rejects(save(claude, '../../x', 'x'), /plain file name/); assert.equal((await save(claude, 'link.txt', 'x')).name, 'link (2).txt'); assert.equal(fs.readFileSync(path.join(dir, 'secret.txt'), 'utf8'), 'x');
  // A 1x1 PNG, and a file that cannot be shown.
  fs.writeFileSync(path.join(shared, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const r = await gpt.client.callTool({ name: 'get_shared_files', arguments: { name: 'dot.png' } });
  assert.deepEqual(r.content.map((c) => c.type), ['text', 'image']); assert.equal(r.content[1].mimeType, 'image/png');
  fs.writeFileSync(path.join(shared, 'x.zip'), Buffer.from([80, 75, 3, 4, 0, 255])); assert.match((await open('x.zip')).note, /cannot be shown/);
});

test('dashboard shows the exchange, refuses foreign hosts and writes; watcher alerts once', async (t) => {
  const { dir, claude, task_id } = await setup(t);
  await claude.call('post_agent_message', { task_id, content: 'visible?' });
  const store = new Store(dir), srv = createDashboard(store);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); store.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const task = await (await fetch(`${base}/api/task?id=${task_id}`)).json();
  assert.ok(task.messages.some((m) => m.content === 'visible?'));
  assert.ok(task.events.some((e) => e.client_name === 'simulated-claude'));
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  const http = await import('node:http');
  assert.equal(await new Promise((r) => http.get(base, { headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); })), 403);
  const alerts = []; const w = watch(store, { graceMs: 0, everyMs: 1e9, onNotify: (...x) => alerts.push(x) });
  w.tick(); w.tick(); w.stop();
  assert.deepEqual(alerts.map((x) => x[0]), ['ChatGPT needs to act']);
});
