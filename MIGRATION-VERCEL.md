# SKC Defence: Render -> Vercel + Permanent Database

## Architecture (simple)
- Vercel serves the site (public/ static + clean page URLs) and runs
  api/index.js (the same Express app) as a serverless function for /api/*.
- Student/admin data (users, orders, courses, tests, phase2, ...) lives in
  Turso (permanent cloud DB), one row per collection in table `skc_store`,
  each row version-checked. Traffic + test attempts are rows too.
- New file uploads go to Vercel Blob. Files over ~3.5MB upload directly
  browser -> Blob (Vercel functions cap request bodies at 4.5MB); the save
  route receives the Blob URL.
- Legacy repo uploads (~370MB) are excluded from the Vercel deployment
  (.vercelignore) and served through /uploads/* rewrites to the Render
  origin until scripts/migrate-uploads-to-blob.js moves them to Blob and
  rewrites DB URLs. Top-level logo/banner/poster/QR stay in the deployment.
- `node server.js` still works locally / on Render (file fallback when
  Turso env vars are absent).

## Data-loss protections
1. Seed-once: data/db.json imports into Turso ONLY if the permanent DB is
   empty and never seeded. Redeploys/restarts never overwrite.
2. Confirm-before-success: API success only after permanent DB confirms;
   failures return an error, never a false "saved".
3. Version-checked writes: a stale concurrent save fails with 409 instead
   of erasing someone else's save. Traffic/attempt writes auto-retry.
4. writeDb never deletes top-level collections.
5. Half-configured Turso env (only one of URL/token) crashes loudly
   instead of silently using ephemeral files.
6. Uploads on Vercel without Blob token return 503 "NOT saved".

## Env vars (Vercel Project Settings -> Environment Variables)
- TURSO_DATABASE_URL, TURSO_AUTH_TOKEN (both, Production + Preview)
- BLOB_READ_WRITE_TOKEN (auto-added when Blob store is connected)
- ADMIN_PIN (optional extra admin PIN)

## Cutover checklist
1. Create Turso DB + token; create Vercel project from GitHub repo;
   connect Blob store; set env vars. Deploy preview.
2. Verify on preview link: /api/admin/health counts match live
   (users/orders/courses...), login with an existing student, admin save
   a test change, redeploy, confirm the change + counts survive.
3. Freeze admin edits on Render; export live DB (Admin -> export) and
   import into Vercel (Admin -> import) if anything changed since seed;
   re-verify counts.
4. Point students to the Vercel link / custom domain. Keep Render running
   as backup + legacy-upload origin.
5. Run scripts/migrate-uploads-to-blob.js --apply, verify PDFs/photos,
   then remove /uploads/* rewrites from vercel.json and redeploy.
6. After 1-2 stable weeks, retire Render. Keep DB export backups weekly.
