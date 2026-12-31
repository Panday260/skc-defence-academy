// Store layer tests using a real local libSQL file (same client + SQL as
// Turso cloud). Run: npm test
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClient } from '@libsql/client';
import { createStore, StoreConflictError } from '../lib/store.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-store-test-'));
const seedDbFile = path.join(tmp, 'seed-db.json');
const seed = {
  academy: { name: 'SKC Test' },
  users: [{ id: 'u1', name: 'Student One', purchasedCourses: ['phase2_1'] }],
  orders: [{ id: 'o1', status: 'SUCCESS' }],
  courses: [{ id: 'c1', title: 'Batch' }],
};
fs.writeFileSync(seedDbFile, JSON.stringify(seed));

function makeStore(dbFile, seedOverride) {
  const client = createClient({ url: 'file:' + dbFile });
  const file = seedOverride
    ? (() => { const f = path.join(tmp, 'seed-' + Math.random() + '.json'); fs.writeFileSync(f, JSON.stringify(seedOverride)); return f; })()
    : seedDbFile;
  return createStore({ dataDir: tmp, seedDbFile: file, client });
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log('PASS', name);
}

// 1. Seed on empty DB
const dbFile = path.join(tmp, 'main.db');
await check('seed-on-empty imports seed data', async () => {
  const store = makeStore(dbFile);
  const db = await store.readDb();
  assert.equal(db.users.length, 1);
  assert.equal(db.orders[0].status, 'SUCCESS');
});

// 2. Second instance (simulating redeploy/restart) must NOT overwrite,
//    even if the seed file changed.
await check('restart/redeploy never overwrites permanent data', async () => {
  const store1 = makeStore(dbFile);
  const db = await store1.readDb();
  db.users.push({ id: 'u2', name: 'Student Two', purchasedCourses: [] });
  await store1.writeDb(db);

  const changedSeed = { ...seed, users: [], orders: [] };
  const store2 = makeStore(dbFile, changedSeed);
  const db2 = await store2.readDb();
  assert.equal(db2.users.length, 2, 'existing students must survive redeploy');
  assert.equal(db2.orders.length, 1);
});

// 3. Only changed collections are written; unchanged keep version.
await check('unchanged collections are not rewritten', async () => {
  const client = createClient({ url: 'file:' + dbFile });
  const before = await client.execute("SELECT key, version FROM skc_store WHERE key LIKE 'db:%'");
  const store = makeStore(dbFile);
  const db = await store.readDb();
  db.courses[0].title = 'Batch Renamed';
  await store.writeDb(db);
  const after = await client.execute("SELECT key, version FROM skc_store WHERE key LIKE 'db:%'");
  const vBefore = Object.fromEntries(before.rows.map((r) => [r.key, Number(r.version)]));
  const vAfter = Object.fromEntries(after.rows.map((r) => [r.key, Number(r.version)]));
  assert.equal(vAfter['db:courses'], vBefore['db:courses'] + 1);
  assert.equal(vAfter['db:users'], vBefore['db:users']);
  assert.equal(vAfter['db:orders'], vBefore['db:orders']);
});

// 4. Concurrent writers: second stale write fails loudly, first save kept.
await check('stale concurrent write conflicts instead of clobbering', async () => {
  const a = makeStore(dbFile);
  const b = makeStore(dbFile);
  const dbA = await a.readDb();
  const dbB = await b.readDb();
  dbA.users.push({ id: 'u3', name: 'From A', purchasedCourses: [] });
  await a.writeDb(dbA);
  dbB.users.push({ id: 'u4', name: 'From B', purchasedCourses: [] });
  await assert.rejects(() => b.writeDb(dbB), StoreConflictError);
  const verify = await makeStore(dbFile).readDb();
  assert.ok(verify.users.some((u) => u.id === 'u3'), 'first save kept');
  assert.ok(!verify.users.some((u) => u.id === 'u4'), 'stale save rejected, not merged silently');
});

// 5. Write failure surfaces as error (broken client).
await check('write failure throws instead of false success', async () => {
  const store = makeStore(path.join(tmp, 'fail.db'));
  const db = await store.readDb();
  db.users.push({ id: 'ux', name: 'X' });
  // Break the backend after read: point client at a closed/invalid target.
  store.client = {
    transaction: async () => { throw new Error('network down'); },
    execute: async () => { throw new Error('network down'); },
  };
  await assert.rejects(() => store.writeDb(db), /network down/);
});

// 6. Traffic + attempts persist and survive a new instance.
await check('traffic and attempts persist across instances', async () => {
  const s1 = makeStore(dbFile);
  const traffic = await s1.readTraffic();
  traffic.totalVisits = (traffic.totalVisits || 0) + 5;
  await s1.writeTraffic(traffic);
  const attempts = await s1.readAttempts();
  attempts.unshift({ id: 'att1', testId: 't1', score: 10 });
  await s1.writeAttempts(attempts);

  const s2 = makeStore(dbFile);
  assert.ok((await s2.readTraffic()).totalVisits >= 5);
  assert.equal((await s2.readAttempts())[0].id, 'att1');
});

// 7. replaceDb (admin import) updates existing collections.
await check('admin import replaces content via replaceDb', async () => {
  const store = makeStore(dbFile);
  const db = await store.readDb();
  db.academy = { name: 'Imported Academy' };
  await store.replaceDb(db);
  const verify = await makeStore(dbFile).readDb();
  assert.equal(verify.academy.name, 'Imported Academy');
  assert.ok(verify.users.length >= 3, 'users not wiped by import of same data');
});

// 8. File fallback backend: atomic write + read back.
await check('file fallback reads/writes local JSON', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-file-test-'));
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(seed));
  const store = createStore({ dataDir: dir, env: {} });
  assert.equal(store.mode, 'file');
  const db = await store.readDb();
  db.users.push({ id: 'u9', name: 'Local' });
  await store.writeDb(db);
  const again = await createStore({ dataDir: dir, env: {} }).readDb();
  assert.equal(again.users.length, 2);
});

// 9. Importing an OLD backup must not delete newer records (31 Dec bug:
//    freeTests 4 -> 1 after a stale copy replaced the collection).
await check('old backup import never deletes newer records', async () => {
  const store = makeStore(dbFile);
  const db = await store.readDb();
  db.freeTests = [{ id: 'ft_new', title: 'New' }, { id: 'ft_a', title: 'A' }, { id: 'ft_b', title: 'B' }, { id: 'ft_c', title: 'C' }];
  await store.writeDb(db);
  await store.replaceDb({ academy: db.academy, freeTests: [{ id: 'ft_new', title: 'New (old copy)' }] });
  const verify = await makeStore(dbFile).readDb();
  assert.equal(verify.freeTests.length, 4, 'stale import must keep all 4 free tests');
});

// 10. A save dropping 2+ protected records at once is blocked; deleting
//     one record still works.
await check('bulk shrink save is blocked, single delete works', async () => {
  const store = makeStore(dbFile);
  const db = await store.readDb();
  db.freeTests = db.freeTests.slice(0, 1);
  await assert.rejects(() => store.writeDb(db), StoreConflictError);
  const db2 = await store.readDb();
  db2.freeTests = db2.freeTests.slice(0, 3);
  await store.writeDb(db2);
  assert.equal((await makeStore(dbFile).readDb()).freeTests.length, 3);
});

console.log(`\nAll ${passed} store tests passed.`);
