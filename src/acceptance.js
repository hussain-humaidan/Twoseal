// Checks the acceptance tests against what is recorded for one task:
//   node src/acceptance.js TASK_ID
// It reads the shared database only. The client column shows which app made each change;
// compare it with the apps you used, because a client reports its own name.
import { AGENTS, Store, other } from './store.js';
const store = new Store(), tid = process.argv[2];
if (!tid) { console.error('Usage: node src/acceptance.js TASK_ID'); process.exit(2); }
const { task, messages, deliberation: d } = store.getTask('human', tid);
const ev = store.all('SELECT e.*, s.client_name, s.api_keys_present FROM events e LEFT JOIN sessions s ON s.id=e.session_id WHERE e.task_id=? ORDER BY e.id', tid);
const said = (a) => messages.filter((m) => m.sender === a && m.recipient === other(a));
const reply = said('chatgpt').find((m) => messages.find((x) => x.id === m.reply_to));
const sessions = [...new Map(ev.filter((e) => e.session_id).map((e) => [e.session_id, e])).values()];
const clients = Object.fromEntries(AGENTS.map((a) => [a, [...new Set(sessions.filter((s) => s.actor === a).map((s) => s.client_name))]]));
const final = d.decisions.find((x) => x.status === 'final');
const checks = [
  ['1 Claude created the task', task.created_by === 'claude'],
  ['2 ChatGPT retrieved the task', messages.some((m) => m.recipient === 'chatgpt' && m.type === 'task' && m.delivered_at)],
  ['3 ChatGPT responded', !!reply],
  ['4 Claude read the response', !!reply?.delivered_at],
  ['5 Both sent more than one message', AGENTS.every((a) => said(a).length > 1)],
  ['6 Both revised', AGENTS.every((a) => d.submissions.some((s) => s.agent === a && s.kind === 'revision'))],
  ['7 Disagreements recorded', d.issues.length > 0],
  ['8 Final decision signed by both', !!final && AGENTS.every((a) => final.signatures.some((s) => s.agent === a && s.verdict === 'accept'))],
  ['9 No API key visible to any bridge session used', sessions.length > 0 && sessions.every((s) => s.api_keys_present === '[]')],
];
for (const [n, ok] of checks) console.log(ok ? 'PASS' : 'FAIL', n);
console.log(`CHECK 10 Open http://127.0.0.1:4747/#${tid} and compare it with both chats`);
console.log('Clients that took part:', JSON.stringify(clients));
const simulated = Object.values(clients).flat().some((c) => /simulated/i.test(c ?? ''));
if (simulated) console.log('NOT VALID: a simulated client took part, so this is not evidence for the real apps.');
process.exitCode = simulated || checks.some((c) => !c[1]) ? 1 : 0;
