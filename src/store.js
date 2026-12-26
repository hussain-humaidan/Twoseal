// Shared state for every Twoseal process. Each desktop app starts its own bridge
// process; they all open this one SQLite file, so SQLite is the only coordinator.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGENTS = ['claude', 'chatgpt'];
export const other = (a) => (a === 'claude' ? 'chatgpt' : 'claude');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.TWOSEAL_DATA_DIR || path.join(os.homedir(), 'Library/Application Support/Twoseal'));

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const id = (p) => `${p}_${randomBytes(5).toString('hex')}`;
const now = () => new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');

export class TwosealError extends Error {}
const fail = (m) => { throw new TwosealError(m); };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, agent TEXT NOT NULL, client_name TEXT, client_version TEXT,
  pid INTEGER, api_keys_present TEXT NOT NULL DEFAULT '[]', started_at TEXT NOT NULL, last_seen TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, description TEXT NOT NULL,
  created_by TEXT NOT NULL, assigned_to TEXT, status TEXT NOT NULL CHECK(status IN ('open','in_progress','decided','done')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), task_id TEXT NOT NULL REFERENCES tasks(id),
  sender TEXT NOT NULL, recipient TEXT NOT NULL, type TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','delivered','acknowledged')),
  reply_to TEXT REFERENCES messages(id), dedupe_key TEXT, content_hash TEXT NOT NULL,
  deliveries INTEGER NOT NULL DEFAULT 0, delivered_at TEXT, acknowledged_at TEXT, session_id TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS messages_dedupe ON messages(sender, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_inbox ON messages(recipient, status, created_at);
CREATE TABLE IF NOT EXISTS submissions(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), agent TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('proposal','critique','revision')), round INTEGER NOT NULL,
  content TEXT NOT NULL, recommendation TEXT, target_id TEXT REFERENCES submissions(id), created_at TEXT NOT NULL, session_id TEXT,
  UNIQUE(task_id, agent, kind, round));
CREATE TABLE IF NOT EXISTS issues(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), raised_by TEXT NOT NULL, round INTEGER NOT NULL,
  topic TEXT NOT NULL, argument TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS issue_positions(
  id INTEGER PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES issues(id), agent TEXT NOT NULL,
  stance TEXT NOT NULL CHECK(stance IN ('open','resolved')), comment TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS decisions(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), drafted_by TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('joint','no_agreement','human')), decision TEXT NOT NULL, rationale TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('awaiting_signature','rejected','final')), outcome TEXT,
  created_at TEXT NOT NULL, finalized_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_decision ON decisions(task_id) WHERE status IN ('awaiting_signature','final');
CREATE TABLE IF NOT EXISTS signatures(
  decision_id TEXT NOT NULL REFERENCES decisions(id), agent TEXT NOT NULL, verdict TEXT NOT NULL CHECK(verdict IN ('accept','reject')),
  reservations TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, session_id TEXT, PRIMARY KEY(decision_id, agent));
CREATE TABLE IF NOT EXISTS mac_access(agent TEXT PRIMARY KEY, accessibility INTEGER NOT NULL, checked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, session_id TEXT, project_id TEXT, task_id TEXT,
  action TEXT NOT NULL, summary TEXT NOT NULL);
