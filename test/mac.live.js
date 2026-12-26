// Live check on this Mac: node test/mac.live.js [guards|effectcraft|blender]. The groups are independent
// and can run at the same time (npm run check:mac). Uses its own policy and database, so the
// real "ask" policy is untouched. The client is simulated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT } from '../src/store.js';

const only = process.argv[2];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twoseal-mac-'));
const run = path.join(ROOT, 'build', `check-${Date.now()}-${only ?? 'all'}`); fs.mkdirSync(run, { recursive: true });
const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/automation-policy.json')));
for (const k of ['finder_new_folder', 'ax_inspect', 'blender_render_frame']) p.operations[k] = 'allow';
p.operations.browser_open_url = 'deny';
const pf = path.join(dir, 'policy.json'); fs.writeFileSync(pf, JSON.stringify(p));
const c = new Client({ name: 'simulated-live-check', version: '0' });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src/mac.js'), '--agent', 'claude'], env: { PATH: process.env.PATH, HOME: process.env.HOME, TWOSEAL_DATA_DIR: dir, TWOSEAL_POLICY: pf, TWOSEAL_SHARED_DIR: run } }));
const raw = (name, a = {}) => c.callTool({ name, arguments: a }, undefined, { timeout: 600_000 });
const ok = async (n, a) => { const r = await raw(n, a); if (r.isError) throw new Error(`${n}: ${r.content[0].text}`); return r; };
const no = async (n, a, re) => { const r = await raw(n, a); assert.ok(r.isError, n); assert.match(r.content[0].text, re); };
const step = async (group, name, fn) => { if (only && only !== group) return; try { const v = await fn(); console.log('PASS', name, v ?? ''); } catch (e) { process.exitCode = 1; console.log('FAIL', name, '-', e.message.slice(0, 400)); } };

await step('guards', 'policy denial', () => no('browser_open_url', { browser: 'safari', url: 'https://example.com' }, /denies/));
await step('guards', 'non-web address refused', () => no('browser_open_url', { browser: 'safari', url: 'file:///etc/passwd' }, /./));
await step('guards', 'unapproved app refused', () => no('ax_press', { bundle_id: 'com.anthropic.claudefordesktop', role: 'AXButton', label: 'Allow' }, /not an approved app/));
await step('guards', 'path outside folder refused', () => no('finder_new_folder', { parent: '/Users', name: 'x' }, /outside the shared folder/));
await step('guards', 'approval dialog times out as refusal', () => { assert.equal(JSON.parse(execFileSync(path.join(ROOT, 'bin/twoseal-mac'), ['confirm', 'Twoseal self-test', 'This closes by itself. No action needed.', '2'])).allowed, false); });
await step('guards', 'Finder creates a folder', async () => { await ok('finder_new_folder', { parent: run, name: 'made by Finder' }); assert.ok(fs.existsSync(path.join(run, 'made by Finder'))); });
await step('guards', 'Accessibility reads Finder layout', async () => { const t = (await ok('ax_inspect', { bundle_id: 'com.apple.finder', depth: 2 })).content[0].text; assert.match(t, /AXMenuBar/); });
await step('effectcraft', 'EffectCraft builds, previews and saves a project', async () => {
  await ok('effectcraft_edit', { tool: 'open_project', args: { new: true } });
  await ok('effectcraft_edit', { tool: 'execute_command', args: { command: 'comp.new', params: { name: 'Twoseal', width: 1280, height: 720, frameRate: 30, duration: 2 } } });
  await ok('effectcraft_edit', { tool: 'execute_command', args: { command: 'layer.newSolid', params: { color: '#204060' } } });
  await ok('effectcraft_edit', { tool: 'execute_command', args: { command: 'layer.newText', params: { text: 'Made through Twoseal', size: 90, fill: '#ffffff' } } });
  const img = (await ok('effectcraft_read', { tool: 'render_preview', args: {} })).content.find((x) => x.type === 'image');
  assert.ok(img); fs.writeFileSync(path.join(run, 'effectcraft.png'), Buffer.from(img.data, 'base64'));
  await ok('effectcraft_edit', { tool: 'save_project', args: { path: path.join(run, 'demo.ecproj') } });
  assert.ok(fs.statSync(path.join(run, 'demo.ecproj')).size > 0);
});
await step('effectcraft', 'EffectCraft cannot save outside the folder', async () => { const out = path.join(dir, 'escape.ecproj'); await raw('effectcraft_edit', { tool: 'save_project', args: { path: out } }); assert.ok(!fs.existsSync(out)); });
await step('blender', 'Blender renders a frame', async () => {
  const b = path.join(run, 'cube.blend');
  execFileSync('/Applications/Blender.app/Contents/MacOS/Blender', ['--background', '--factory-startup', '--python-expr', `import bpy\nbpy.context.scene.render.resolution_percentage=25\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(b)})`], { stdio: 'ignore' });
  return JSON.parse((await ok('blender_render_frame', { path: b, frame: 1 })).content[0].text).rendered;
});
console.log('Files:', run);
await c.close(); fs.rmSync(dir, { recursive: true });
