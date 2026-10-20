import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../../../vendor/hermes-shared/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('MANIFEST.json', root), 'utf8'));
for (const file of manifest.files) {
  const bytes = readFileSync(new URL(file.path, root));
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== file.sha256 || bytes.length !== file.bytes) throw new Error(`Vendor changed: ${file.path}`);
}
console.log(`Unmodified upstream ${manifest.tag}@${manifest.sourceSha}: ${manifest.files.length} files verified`);
