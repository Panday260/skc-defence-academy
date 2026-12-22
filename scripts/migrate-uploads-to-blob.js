// One-time migration: legacy repo uploads (public/uploads/**, ~370MB)
// -> Vercel Blob, then rewrite "/uploads/..." URLs inside the permanent
// DB to the new Blob URLs. Old URLs keep working through the vercel.json
// /uploads/* rewrites until this has run and been verified.
//
// Usage (after Blob store + Turso env vars exist):
//   BLOB_READ_WRITE_TOKEN=... TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... \
//     node scripts/migrate-uploads-to-blob.js            # dry run: list only
//     node scripts/migrate-uploads-to-blob.js --apply    # upload + rewrite DB
//
// Safety: never deletes local files, never touches collections other than
// URL string replacement, writes the mapping to uploads-blob-mapping.json
// (do not commit it), and the DB write goes through the version-checked
// store so a concurrent admin save cannot be clobbered.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { put, head } from '@vercel/blob';
import { createStoreFromEnv } from '../lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const uploadsDir = path.join(root, 'public', 'uploads');
const apply = process.argv.includes('--apply');
const token = process.env.BLOB_READ_WRITE_TOKEN;

const MIME = {
  '.pdf': 'application/pdf', '.html': 'text/html', '.htm': 'text/html',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
};

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = walk(uploadsDir).filter((f) => path.dirname(f) !== uploadsDir);
const totalMb = files.reduce((s, f) => s + fs.statSync(f).size, 0) / 1024 / 1024;
console.log(`${files.length} legacy files, ${totalMb.toFixed(1)} MB total`);
console.log('Vercel Blob Hobby free allowance: 1 GB storage / 10 GB transfer per month.');

if (!apply) {
  console.log('Dry run only. Re-run with --apply (and BLOB_READ_WRITE_TOKEN set) to upload.');
  process.exit(0);
}
if (!token) {
  console.error('BLOB_READ_WRITE_TOKEN is not set. Aborting, nothing uploaded.');
  process.exit(1);
}

const mapping = {};
for (const file of files) {
  const rel = path.relative(path.join(root, 'public'), file).split(path.sep).join('/');
  const pathname = rel; // uploads/pdfs/xyz.pdf etc.
  const body = fs.readFileSync(file);
  const blob = await put(pathname, body, {
    access: 'public',
    token,
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
  });
  const meta = await head(blob.url, { token });
  if (meta.size !== body.length) {
    throw new Error(`Size mismatch for ${rel}: local ${body.length} vs blob ${meta.size}. Stopping before DB rewrite.`);
  }
  mapping['/' + rel] = blob.url;
  console.log(`OK ${rel} -> ${blob.url}`);
}

fs.writeFileSync(
  path.join(root, 'uploads-blob-mapping.json'),
  JSON.stringify(mapping, null, 2)
);
console.log('Mapping saved to uploads-blob-mapping.json (do not commit).');

// Rewrite URLs inside the permanent DB (string replacement per collection).
const store = await createStoreFromEnv({
  dataDir: path.join(root, 'data'),
  seedDbFile: path.join(root, 'data', 'db.json'),
});
const db = await store.readDb();
let replacements = 0;
for (const [collection, value] of Object.entries(db)) {
  let raw = JSON.stringify(value);
  const before = raw;
  for (const [oldUrl, newUrl] of Object.entries(mapping)) {
    raw = raw.split(oldUrl).join(newUrl);
  }
  if (raw !== before) {
    replacements += (before.length - raw.length) !== 0 ? 1 : 0;
    db[collection] = JSON.parse(raw);
    console.log(`Rewrote URLs in collection: ${collection}`);
  }
}
await store.writeDb(db);
console.log(`Done. ${Object.keys(mapping).length} files on Blob, DB URLs updated.`);
console.log('Verify PDFs/photos on the Vercel test link, THEN remove the /uploads/* rewrites from vercel.json.');
