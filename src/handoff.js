// Handoff alerts. MCP cannot wake a model, so Twoseal tells the person instead, and
// offers each app's documented deep link, which opens a new chat with the prompt
// filled in. The person still presses Send.
import { execFile } from 'node:child_process';

export const APP = { claude: 'Claude', chatgpt: 'ChatGPT' };
export const PROMPT = 'Use the Twoseal tools: call read_agent_messages, then get_deliberation_status for each task mentioned, and do whatever is waiting on you. Give your own view, then tell me who needs to act next.';
export const deepLink = (agent) => agent === 'claude'
  ? `claude://claude.ai/new?q=${encodeURIComponent(PROMPT)}`
  : `codex://threads/new?prompt=${encodeURIComponent(PROMPT)}`;
export const openApp = (agent) => new Promise((res, rej) => execFile('/usr/bin/open', [deepLink(agent)], (e) => (e ? rej(e) : res())));

export function notify(title, body) {
  if (process.env.TWOSEAL_APP) { console.log(JSON.stringify({ notify: { title, body } })); return; } // the app shows it
  const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"\nend run';
  execFile('/usr/bin/osascript', ['-e', script, title, body], (e) => { if (e) console.error('Notification failed:', e.message); });
}

// Alerts once per message, and only if its app has not collected it within the grace period.
export function watch(store, { graceMs = 5000, everyMs = 2000, onNotify = notify } = {}) {
  const seen = new Set();
  let first = true;
  const tick = () => {
    for (const [agent, h] of Object.entries(store.handoffs())) {
      const fresh = h.unread.filter((m) => m.status === 'pending' && !seen.has(m.id) && Date.now() - Date.parse(m.created_at) >= graceMs);
      fresh.forEach((m) => seen.add(m.id));
      if (!fresh.length) continue;
      const from = [...new Set(fresh.map((m) => m.sender))].map((s) => APP[s] ?? 'Twoseal').join(' and ');
      onNotify(`${APP[agent]} needs to act`, first ? `${fresh.length} message(s) waiting` : `${fresh.length} new message(s) from ${from}`);
    }
    first = false;
  };
  const timer = setInterval(() => { try { tick(); } catch (e) { console.error('Watcher:', e.message); } }, everyMs);
  return { tick, stop: () => clearInterval(timer) };
}
