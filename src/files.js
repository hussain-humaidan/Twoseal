// The one folder Claude and ChatGPT share: ~/Downloads/Twoseal Shared. Files are ordinary files
// there, never copied into Twoseal's database. Nothing outside the folder can be read or written.
// Autopilot runs open the folder directly; these functions serve chats that have no file access.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { TwosealError } from './store.js';

const MAX = 5 * 1024 * 1024, LIST = 300;
const fail = (m) => { throw new TwosealError(m); };
export const SHARED = process.env.TWOSEAL_SHARED_DIR || path.join(os.homedir(), 'Downloads', 'Twoseal Shared');

export function sharedDir() {
  fs.mkdirSync(SHARED, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync(SHARED);
  if (real !== path.join(fs.realpathSync(path.dirname(SHARED)), path.basename(SHARED))) fail(`${SHARED} is a link to another place. Replace it with an ordinary folder.`);
  return real;
}
export function listShared() {
  const root = sharedDir(), files = [];
  const walk = (dir, depth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || files.length >= LIST) continue; // links are neither file nor folder here, so they are left out
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(f, depth + 1);
      else if (e.isFile()) { const s = fs.statSync(f); files.push({ name: path.relative(root, f), bytes: s.size, modified: s.mtime.toISOString() }); }
    }
  };
  walk(root, 0);
  return { folder: root, files: files.sort((a, b) => (a.modified < b.modified ? 1 : -1)), truncated: files.length >= LIST };
}
export async function readShared(name) {
  const root = sharedDir(); let f;
  try { f = fs.realpathSync(path.resolve(root, name)); } catch { fail(`There is no ${name} in ${root}`); }
  if (!f.startsWith(root + path.sep)) fail('Only files inside the shared folder can be opened.');
  const s = fs.statSync(f);
  if (!s.isFile()) fail(`${name} is not a file.`);
  const info = { name: path.relative(root, f), bytes: s.size, modified: s.mtime.toISOString() };
  const head = Buffer.alloc(64), fd = fs.openSync(f, 'r'); try { fs.readSync(fd, head, 0, 64, 0); } finally { fs.closeSync(fd); }
  if (isImage(head)) { const image = await picture(f, head); if (image) return { info, image }; }
  if (s.size > MAX) return { info, note: 'This file is over 5 MB, so its contents cannot be shown here.' };
  const buf = fs.readFileSync(f), text = buf.toString('utf8');
  if (buf.includes(0) || !Buffer.from(text).equals(buf)) return { info, note: 'This file is not text or a supported image, so its contents cannot be shown here.' };
  return { info, text };
}
// Never overwrites: a second plan.md becomes "plan (2).md".
export function saveShared(name, content) {
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,119}$/.test(name)) fail('Use a plain file name: letters, digits, spaces, dots, dashes, brackets and underscores.');
  if (Buffer.byteLength(content) > MAX) fail('Files are limited to 5 MB.');
  const root = sharedDir(), ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const out = n === 1 ? name : `${base} (${n})${ext}`, f = path.join(root, out);
    try { fs.writeFileSync(f, content, { flag: 'wx', mode: 0o600 }); return { name: out, folder: root, bytes: Buffer.byteLength(content) }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (fs.lstatSync(f).isFile() && fs.readFileSync(f, 'utf8') === content) return { name: out, folder: root, bytes: Buffer.byteLength(content), duplicate: true };
  }
  fail('There are too many files with this name.');
}

const type = (h) => {
  const s = h.toString('latin1');
  if (s.startsWith('\x89PNG')) return 'png';
  if (s.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (s.startsWith('GIF8')) return 'gif';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'webp';
  if (/^(heic|heix|mif1)$/.test(s.slice(8, 12)) && s.slice(4, 8) === 'ftyp') return 'heic';
  if (s.startsWith('II*\0') || s.startsWith('MM\0*')) return 'tiff';
};
const isImage = (h) => type(h) !== undefined;
// An MCP picture at most 1568 px on its long side. macOS's own sips converts, so HEIC and TIFF work.
async function picture(file, head) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twoseal-img-')), fmt = ['jpeg', 'heic'].includes(type(head)) ? 'jpeg' : 'png', out = path.join(dir, `view.${fmt}`);
  const sips = async (...a) => (await promisify(execFile)('/usr/bin/sips', a, { timeout: 30_000 })).stdout;
  try {
    const size = (await sips('-g', 'pixelWidth', '-g', 'pixelHeight', file)).match(/\d+$/gm).map(Number);
    await sips('-s', 'format', fmt, ...(Math.max(...size) > 1568 ? ['-Z', '1568'] : []), file, '--out', out);
    return { type: 'image', data: fs.readFileSync(out).toString('base64'), mimeType: `image/${fmt}` };
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
