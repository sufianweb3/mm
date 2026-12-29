// Assemble the static dashboard into `public/` for Netlify's CDN.
// Zero dependencies: copies src/web plus the /shared ES modules the browser imports.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(root, 'src', 'web'), out, { recursive: true });
fs.cpSync(path.join(root, 'src', 'shared'), path.join(out, 'shared'), { recursive: true });

let count = 0;
let bytes = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else { count++; bytes += fs.statSync(full).size; }
  }
}
walk(out);
console.log(`public/ assembled: ${count} files, ${(bytes / 1024).toFixed(1)} KB`);
