// Commands for the person at this Mac. The app uses doctor, connect, disconnect and signin-claude.
import { spawnSync } from 'node:child_process';
import { Store } from './store.js';
import { openApp } from './handoff.js';
import { findClaude, signedIn } from './autopilot.js';
import { connect } from './connect.js';
import { doctor } from './doctor.js';

const [cmd, ...a] = process.argv.slice(2);
const isApp = ['claude', 'chatgpt'].includes(a[0]);
const USAGE = `Usage: twoseal COMMAND
  doctor [--json]                          show what still needs attention
  connect claude|chatgpt                   add Twoseal to an app
  disconnect claude|chatgpt                remove it again
  signin-claude                            sign in to Claude Code for autopilot
  handoff claude|chatgpt                   open an app with the prompt filled in
  status                                   show who has something waiting
  tell TASK_ID "message"                   send a note to both agents
  decide TASK_ID "decision" "rationale"    settle a task yourself`;
try {
  if (cmd === 'doctor') { const r = await doctor(); console.log(a[0] === '--json' ? JSON.stringify(r) : r.map((i) => `[${i.state}] ${i.title}. ${i.detail}`).join('\n')); }
  else if (cmd === 'connect' && isApp) { connect(a[0]); console.log('Connected. Quit that app completely and open it again.'); }
  else if (cmd === 'disconnect' && isApp) { connect(a[0], true); console.log('Removed. Restart that app.'); }
  else if (cmd === 'signin-claude') {
    const bin = findClaude(); if (!bin) throw new Error('Claude Code was not found.');
    if (!(await signedIn('claude'))) spawnSync(bin, ['auth', 'login', '--claudeai'], { stdio: 'inherit', timeout: 300_000 });
    if (!(await signedIn('claude'))) throw new Error('Claude is not signed in with a subscription yet.');
    console.log('Claude is signed in.');
  }
  else if (cmd === 'handoff' && isApp) await openApp(a[0]);
  else if (cmd === 'status') console.log(JSON.stringify(new Store().handoffs(), null, 2));
  else if (cmd === 'tell' && a.length === 2) { new Store().humanMessage(...a); console.log('Sent to both agents.'); }
  else if (cmd === 'decide' && a.length === 3) console.log(new Store().humanDecision(...a));
  else { console.error(USAGE); process.exitCode = 2; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
