// Adds Twoseal to, or removes it from, the MCP settings of a desktop app.
// Each changed file is backed up first, and only Twoseal's own entries are touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './store.js';
import { NODE, claudeProfiles } from './settings.js';

const SERVERS = { twoseal: 'bridge.js', 'twoseal-mac': 'mac.js' };
const entry = (app, name) => ({ command: NODE, args: [path.join(ROOT, 'src', SERVERS[name]), '--agent', app] });
const CODEX = path.join(os.homedir(), '.codex/config.toml');
const claudeFiles = () => claudeProfiles().map((d) => path.join(d, 'claude_desktop_config.json'));
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

function write(f, before, after) {
  if (before === after) return false;
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  if (before) fs.writeFileSync(`${f}.before-twoseal`, before, { mode: 0o600 });
  fs.writeFileSync(`${f}.twoseal-tmp`, after, { mode: 0o600 });
  fs.renameSync(`${f}.twoseal-tmp`, f);
  return true;
}
// Drops [mcp_servers.twoseal], [mcp_servers.twoseal-mac] and their sub-tables, and nothing else.
const isOurs = (line) => /^\s*\[mcp_servers\.("?)twoseal(-mac)?\1(\.[^\]]+)?\]\s*(#.*)?$/.test(line);
export function withoutTwoseal(toml) {
  let skip = false; const out = [];
  for (const line of toml.split('\n')) {
    if (/^\s*\[/.test(line)) skip = isOurs(line);
    if (!skip) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
const tomlBlock = () => Object.keys(SERVERS).map((n) => { const e = entry('chatgpt', n); return `[mcp_servers.${n}]\ncommand = ${JSON.stringify(e.command)}\nargs = ${JSON.stringify(e.args)}\ntool_timeout_sec = ${n === 'twoseal' ? 60 : 600}\n`; }).join('\n');

export function connect(app, remove = false) {
  if (app === 'chatgpt') {
    const before = read(CODEX), base = withoutTwoseal(before).trimEnd();
    if (remove && !before) return 0;
    return write(CODEX, before, remove ? `${base}\n` : `${base}${base ? '\n\n' : ''}${tomlBlock()}`) ? 1 : 0;
  }
  const files = claudeFiles();
  if (!files.length) throw new Error('Open Claude Desktop once first, then try again.');
  let n = 0;
  for (const f of files) {
    const before = read(f), c = before ? JSON.parse(before) : {};
    c.mcpServers = { ...c.mcpServers };
    for (const name of Object.keys(SERVERS)) { if (remove) delete c.mcpServers[name]; else c.mcpServers[name] = entry('claude', name); }
    if (JSON.stringify(c) !== JSON.stringify(before ? JSON.parse(before) : {}) && write(f, before, JSON.stringify(c, null, 2))) n++;
  }
  return n;
}
// connected: this copy of Twoseal is registered everywhere it should be.
export function connected(app) {
  if (app === 'chatgpt') return read(CODEX).includes(JSON.stringify(entry('chatgpt', 'twoseal').args[0]));
  const files = claudeFiles();
  return files.length > 0 && files.every((f) => { try { return JSON.parse(read(f)).mcpServers?.twoseal?.args?.[0] === entry('claude', 'twoseal').args[0]; } catch { return false; } });
}
