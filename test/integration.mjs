// Local integration test (file-fallback mode). Not part of npm test.
// Usage: SKC_DATA_DIR=/tmp/skc-it-data ADMIN_PIN=testpin PORT=5199 node server.js &
//        node test/integration.mjs
const BASE = 'http://localhost:' + (process.env.PORT || 5199);
const PIN = process.env.ADMIN_PIN || 'testpin';
let passed = 0;
function ok(name, cond, extra = '') {
  if (!cond) throw new Error('FAIL ' + name + ' ' + extra);
  passed++;
  console.log('PASS', name);
}
async function j(path, opts = {}) {
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch (e) {}
  return { status: res.status, body, text, headers: res.headers };
}
const admin = { 'x-admin-pin': PIN, 'Content-Type': 'application/json' };

// Pages
for (const p of ['/', '/login', '/paid-courses', '/phase2', '/ebooks']) {
  const r = await j(p);
  ok('page ' + p, r.status === 200 && r.text.includes('SKC'), 'status ' + r.status);
}
const api404 = await j('/api/nope');
ok('unknown api 404 json', api404.status === 404 && api404.body.success === false);

// Health counts (seeded from backup copy)
const health = await j('/api/admin/health', { headers: admin });
ok('health counts', health.body.success && health.body.data.counts.users >= 12,
  JSON.stringify(health.body.data && health.body.data.counts));
console.log('   counts:', JSON.stringify(health.body.data.counts),
  'orders:', JSON.stringify(health.body.data.ordersByStatus),
  'mode:', health.body.data.storageMode);

// Login naam+mobile (new test student)
const login = await j('/api/users/auth', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Migration Test Student', phone: '9000000001', targetExam: 'Airforce' }),
});
ok('login name+mobile', login.body.success && login.body.user.phone === '9000000001');
const testUser = login.body.user;

// Checkout (course -> pending approval, order saved)
const courses = await j('/api/courses');
const courseId = courses.body.data[0].id;
const checkout = await j('/api/checkout', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    userId: testUser.id, itemId: courseId, itemTitle: 'Test Batch', itemType: 'course',
    amount: 99, studentName: testUser.name, studentPhone: testUser.phone, paymentRef: 'TEST-UTR-1',
  }),
});
ok('checkout order pending', checkout.body.success && checkout.body.order.status === 'PENDING_APPROVAL');

// Admin approve -> access granted
const approve = await j(`/api/orders/${checkout.body.order.id}/approve`, { method: 'POST', headers: admin, body: '{}' });
ok('admin approve grants', approve.body.success && approve.body.user.purchasedCourses.includes(courseId));

// Admin save: create test course + academy setting
const newCourse = await j('/api/courses', {
  method: 'POST', headers: admin,
  body: JSON.stringify({ title: 'Migration Test Course', price: 123 }),
});
ok('admin create course', newCourse.body.success && newCourse.body.data.title === 'Migration Test Course');
const acad = await j('/api/academy', {
  method: 'PUT', headers: admin,
  body: JSON.stringify({ migrationTestMark: 'saved-' + Date.now() }),
});
ok('admin academy save', acad.body.success && !!acad.body.data.migrationTestMark);
console.log('   MARKER_COURSE_ID=' + newCourse.body.data.id);
console.log('   MARKER_ACADEMY=' + acad.body.data.migrationTestMark);

// Upload small image via /api/upload
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
const fd = new FormData();
fd.append('file', new Blob([png], { type: 'image/png' }), 'test.png');
const up = await fetch(BASE + '/api/upload', { method: 'POST', headers: { 'x-admin-pin': PIN }, body: fd });
const upBody = await up.json();
ok('upload small image', upBody.success && upBody.url.startsWith('/uploads/'), JSON.stringify(upBody));
console.log('   UPLOAD_URL=' + upBody.url);

// Direct-upload URL field path (simulates browser->Blob for large PDF)
const fd2 = new FormData();
fd2.append('title', 'Direct Upload Test PDF');
fd2.append('pdfFileUrl', 'https://example.public.blob.vercel-storage.com/uploads/pdfs/direct-test.pdf');
fd2.append('pdfFileName', 'direct-test.pdf');
fd2.append('pdfFileSize', String(9 * 1024 * 1024));
const direct = await fetch(BASE + `/api/courses/${courseId}/pdfs`, {
  method: 'POST', headers: { 'x-admin-pin': PIN }, body: fd2,
});
const directBody = await direct.json();
ok('direct blob URL accepted in save route',
  directBody.success && directBody.data.url.includes('blob.vercel-storage.com') && directBody.data.size === '9.0 MB',
  JSON.stringify(directBody));

// Test attempt submit + leaderboard
const att = await j('/api/tests/submit-attempt', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ testId: 'migration-test', studentName: 'Migration Test Student', studentPhone: '9000000001', score: 18, maxMarks: 20 }),
});
ok('attempt submit', att.body.success && att.body.data.rank >= 1);
const board = await j('/api/tests/migration-test/leaderboard');
ok('leaderboard', board.body.success && board.body.data.totalAttempts >= 1);

// Traffic ping + admin stats
const ping = await j('/api/traffic/ping', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ section: 'Home', device: 'Mobile' }),
});
ok('traffic ping', ping.body.success);
const traffic = await j('/api/admin/traffic', { headers: admin });
ok('traffic stats', traffic.body.success && traffic.body.data.totalVisits >= 1);

// PDF watermark download (local test pdf placed by runner)
const pdf = await fetch(BASE + '/api/pdf/download?file=migration-test.pdf&studentName=Test%20Student&studentPhone=9000000001&studentId=SKC-1');
const pdfBytes = Buffer.from(await pdf.arrayBuffer());
ok('pdf watermark download', pdf.status === 200 && pdfBytes.subarray(0, 4).toString() === '%PDF',
  'status ' + pdf.status + ' bytes ' + pdfBytes.length);

// Export DB contains test student (backup path works)
const exp = await j('/api/admin/export-db', { headers: admin });
ok('export db', exp.body.users.some((u) => u.phone === '9000000001'));

console.log(`\nAll ${passed} integration checks passed.`);
