import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, relative, sep } from 'node:path';
const root = new URL('../../../vendor/hermes-shared/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('MANIFEST.json', root), 'utf8'));
for (const file of manifest.files) {
  const bytes = readFileSync(new URL(file.path, root));
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== file.sha256 || bytes.length !== file.bytes) throw new Error(`Vendor changed: ${file.path}`);
}
const metadata = new Set(['MANIFEST.json', '.gitattributes']);
const listed = new Set(manifest.files.map(file => file.path));
const rootPath = fileURLToPath(root);
const extra = readdirSync(rootPath, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(rootPath, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter(path => !metadata.has(path) && !listed.has(path));
if (extra.length) throw new Error(`Vendor files outside MANIFEST.json: ${extra.join(', ')}`);
console.log(`Unmodified upstream ${manifest.tag}@${manifest.sourceSha}: ${manifest.files.length} files verified, no extra files`);
