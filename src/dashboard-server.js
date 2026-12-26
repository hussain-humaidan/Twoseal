// Read-only dashboard, reachable from this Mac only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, Store } from './store.js';
import { deepLink } from './handoff.js';
import { listShared } from './files.js';

const files = () => { try { return listShared(); } catch (e) { return { error: e.message, files: [] }; } };

export function createDashboard(store) {
  const page = fs.readFileSync(path.join(ROOT, 'src', 'dashboard.html'));
  return http.createServer((req, res) => {
    const port = req.socket.localPort;
    // Refuse other host names, so a website cannot reach this through DNS rebinding.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) { res.writeHead(403).end(); return; }
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const json = (v) => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(v)); };
    try {
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" });
        res.end(page);
      } else if (url.pathname === '/api/overview') {
        json({
          tasks: store.all('SELECT t.*, p.name project_name FROM tasks t JOIN projects p ON p.id=t.project_id ORDER BY t.updated_at DESC'),
          handoffs: store.handoffs(), links: { claude: deepLink('claude'), chatgpt: deepLink('chatgpt') },
          sessions: store.all('SELECT * FROM sessions ORDER BY started_at DESC LIMIT 20'),
        });
      } else if (url.pathname === '/api/task') {
        const tid = url.searchParams.get('id') ?? '';
        const t = store.getTask('human', tid);
        json({ ...t, project: store.project(t.task.project_id),
          files: files(),
          events: store.all('SELECT e.*, s.client_name, s.client_version FROM events e LEFT JOIN sessions s ON s.id=e.session_id WHERE e.task_id=? ORDER BY e.id', tid) });
      } else res.writeHead(404).end();
    } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message })); }
  });
}
