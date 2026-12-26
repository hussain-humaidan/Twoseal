// The background server: dashboard, alerts and, if turned on, autopilot.
// The Twoseal app starts it and reads one JSON object per line from standard output.
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
import { createDashboard } from './dashboard-server.js';
import { watch } from './handoff.js';
import { ensurePolicy, readSettings } from './settings.js';
import { createAutopilot } from './autopilot.js';
import { sharedDir } from './files.js';

const say = (o) => console.log(JSON.stringify(o));
const s = readSettings(), store = new Store();
ensurePolicy();
try { sharedDir(); } catch (e) { console.error(e.message); } // shown under What's needed

const lock = path.join(store.dataDir, 'server.pid');
try {
  const pid = Number(fs.readFileSync(lock, 'utf8'));
  if (pid !== process.pid) { process.kill(pid, 0); say({ error: 'Another Twoseal server is already running.' }); process.exit(3); }
} catch (e) { if (e.code === 'EPERM') { say({ error: 'Another Twoseal server is already running.' }); process.exit(3); } }
fs.writeFileSync(lock, String(process.pid));
process.on('exit', () => fs.rmSync(lock, { force: true }));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
// When the app quits or crashes its pipe closes, so no server is left behind.
if (process.env.TWOSEAL_APP) { process.stdin.resume(); process.stdin.on('end', () => process.exit(0)); }

const srv = createDashboard(store);
srv.on('error', (e) => { say({ error: e.code === 'EADDRINUSE' ? `Port ${s.port} is used by another program. Choose a different port.` : e.message }); process.exit(4); });
srv.listen(s.port, '127.0.0.1', () => say({ ready: { port: s.port, autopilot: s.autopilot } }));

const onNotify = s.notifications ? undefined : () => {};
if (s.autopilot) {
  const pilot = createAutopilot(store, { onNotify, limits: { perTask: s.runsPerTask, perDay: s.runsPerDay } });
  (async () => { for (;;) { try { await pilot.step(); } catch (e) { console.error('Autopilot:', e.message); } await new Promise((r) => setTimeout(r, 5000)); } })();
} else watch(store, { onNotify });
