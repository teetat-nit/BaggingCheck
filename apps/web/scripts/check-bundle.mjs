// Quality gate (spec section 11): initial JS <= 250 KB gzip.
// "Initial" = JS files referenced by dist/index.html (lazy route chunks are excluded).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = 250 * 1024;
const dist = join(import.meta.dirname, '..', 'dist');
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);

let total = 0;
for (const f of files) {
  const gz = gzipSync(readFileSync(join(dist, f))).length;
  total += gz;
  console.log(`${f}: ${(gz / 1024).toFixed(1)} KB gzip`);
}
console.log(
  `Initial JS total: ${(total / 1024).toFixed(1)} KB gzip (budget ${BUDGET_BYTES / 1024} KB)`,
);
if (files.length === 0 || total > BUDGET_BYTES) {
  console.error(files.length === 0 ? 'No initial JS found' : 'Bundle budget exceeded');
  process.exit(1);
}
