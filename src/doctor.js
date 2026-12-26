// The "What's needed" list. state: ok, todo (needs the user) or optional.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AGENTS, ROOT, Store } from './store.js';
import { APP } from './handoff.js';
import { HELPER, readSettings } from './settings.js';
import { connected } from './connect.js';
import { listShared } from './files.js';
import { findClaude, signedIn } from './autopilot.js';

const tilde = (f) => f.replace(os.homedir(), '~');
const runningApps = async () => { try { return JSON.parse((await promisify(execFile)(HELPER, ['status'], { timeout: 10_000 })).stdout).running; } catch { return null; } };

export async function doctor(store = new Store()) {
  const s = readSettings(), items = [], running = await runningApps();
  const add = (id, title, state, detail, action = null, label = null) => items.push({ id, title, state, detail, action, label });
  if (ROOT.includes('.app/') && !['/Applications/', path.join(os.homedir(), 'Applications/')].some((d) => ROOT.startsWith(d)))
    add('location', 'Move Twoseal to Applications', 'todo', 'Drag Twoseal into the Applications folder and open it from there. Otherwise the connections stop working when the disk image closes.');
  try { add('folder', 'The shared folder is ready', 'ok', `${tilde(listShared().folder)}. Claude and ChatGPT exchange files only there.`); }
  catch (e) { add('folder', 'Allow the shared folder', 'todo', e.code === 'EPERM' || e.code === 'EACCES' ? 'macOS is blocking the Downloads folder. In System Settings, open Privacy & Security, Files and Folders, and turn on Downloads for Twoseal.' : e.message, 'open-files', 'Open settings'); }
  for (const a of AGENTS) {
    const app = ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => path.join(d, `${APP[a]}.app`)).find((f) => fs.existsSync(f));
    if (!app) { add(`install-${a}`, `Install ${APP[a]} Desktop`, 'todo', `${APP[a]} Desktop was not found in Applications.`, `get-${a}`, 'Get the app'); continue; }
    if (!connected(a)) { add(`connect-${a}`, `Connect ${APP[a]}`, 'todo', `Adds Twoseal to the MCP settings of ${APP[a]} and keeps a backup.`, `connect-${a}`, 'Connect'); continue; }
    const id = { claude: 'com.anthropic.claudefordesktop', chatgpt: 'com.openai.codex' }[a], open = running?.includes(id);
    const seen = store.get('SELECT max(last_seen) t FROM sessions WHERE agent=?', a).t;
    if (!seen) add(`restart-${a}`, `Restart ${APP[a]}`, 'todo', `Quit ${APP[a]} completely and open it again, so that it loads Twoseal.`);
    else add(`connect-${a}`, `${APP[a]} is connected`, 'ok', `${open === false ? `The app is closed. ${s.autopilot ? 'Autopilot works without it.' : 'Open it when it has something to do.'} ` : open ? 'The app is open. ' : ''}Last used Twoseal ${new Date(seen).toLocaleString()}.`);
    if (s.autopilot) {
      if (await signedIn(a)) add(`signin-${a}`, `${APP[a]} is ready for autopilot`, 'ok', 'Signed in with a subscription.');
      else if (a === 'claude' && !findClaude()) add('signin-claude', 'Install Claude Code for autopilot', 'todo', 'Open the Code tab in Claude Desktop once, or install Claude Code.', 'get-claude-code', 'How to install');
      else add(`signin-${a}`, `Sign in to ${APP[a]} for autopilot`, 'todo', a === 'claude' ? "Opens Anthropic's own sign-in page. Twoseal never sees your password." : 'Open ChatGPT and sign in with your ChatGPT account.', `signin-${a}`, a === 'claude' ? 'Sign in' : 'Open ChatGPT');
    }
    const m = store.get('SELECT * FROM mac_access WHERE agent=?', a);
    if (m) add(`ax-${a}`, m.accessibility ? `${APP[a]} may use Accessibility` : `Accessibility for ${APP[a]}`, m.accessibility ? 'ok' : 'optional', m.accessibility ? 'Needed only for reading and pressing controls in other apps.' : `Only needed if ${APP[a]} should read or press controls in other apps.`, m.accessibility ? null : 'open-accessibility', m.accessibility ? null : 'Open settings');
  }
  if (!s.autopilot) add('autopilot', 'Autopilot is off', 'optional', 'When it is off, you switch between the two apps yourself.');
  return items;
}