`;

export class Store {
  constructor(dataDir = DATA_DIR) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dataDir, 'twoseal.db'));
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    this.db.exec(SCHEMA);
    this.session = null;
  }
  close() { this.db.close(); }
  get(sql, ...p) { return this.db.prepare(sql).get(...p); }
  all(sql, ...p) { return this.db.prepare(sql).all(...p); }
  run(sql, ...p) { return this.db.prepare(sql).run(...p); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  event(actor, action, summary, { project_id = null, task_id = null } = {}) {
    if (task_id && !project_id) project_id = this.task(task_id).project_id;
    this.run('INSERT INTO events(at,actor,session_id,project_id,task_id,action,summary) VALUES(?,?,?,?,?,?,?)',
      now(), actor, this.session, project_id, task_id, action, summary);
  }

  startSession(agent, client = {}, env = process.env) {
    const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'].filter((k) => env[k]);
    this.session = id('ses');
    this.run('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)', this.session, agent, client.name ?? null, client.version ?? null,
      process.pid, JSON.stringify(keys), now(), now());
    this.event(agent, 'connected', `${client.name ?? 'unknown client'} ${client.version ?? ''}`.trim());
    return this.session;
  }
  touch() { if (this.session) this.run('UPDATE sessions SET last_seen=? WHERE id=?', now(), this.session); }

  // ---- projects and tasks
  project(pid) { return this.get('SELECT * FROM projects WHERE id=?', pid) ?? fail(`No project ${pid}. Call list_projects.`); }
  task(tid) { return this.get('SELECT * FROM tasks WHERE id=?', tid) ?? fail(`No task ${tid}. Call get_project_context.`); }
  listProjects() { return this.all('SELECT * FROM projects ORDER BY created_at DESC'); }
  createProject(agent, { name, description }) {
    return this.tx(() => {
      const existing = this.get('SELECT * FROM projects WHERE name=?', name);
      if (existing) return { ...existing, already_existed: true };
      const p = id('prj');
      this.run('INSERT INTO projects VALUES(?,?,?,?,?)', p, name, description, agent, now());
      this.event(agent, 'create_project', name, { project_id: p });
      return this.project(p);
    });
  }
  projectContext(agent, pid) {
    const project = this.project(pid);
    return {
      project,
      tasks: this.all('SELECT * FROM tasks WHERE project_id=? ORDER BY created_at DESC', pid),
      unacknowledged_for_you: this.get("SELECT count(*) n FROM messages WHERE project_id=? AND recipient=? AND status!='acknowledged'", pid, agent).n,
      final_decisions: this.all("SELECT d.* FROM decisions d JOIN tasks t ON t.id=d.task_id WHERE t.project_id=? AND d.status='final'", pid),
      note: 'Claude and ChatGPT do not share conversation history. Only what is stored here is shared.',
    };
  }
  createTask(agent, { project_id, title, description, assigned_to }) {
    return this.tx(() => {
      this.project(project_id);
      const dup = this.get("SELECT * FROM tasks WHERE project_id=? AND title=? AND description=? AND created_by=? AND status!='done' AND created_at>?",
        project_id, title, description, agent, new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString());
      if (dup) return { ...dup, duplicate: true };
      const t = id('tsk'), ts = now();
      this.run('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?)', t, project_id, title, description, agent, assigned_to ?? null, 'open', ts, ts);
      this.event(agent, 'create_task', title, { project_id, task_id: t });
      const targets = assigned_to === 'both' || !assigned_to ? [other(agent)] : assigned_to === agent ? [] : [assigned_to];
      for (const to of targets) if (AGENTS.includes(to)) this._post('twoseal', { task_id: t, recipient: to, type: 'task', content: `New task from ${agent}: ${title}\n\n${description}` });
      return this.task(t);
    });
  }
  getTask(agent, tid) {
    const task = this.task(tid);
    return { task, messages: this.all('SELECT * FROM messages WHERE task_id=? ORDER BY created_at, rowid', tid), deliberation: this.deliberation(agent, tid) };
  }
  updateTask(agent, { task_id, status }) {
    return this.tx(() => {
      this.task(task_id);
      if (this._live(task_id)?.status === 'final' && status !== 'done') fail('This task has a final decision. It can only be marked done.');
      this._status(task_id, status); 
      this.event(agent, 'update_task', status, { task_id });
      return this.task(task_id);
    });
  }
  _status(tid, s) { this.run('UPDATE tasks SET status=?, updated_at=? WHERE id=?', s, now(), tid); }

  // ---- messages: at-least-once delivery. A message comes back on every read until acknowledged.
  _post(sender, { task_id, recipient, type, content, reply_to = null, dedupe_key = null }) {
    const t = this.task(task_id);
    const hash = sha([task_id, recipient, type, reply_to ?? '', content].join('\0'));
    if (dedupe_key) {
      const d = this.get('SELECT * FROM messages WHERE sender=? AND dedupe_key=?', sender, dedupe_key);
      if (d) return d.content_hash === hash ? { ...d, duplicate: true } : fail(`dedupe_key "${dedupe_key}" was already used for a different message (${d.id}).`);
    } else {
      const d = this.get('SELECT * FROM messages WHERE sender=? AND content_hash=? AND created_at>?', sender, hash, new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString());
      if (d) return { ...d, duplicate: true };
    }
    if (reply_to) {
      const r = this.get('SELECT * FROM messages WHERE id=?', reply_to) ?? fail(`No message ${reply_to}.`);
      if (r.task_id !== task_id) fail('reply_to belongs to a different task.');
    }
    const m = id('msg');
    this.run(`INSERT INTO messages(id,project_id,task_id,sender,recipient,type,content,created_at,status,reply_to,dedupe_key,content_hash,session_id)
      VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?)`, m, t.project_id, task_id, sender, recipient, type, content, now(), reply_to, dedupe_key, hash, this.session);
    return this.get('SELECT * FROM messages WHERE id=?', m);
  }
  postMessage(agent, a) {
    return this.tx(() => {
      const recipient = a.recipient ?? other(agent);
      if (recipient === agent) fail('You cannot send a message to yourself.');
      const m = this._post(agent, { ...a, recipient });
      if (!m.duplicate) {
        if (this.task(a.task_id).status === 'open') this._status(a.task_id, 'in_progress');
        this.event(agent, 'message', `${a.type} to ${recipient}`, { task_id: a.task_id });
      }
      return m;
    });
  }
  _ack(agent, mid) {
    const m = this.get('SELECT * FROM messages WHERE id=?', mid) ?? fail(`No message ${mid}.`);
    if (m.recipient !== agent) fail(`${mid} is addressed to ${m.recipient}, not you.`);
    if (m.status !== 'acknowledged') {
      this.run("UPDATE messages SET status='acknowledged', acknowledged_at=? WHERE id=?", now(), mid);
      this.event(agent, 'acknowledge', mid, { task_id: m.task_id });
    }
    return m;
  }
  acknowledge(agent, ids) { return this.tx(() => { ids.forEach((i) => this._ack(agent, i)); return { acknowledged: ids }; }); }
  readMessages(agent, { task_id, project_id, include_acknowledged = false, limit = 20 } = {}) {
    return this.tx(() => {
      const w = ['recipient=?'], p = [agent];
      if (task_id) { this.task(task_id); w.push('task_id=?'); p.push(task_id); }
      if (project_id) { this.project(project_id); w.push('project_id=?'); p.push(project_id); }
      if (!include_acknowledged) w.push("status!='acknowledged'");
      const rows = this.all(`SELECT * FROM messages WHERE ${w.join(' AND ')} ORDER BY created_at, rowid LIMIT ?`, ...p, limit);
      const ts = now();
      for (const m of rows) if (m.status !== 'acknowledged') {
        this.run("UPDATE messages SET status='delivered', deliveries=deliveries+1, delivered_at=coalesce(delivered_at,?) WHERE id=?", ts, m.id);
        if (m.status === 'pending') this.event(agent, 'delivered', m.id, { task_id: m.task_id });
      }
      return { messages: rows.map((m) => this.get('SELECT * FROM messages WHERE id=?', m.id)), note: rows.length ? 'Acknowledge what you have handled, or answer with respond_to_agent, which acknowledges for you.' : 'Inbox empty.' };
    });
  }
  respond(agent, { message_id, content, type = 'response', dedupe_key }) {
    return this.tx(() => {
      const orig = this._ack(agent, message_id);
      const recipient = orig.sender === 'twoseal' ? other(agent) : orig.sender;
      const m = this._post(agent, { task_id: orig.task_id, recipient, type, content, reply_to: message_id, dedupe_key });
      if (!m.duplicate) {
        if (this.task(orig.task_id).status === 'open') this._status(orig.task_id, 'in_progress');
        this.event(agent, 'message', `${type} to ${recipient}`, { task_id: orig.task_id });
      }
      return m;
    });
  }

  // ---- deliberation. Round 1 is blind proposals; each round is critique then revision, by both agents.
  _subs(tid) { return this.all('SELECT * FROM submissions WHERE task_id=? ORDER BY created_at, rowid', tid); }
  _has(subs, agent, kind, round) { return subs.some((s) => s.agent === agent && s.kind === kind && s.round === round); }
  _phase(tid) {
    const subs = this._subs(tid);
    const waiting = (kind, round) => AGENTS.filter((a) => !this._has(subs, a, kind, round));
    let w = waiting('proposal', 1);
    if (w.length) return { phase: subs.length ? 'proposing' : 'not_started', round: 1, waiting_on: w };
    for (let r = 1; ; r++) {
      w = waiting('critique', r); if (w.length) return { phase: 'critiquing', round: r, waiting_on: w };
      w = waiting('revision', r); if (w.length) return { phase: 'revising', round: r, waiting_on: w };
    }
  }
  _live(tid) { return this.get("SELECT * FROM decisions WHERE task_id=? AND status IN ('awaiting_signature','final')", tid); }
  _notClosed(tid) {
    const d = this._live(tid);
    if (d?.status === 'final') fail(`Task ${tid} already has a final decision (${d.id}).`);
    if (d) fail(`Decision ${d.id} is awaiting a signature. Sign it with record_decision before continuing the discussion.`);
  }
  // Acting on a task answers Twoseal's earlier prompts about it, so they stop showing as waiting.
  _supersede(agent, tid) {
    this.run("UPDATE messages SET status='acknowledged', acknowledged_at=? WHERE task_id=? AND recipient=? AND sender='twoseal' AND type='action_needed' AND status!='acknowledged'", now(), tid, agent);
  }
  _insertSub(agent, tid, kind, round, content, recommendation = null, target = null) {
    const s = id('sub');
    this._supersede(agent, tid);
    this.run('INSERT INTO submissions VALUES(?,?,?,?,?,?,?,?,?,?)', s, tid, agent, kind, round, content, recommendation, target, now(), this.session);
    if (this.task(tid).status === 'open') this._status(tid, 'in_progress');
    return s;
  }
  _latest(tid, agent) { return this.get("SELECT * FROM submissions WHERE task_id=? AND agent=? AND kind IN ('proposal','revision') ORDER BY round DESC, kind='revision' DESC LIMIT 1", tid, agent); }

  submitProposal(agent, { task_id, content, recommendation }) {
    return this.tx(() => {
      this._notClosed(task_id);
      if (this._has(this._subs(task_id), agent, 'proposal', 1)) fail('You already submitted your proposal. Change it later with submit_revision.');
      this._insertSub(agent, task_id, 'proposal', 1, content, recommendation);
      this.event(agent, 'proposal', recommendation, { task_id });
      const p = this._phase(task_id);
      if (p.phase === 'proposing') this._post('twoseal', { task_id, recipient: other(agent), type: 'action_needed', content: `${agent} submitted an independent proposal. It stays sealed until you submit yours with submit_proposal.` });
      else for (const a of AGENTS) this._post('twoseal', { task_id, recipient: a, type: 'action_needed', content: 'Both proposals are in and now visible. Read them with get_deliberation_status, then use submit_critique.' });
      return this.deliberation(agent, task_id);
    });
  }
  submitCritique(agent, { task_id, content, agreements = [], disagreements = [] }) {
    return this.tx(() => {
      this._notClosed(task_id);
      const p = this._phase(task_id);
      if (p.phase !== 'critiquing' || !p.waiting_on.includes(agent)) fail(`You cannot critique now: phase ${p.phase}, round ${p.round}, waiting on ${p.waiting_on.join(' and ')}.`);
      const body = agreements.length ? `${content}\n\nAgrees with:\n- ${agreements.join('\n- ')}` : content;
      this._insertSub(agent, task_id, 'critique', p.round, body, null, this._latest(task_id, other(agent)).id);
      for (const d of disagreements) {
        const i = id('iss');
        this.run('INSERT INTO issues VALUES(?,?,?,?,?,?,?)', i, task_id, agent, p.round, d.topic, d.argument, now());
        this.run("INSERT INTO issue_positions(issue_id,agent,stance,comment,created_at) VALUES(?,?,'open',?,?)", i, agent, d.argument, now());
        this.event(agent, 'disagreement', d.topic, { task_id });
      }
      this.event(agent, 'critique', `round ${p.round}, ${disagreements.length} disagreement(s)`, { task_id });
      this._post('twoseal', { task_id, recipient: other(agent), type: 'action_needed', content: `${agent} submitted a round ${p.round} critique with ${disagreements.length} disagreement(s). Read it with get_deliberation_status. ${this._phase(task_id).phase === 'revising' ? 'Next: submit_revision.' : 'Next: submit_critique.'}` });
      return this.deliberation(agent, task_id);
    });
  }
  submitRevision(agent, { task_id, content, recommendation, issue_positions = [] }) {
    return this.tx(() => {
      this._notClosed(task_id);
      const p = this._phase(task_id);
      if (p.phase !== 'revising' || !p.waiting_on.includes(agent)) fail(`You cannot revise now: phase ${p.phase}, round ${p.round}, waiting on ${p.waiting_on.join(' and ')}.`);
      const open = this.issues(task_id).filter((i) => i.status === 'open').map((i) => i.id);
      const missing = open.filter((i) => !issue_positions.some((x) => x.issue_id === i));
      if (missing.length) fail(`State a position on every open issue. Missing: ${missing.join(', ')}.`);
      this._insertSub(agent, task_id, 'revision', p.round, content, recommendation);
      for (const x of issue_positions) this._position(agent, task_id, x);
      this.event(agent, 'revision', `round ${p.round}: ${recommendation}`, { task_id });
      const next = this._phase(task_id).phase === 'revising' ? 'Next: submit_revision.' : 'Both revisions are in. Next: another submit_critique round, or draft a decision with record_decision.';
      this._post('twoseal', { task_id, recipient: other(agent), type: 'action_needed', content: `${agent} submitted a round ${p.round} revision. ${next}` });
      return this.deliberation(agent, task_id);
    });
  }
  _position(agent, tid, { issue_id, stance, comment }) {
    const i = this.get('SELECT * FROM issues WHERE id=? AND task_id=?', issue_id, tid) ?? fail(`No issue ${issue_id} on this task.`);
    this.run('INSERT INTO issue_positions(issue_id,agent,stance,comment,created_at) VALUES(?,?,?,?,?)', issue_id, agent, stance, comment, now());
    this.event(agent, `issue_${stance}`, i.topic, { task_id: tid });
  }
  // An issue counts as resolved only when both agents' latest stated positions say so.
  issues(tid) {
    return this.all('SELECT * FROM issues WHERE task_id=? ORDER BY created_at, rowid', tid).map((i) => {
      const history = this.all('SELECT agent,stance,comment,created_at FROM issue_positions WHERE issue_id=? ORDER BY id', i.id);
      const last = Object.fromEntries(AGENTS.map((a) => [a, history.filter((h) => h.agent === a).at(-1)?.stance ?? 'not_stated']));
      return { ...i, positions: last, history, status: AGENTS.every((a) => last[a] === 'resolved') ? 'resolved' : 'open' };
    });
  }
  recordDecision(agent, { task_id, decision_id, verdict, decision, rationale, kind = 'joint', reservations = '' }) {
    return this.tx(() => {
      this.task(task_id);
      if (decision_id) {
        this._supersede(agent, task_id);
        const d = this.get('SELECT * FROM decisions WHERE id=? AND task_id=?', decision_id, task_id) ?? fail(`No decision ${decision_id} on this task.`);
        if (d.status !== 'awaiting_signature') fail(`Decision ${decision_id} is already ${d.status}.`);
        if (d.drafted_by === agent) fail(`You drafted this decision. Only ${other(agent)} can complete it.`);
        if (!verdict) fail('Give a verdict: accept or reject.');
        if (verdict === 'reject' && !reservations.trim()) fail('Say why you reject it in reservations.');
        this.run('INSERT INTO signatures VALUES(?,?,?,?,?,?)', d.id, agent, verdict, reservations, now(), this.session);
        if (verdict === 'reject') {
          this.run("UPDATE decisions SET status='rejected' WHERE id=?", d.id);
        } else {
          const openIssues = this.issues(task_id).filter((i) => i.status === 'open').length;
          const reserved = this.get("SELECT count(*) n FROM signatures WHERE decision_id=? AND reservations!=''", d.id).n;
          const outcome = d.kind === 'no_agreement' ? 'no_agreement' : openIssues || reserved ? 'agreed_with_reservations' : 'full_agreement';
          this.run("UPDATE decisions SET status='final', outcome=?, finalized_at=? WHERE id=?", outcome, now(), d.id);
          this._status(task_id, 'decided');
        }
        this.event(agent, `decision_${verdict}`, d.decision, { task_id });
        this._post('twoseal', { task_id, recipient: other(agent), type: 'decision', content: `${agent} ${verdict === 'accept' ? 'accepted' : 'rejected'} decision ${d.id}.${reservations ? ` Reservations: ${reservations}` : ''}` });
      } else {
        this._notClosed(task_id);
        if (!decision || !rationale) fail('A new decision needs both decision and rationale.');
        const p = this._phase(task_id);
        if (p.phase !== 'critiquing' || p.round < 2 || p.waiting_on.length < 2) fail(`Both agents must finish proposal, critique and revision, with no half-finished round, before a decision is drafted. Now: ${p.phase}, round ${p.round}, waiting on ${p.waiting_on.join(' and ')}.`);
        const d = id('dec');
        this.run("INSERT INTO decisions(id,task_id,drafted_by,kind,decision,rationale,status,created_at) VALUES(?,?,?,?,?,?,'awaiting_signature',?)", d, task_id, agent, kind, decision, rationale, now());
        this.run("INSERT INTO signatures VALUES(?,?,'accept',?,?,?)", d, agent, reservations, now(), this.session);
        this.event(agent, 'decision_draft', decision, { task_id });
        this._post('twoseal', { task_id, recipient: other(agent), type: 'action_needed', content: `${agent} drafted a ${kind} decision (${d}):\n\n${decision}\n\nRationale: ${rationale}\n\nAccept or reject it with record_decision. You are free to reject it.` });
      }
      return this.deliberation(agent, task_id);
    });
  }
  // A note from the person to both agents. Reached only from the command line.
  humanMessage(tid, content) {
    return this.tx(() => {
      this.event('human', 'message', 'message to both agents', { task_id: tid });
      return AGENTS.map((a) => this._post('human', { task_id: tid, recipient: a, type: 'message', content }));
    });
  }
  // The person settles a task when the agents cannot. Reached only from the command line.
  humanDecision(tid, decision, rationale) {
    return this.tx(() => {
      if (this._live(tid)?.status === 'final') fail('This task already has a final decision.');
      this.run("UPDATE decisions SET status='rejected' WHERE task_id=? AND status='awaiting_signature'", tid);
      const d = id('dec'), ts = now();
      this.run("INSERT INTO decisions VALUES(?,?,'human','human',?,?,'final','human_decision',?,?)", d, tid, decision, rationale, ts, ts);
      this._status(tid, 'decided');
      this.event('human', 'human_decision', decision, { task_id: tid });
      for (const a of AGENTS) this._post('twoseal', { task_id: tid, recipient: a, type: 'decision', content: `The user decided: ${decision}\n\n${rationale}` });
      return this.get('SELECT * FROM decisions WHERE id=?', d);
    });
  }
  // viewer: an agent (sees sealed placeholders) or 'human' (sees everything).
  deliberation(viewer, tid) {
    this.task(tid);
    const p = this._phase(tid);
    const sealed = p.phase === 'proposing' && viewer !== 'human';
    const submissions = this._subs(tid).map((s) => (sealed && s.agent !== viewer ? { ...s, content: '[sealed until you submit your own proposal]', recommendation: null, sealed: true } : s));
    const decisions = this.all('SELECT * FROM decisions WHERE task_id=? ORDER BY created_at, rowid', tid)
      .map((d) => ({ ...d, signatures: this.all('SELECT agent,verdict,reservations,created_at FROM signatures WHERE decision_id=? ORDER BY created_at, rowid', d.id) }));
    const live = decisions.find((d) => d.status !== 'rejected');
    const issues = this.issues(tid);
    const lastRound = Math.max(1, ...submissions.map((s) => s.round));
    const state = live?.status === 'final' ? { phase: 'closed', round: lastRound, waiting_on: [] }
      : live ? { phase: 'awaiting_signature', round: lastRound, waiting_on: [other(live.drafted_by)] } : p;
    return {
      task_id: tid, ...state, submissions, issues,
      open_disagreements: issues.filter((i) => i.status === 'open').length,
      latest_recommendations: sealed ? null : Object.fromEntries(AGENTS.map((a) => [a, this._latest(tid, a)?.recommendation ?? null])),
      decisions, outcome: live?.outcome ?? 'undecided',
    };
  }

  // ---- handoff: who has something to do right now
  handoffs() {
    return Object.fromEntries(AGENTS.map((a) => [a, {
      unread: this.all("SELECT id,task_id,sender,type,created_at,status FROM messages WHERE recipient=? AND status!='acknowledged' ORDER BY created_at, rowid", a),
      turns: this.all("SELECT id,title FROM tasks WHERE status='in_progress'").flatMap((t) => {
        const d = this.deliberation('human', t.id);
        return d.phase !== 'not_started' && d.waiting_on.includes(a) ? [{ task_id: t.id, title: t.title, phase: d.phase, round: d.round }] : [];
      }),
    }]));
  }
}
