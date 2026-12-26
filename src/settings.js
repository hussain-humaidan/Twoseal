// Settings and file locations shared by every Twoseal process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, ROOT } from './store.js';

export const DEFAULTS = { port: 4848, notifications: true, autopilot: false, runsPerTask: 12, runsPerDay: 40 };
const FILE = path.join(DATA_DIR, 'settings.json');
const LIMITS = { port: [1024, 65535], runsPerTask: [1, 50], runsPerDay: [1, 200] };

export function readSettings() {
  let s = {}; try { s = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first start, or unreadable: use defaults */ }
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    if (typeof s[k] !== typeof DEFAULTS[k]) continue;
    if (LIMITS[k] && !(Number.isInteger(s[k]) && s[k] >= LIMITS[k][0] && s[k] <= LIMITS[k][1])) continue;
    out[k] = s[k];
  }
  return out;
}

// In a development copy, prefer Homebrew's stable path over its versioned one.
const brew = '/opt/homebrew/bin/node';
export const NODE = fs.existsSync(brew) && fs.realpathSync(brew) === fs.realpathSync(process.execPath) ? brew : process.execPath;
export const HELPER = [path.join(ROOT, '../../Helpers/twoseal-mac'), path.join(ROOT, 'bin/twoseal-mac')].find((f) => fs.existsSync(f)) ?? path.join(ROOT, 'bin/twoseal-mac');

// Claude Desktop can run with more than one profile folder.
export function claudeProfiles() {
  const support = path.join(os.homedir(), 'Library/Application Support');
  let names = []; try { names = fs.readdirSync(support); } catch { /* none */ }
  return names.filter((n) => /^Claude(-[\w-]+)?$/.test(n)).map((n) => path.join(support, n)).filter((d) => fs.existsSync(path.join(d, 'config.json')) || fs.existsSync(path.join(d, 'claude_desktop_config.json')));
}

// The policy is copied to the data folder once, so an app update never overwrites the user's choices.
export function ensurePolicy() {
  const f = path.join(DATA_DIR, 'automation-policy.json');
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(f)) fs.copyFileSync(path.join(ROOT, 'config/automation-policy.json'), f);
  return f;
}
