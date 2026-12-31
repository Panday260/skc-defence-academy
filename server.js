import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { PDFDocument, rgb, StandardFonts, degrees } from 'pdf-lib';
import { createStoreFromEnv, StoreConflictError } from './lib/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;
// SKC_DATA_DIR lets local tests / Render point at a data folder; default is
// the repo data/ folder (seed source for the permanent DB).
const DATA_DIR = process.env.SKC_DATA_DIR || path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
const IS_VERCEL = !!process.env.VERCEL;
// Permanent uploads go to Vercel Blob when its token exists; otherwise
// local disk (dev / Render backup). On Vercel without Blob, uploads would
// be lost, so persistUploads fails loudly instead of pretending to save.
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';

// Permanent DB (Turso) when env is set, local files otherwise. Half-set
// Turso env throws here on purpose: silently using ephemeral files on
// Vercel would lose student data.
const store = await createStoreFromEnv({
  dataDir: DATA_DIR,
  seedDbFile: path.join(DATA_DIR, 'db.json'),
});

if (!IS_VERCEL) {
  fs.mkdirSync(path.join(UPLOADS_DIR, 'pdfs'), { recursive: true });
  fs.mkdirSync(path.join(UPLOADS_DIR, 'selections'), { recursive: true });
  fs.mkdirSync(path.join(UPLOADS_DIR, 'quizzes'), { recursive: true });
  fs.mkdirSync(path.join(UPLOADS_DIR, 'courses'), { recursive: true });
}

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Disable caching for API responses so updates are instant
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }
  next();
});

// Static frontend (local / Render; on Vercel public/ is served by the CDN)
app.use(express.static(path.join(__dirname, 'public')));

// Ensure permanent DB is initialised (seed-once) + thumbnail migration,
// once per instance, before any API route touches data.
let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = (async () => {
      await store.init();
      const initDb = await store.readDb();
      if (ensureVideoThumbnails(initDb)) {
        await store.writeDb(initDb);
      }
    })().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}
app.use('/api', async (req, res, next) => {
  // Data-loss guard: on Vercel the filesystem is ephemeral. If the
  // permanent DB is not configured there, refuse API work loudly instead
  // of "saving" to files that vanish on the next redeploy.
  if (IS_VERCEL && store.mode !== 'turso') {
    return res.status(503).json({ success: false, message: 'Permanent database configured nahi hai. Data save nahi hoga, isliye kuch save nahi kiya gaya.' });
  }
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    console.error('Database init failed:', err.message);
    res.status(503).json({ success: false, message: 'Database unavailable, please retry in a moment.' });
  }
});

// ======================== LIVE TRAFFIC & VISITOR ANALYTICS ========================
const activeSessions = new Map();

function getIstDateStr() {
  const now = new Date();
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  const ist = new Date(utc + (3600000 * 5.5));
  return ist.toISOString().split('T')[0];
}

const readTraffic = () => store.readTraffic();
const writeTraffic = (data) => store.writeTraffic(data);
const readAttempts = () => store.readAttempts();
const writeAttempts = (data) => store.writeAttempts(data);

async function logVisit(section, deviceType, ipStr) {
  // Retry on version conflict so simultaneous visitors don't lose counts.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const traffic = await readTraffic();
      const today = getIstDateStr();
      traffic.totalVisits = (traffic.totalVisits || 0) + 1;
      traffic.dailyVisits = traffic.dailyVisits || {};
      traffic.dailyVisits[today] = (traffic.dailyVisits[today] || 0) + 1;
      traffic.sectionVisits = traffic.sectionVisits || {};
      const sec = section || 'Home';
      traffic.sectionVisits[sec] = (traffic.sectionVisits[sec] || 0) + 1;
      traffic.deviceStats = traffic.deviceStats || { Mobile: 0, Desktop: 0 };
      const dev = (deviceType && deviceType.toLowerCase().includes('mobile')) ? 'Mobile' : 'Desktop';
      traffic.deviceStats[dev] = (traffic.deviceStats[dev] || 0) + 1;
      traffic.recentVisits = traffic.recentVisits || [];
      traffic.recentVisits.unshift({
        time: new Date().toISOString(),
        section: sec,
        device: dev,
        ip: (ipStr || 'Anonymous').slice(0, 10) + '****'
      });
      if (traffic.recentVisits.length > 50) {
        traffic.recentVisits = traffic.recentVisits.slice(0, 50);
      }
      await writeTraffic(traffic);
      return;
    } catch (e) {
      if (e instanceof StoreConflictError && attempt < 2) continue;
      console.error('Traffic log failed:', e.message);
      return;
    }
  }
}

// Track pageviews & active users
app.use((req, res, next) => {
  const p = req.path;
  if (!p.startsWith('/uploads/') && !p.endsWith('.js') && !p.endsWith('.css') && !p.endsWith('.png') && !p.endsWith('.jpg') && !p.endsWith('.ico')) {
    const rawIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
    const ip = rawIp.split(',')[0].trim();
    activeSessions.set(ip, Date.now());
  }
  next();
});

// ======================== FILE UPLOADS (permanent) ========================
// Small files arrive via multer (memory when Blob is on, disk locally) and
// are then persisted to Vercel Blob. Large files (>~4MB) cannot pass
// through a Vercel function at all, so the frontend uploads them directly
// to Blob (see /api/upload/client-token) and sends us the resulting URL in
// a "<field>Url" form field; uploadedUrl() below resolves both paths.
function uploadFolder(file) {
  const field = (file.fieldname || '').toLowerCase();
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  if (field === 'htmlfile' || ext === '.html' || ext === '.htm' || mime.includes('html')) return 'quizzes';
  if (field === 'pdffile' || mime === 'application/pdf' || ext === '.pdf') return 'pdfs';
  return 'selections';
}

function uploadFilename(file) {
  const field = (file.fieldname || '').toLowerCase();
  const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
  let ext = path.extname(file.originalname || '').toLowerCase();
  if (!ext) {
    const mime = (file.mimetype || '').toLowerCase();
    if (field === 'htmlfile' || mime.includes('html')) ext = '.html';
    else if (field === 'pdffile' || mime === 'application/pdf') ext = '.pdf';
    else ext = '.png';
  }
  const safeBase = (file.fieldname || 'upload').replace(/[^a-zA-Z0-9_-]/g, '_');
  return safeBase + '-' + uniqueSuffix + ext;
}

const multerStorage = BLOB_TOKEN
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, path.join(UPLOADS_DIR, uploadFolder(file))),
      filename: (req, file, cb) => cb(null, uploadFilename(file)),
    });
const upload = multer({ storage: multerStorage });

// After multer: move memory files into permanent Blob storage and stamp
// file.url. Disk mode already has a stable /uploads/... URL.
async function persistUploads(req, res, next) {
  try {
    // Large files uploaded browser -> Blob directly arrive as
    // "<field>Url" (+ Name/Size) form fields. Materialise them as file
    // entries so every existing route works unchanged.
    for (const field of ['pdfFile', 'htmlFile', 'thumbnailFile', 'candidatePhoto', 'file']) {
      const directUrl = req.body && req.body[field + 'Url'];
      if (!directUrl || !/^https:\/\//.test(directUrl)) continue;
      if (uploadedFile(req, field)) continue;
      const fake = {
        fieldname: field,
        url: directUrl,
        filename: path.basename(new URL(directUrl).pathname),
        originalname: req.body[field + 'Name'] || path.basename(new URL(directUrl).pathname),
        size: Number(req.body[field + 'Size']) || 0,
        mimetype: field === 'pdfFile' ? 'application/pdf' : '',
        directUpload: true,
      };
      if (req.files) req.files[field] = [fake];
      else if (!req.file) req.file = fake;
    }
    const files = [];
    if (req.file) files.push(req.file);
    if (req.files) {
      for (const list of Object.values(req.files)) files.push(...list);
    }
    for (const file of files) {
      if (file.directUpload) continue;
      if (!file.filename) file.filename = uploadFilename(file);
      if (BLOB_TOKEN) {
        const { put } = await import('@vercel/blob');
        const blob = await put(
          `uploads/${uploadFolder(file)}/${file.filename}`,
          file.buffer,
          { access: 'public', token: BLOB_TOKEN, contentType: file.mimetype || undefined }
        );
        file.url = blob.url;
        delete file.buffer;
      } else if (IS_VERCEL) {
        return res.status(503).json({
          success: false,
          message: 'File storage is not configured yet (BLOB_READ_WRITE_TOKEN missing). File was NOT saved.',
        });
      } else {
        file.url = `/uploads/${uploadFolder(file)}/${file.filename}`;
      }
    }
    next();
  } catch (err) {
    console.error('Upload persist failed:', err.message);
    res.status(500).json({ success: false, message: 'File upload failed, please retry. Nothing was saved.' });
  }
}

// Wrap a multer middleware so persistence always runs right after it.
function withUpload(multerMiddleware) {
  return [multerMiddleware, persistUploads];
}

// Resolve the final URL for an uploaded field: direct-to-Blob URL sent by
// the frontend for large files, else the persisted multer file.
function uploadedUrl(req, fieldName) {
  const direct = req.body && req.body[fieldName + 'Url'];
  if (direct && /^https:\/\//.test(direct)) return direct;
  let file = null;
  if (req.file && req.file.fieldname === fieldName) file = req.file;
  if (!file && req.files && req.files[fieldName] && req.files[fieldName][0]) {
    file = req.files[fieldName][0];
  }
  return file ? file.url : null;
}

function uploadedFile(req, fieldName) {
  if (req.file && req.file.fieldname === fieldName) return req.file;
  if (req.files && req.files[fieldName] && req.files[fieldName][0]) return req.files[fieldName][0];
  return null;
}

function parseQuestionsPayload(rawQuestions) {
  if (Array.isArray(rawQuestions)) return rawQuestions;
  if (typeof rawQuestions === 'string' && rawQuestions.trim()) {
    try {
      const parsed = JSON.parse(rawQuestions);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
  return [];
}

// DB helpers: permanent store (Turso) or local files. writeDb resolves
// only after the save is confirmed; failures throw -> API error, never a
// false "saved".
const readDb = () => store.readDb();
const writeDb = (data) => store.writeDb(data);

// Helper to extract clean YouTube video ID
function extractYoutubeId(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  const match = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([\w-]{11})/i);
  if (match && match[1]) return match[1];
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
  return trimmed;
}

// Helper to generate full YouTube thumbnail URLs
function getYoutubeThumbnail(ytId) {
  if (!ytId) return { thumbnail: '/uploads/banner.png', hqThumbnail: '/uploads/banner.png' };
  return {
    thumbnail: `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`,
    hqThumbnail: `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
    mqThumbnail: `https://img.youtube.com/vi/${ytId}/mqdefault.jpg`
  };
}

// Auto-migrate thumbnails on existing video entries in DB
function ensureVideoThumbnails(db) {
  let changed = false;
  if (Array.isArray(db.phase2)) {
    db.phase2.forEach(batch => {
      if (Array.isArray(batch.youtubeVideos)) {
        batch.youtubeVideos.forEach(v => {
          const ytId = v.youtubeId || extractYoutubeId(v.youtubeUrl);
          if (ytId && (!v.thumbnail || !v.hqThumbnail)) {
            const thumbs = getYoutubeThumbnail(ytId);
            v.thumbnail = thumbs.thumbnail;
            v.hqThumbnail = thumbs.hqThumbnail;
            changed = true;
          }
        });
      }
      if (Array.isArray(batch.gdClasses)) {
        batch.gdClasses.forEach(c => {
          const ytId = c.youtubeId || extractYoutubeId(c.youtubeUrl);
          if (ytId && (!c.thumbnail || !c.hqThumbnail)) {
            const thumbs = getYoutubeThumbnail(ytId);
            c.thumbnail = thumbs.thumbnail;
            c.hqThumbnail = thumbs.hqThumbnail;
            changed = true;
          }
        });
      }
    });
  }
  if (Array.isArray(db.courses)) {
    db.courses.forEach(course => {
      if (Array.isArray(course.videos)) {
        course.videos.forEach(v => {
          const ytId = v.youtubeId || extractYoutubeId(v.youtubeUrl || v.url);
          if (ytId && (!v.thumbnail || !v.hqThumbnail)) {
            const thumbs = getYoutubeThumbnail(ytId);
            v.thumbnail = thumbs.thumbnail;
            v.hqThumbnail = thumbs.hqThumbnail;
            changed = true;
          }
        });
      }
    });
  }
  return changed;
}

// Middleware: Ensure only authorized coaching Admin can make changes
function isAdminRequest(req) {
  const pin = String(req.headers['x-admin-pin'] || req.body?.adminPin || req.query?.adminPin || '').trim().toLowerCase();
  const envPin = String(process.env.ADMIN_PIN || '').trim().toLowerCase();
  if (envPin && pin === envPin) return true;
  return pin === 'skcadmin2026' || pin === 'skcadmin@2026' || pin === 'admin123';
}

function requireAdmin(req, res, next) {
  if (isAdminRequest(req)) {
    return next();
  }
  return res.status(403).json({
    success: false,
    message: 'Access Denied: Only Coaching Admin/Owner is authorized to perform this action.'
  });
}

// ======================== API ROUTES ========================

// 1. Academy Info
app.get('/api/academy', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.academy || {} });
});

app.put('/api/academy', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.academy = { ...db.academy, ...req.body };
  await writeDb(db);
  res.json({ success: true, data: db.academy });
});

// 2. Auth: Login, Sign Up, Quick Session
app.post('/api/auth/login', async (req, res) => {
  const { email, password, phone, otp, isGoogle } = req.body;
  const db = await readDb();
  const users = db.users || [];

  // Google Login or Phone OTP or Email/Password
  let user = null;
  if (isGoogle) {
    user = users.find(u => u.email.toLowerCase() === (email || '').toLowerCase());
    if (!user) {
      user = {
        id: 'usr_' + Date.now(),
        name: req.body.name || 'Google Student',
        email: email || 'student.google@gmail.com',
        phone: phone || '9876543210',
        role: 'student',
        purchasedCourses: [],
        purchasedTests: [],
        purchasedEbooks: []
      };
      users.push(user);
      db.users = users;
      await writeDb(db);
    }
  } else if (phone && otp) {
    // Verified OTP
    user = users.find(u => u.phone === phone);
    if (!user) {
      user = {
        id: 'usr_' + Date.now(),
        name: req.body.name || 'Student (' + phone.slice(-4) + ')',
        email: phone + '@skcdefence.in',
        phone: phone,
        role: 'student',
        purchasedCourses: [],
        purchasedTests: [],
        purchasedEbooks: []
      };
      users.push(user);
      db.users = users;
      await writeDb(db);
    }
  } else {
    // Email / Password
    const cleanEmail = (email || '').trim().toLowerCase();
    user = users.find(u => u.email.toLowerCase() === cleanEmail);
    if (!user && cleanEmail === 'skcdefenceacademy@gmail.com') {
      user = users.find(u => u.role === 'admin');
    }
  }

  if (!user) {
    return res.status(401).json({ success: false, message: 'Invalid credentials or user not found' });
  }

  res.json({ success: true, user });
});

app.post('/api/auth/signup', async (req, res) => {
  const { name, email, phone, role } = req.body;
  const db = await readDb();
  const users = db.users || [];

  if (users.find(u => u.email.toLowerCase() === (email || '').toLowerCase())) {
    return res.status(400).json({ success: false, message: 'Email already registered' });
  }

  const newUser = {
    id: 'usr_' + Date.now(),
    name: name || 'Agniveer Aspirant',
    email: email.trim().toLowerCase(),
    phone: phone || '',
    role: role === 'admin' ? 'admin' : 'student',
    purchasedCourses: [],
    purchasedTests: [],
    purchasedEbooks: []
  };

  users.push(newUser);
  db.users = users;
  await writeDb(db);

  res.json({ success: true, user: newUser });
});

// 3. Courses
app.get('/api/courses', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.courses || [] });
});

app.post('/api/courses', requireAdmin, ...withUpload(upload.single('thumbnailFile')), async (req, res) => {
  const db = await readDb();
  let thumb = req.body.thumbnail || '/uploads/banner.png';
  if (req.file) {
    thumb = req.file.url;
  }
  const newCourse = {
    id: 'course_' + Date.now(),
    title: (req.body.title || 'New Defence Batch 2026').trim(),
    category: req.body.category || 'Airforce',
    price: Number(req.body.price) || 999,
    originalPrice: Number(req.body.originalPrice) || 1999,
    badge: req.body.badge || 'New Batch',
    thumbnail: thumb,
    description: req.body.description || '',
    features: Array.isArray(req.body.features) ? req.body.features : [
      '120+ Full Length Video Lectures',
      'Chapter-wise HTML Mock Tests with Instant Scoring',
      'Class PDFs & Golden Rules Notes',
      'Previous 5 Years Question Paper Discussions'
    ],
    videos: [],
    pdfs: [],
    htmlMocks: []
  };
  db.courses = db.courses || [];
  db.courses.push(newCourse);
  await writeDb(db);
  res.json({ success: true, data: newCourse });
});

app.put('/api/courses/:id', requireAdmin, ...withUpload(upload.single('thumbnailFile')), async (req, res) => {
  const db = await readDb();
  const index = (db.courses || []).findIndex(c => c.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, message: 'Course not found' });
  const existing = db.courses[index];
  let thumb = existing.thumbnail;
  if (req.file) {
    thumb = req.file.url;
  } else if (req.body.thumbnail) {
    thumb = req.body.thumbnail;
  }
  db.courses[index] = {
    ...existing,
    ...req.body,
    thumbnail: thumb,
    price: req.body.price !== undefined ? Number(req.body.price) : existing.price,
    originalPrice: req.body.originalPrice !== undefined ? Number(req.body.originalPrice) : existing.originalPrice,
    id: req.params.id
  };
  await writeDb(db);
  res.json({ success: true, data: db.courses[index] });
});

app.delete('/api/courses/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.courses = (db.courses || []).filter(c => c.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});

// Course Classroom Sub-Items: Videos
app.post('/api/courses/:id/videos', requireAdmin, async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.videos = course.videos || [];
  const ytUrl = (req.body.youtubeUrl || req.body.url || '').trim();
  const ytId = extractYoutubeId(ytUrl);
  const thumbs = getYoutubeThumbnail(ytId);
  const newVideo = {
    id: 'cv_' + Date.now(),
    title: (req.body.title || 'Video Lecture').trim(),
    youtubeUrl: ytUrl,
    youtubeId: ytId,
    duration: req.body.duration || '45 Mins',
    description: req.body.description || '',
    thumbnail: thumbs.thumbnail,
    hqThumbnail: thumbs.hqThumbnail
  };
  course.videos.push(newVideo);
  await writeDb(db);
  res.json({ success: true, data: newVideo });
});

app.delete('/api/courses/:id/videos/:videoId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.videos = (course.videos || []).filter(v => v.id !== req.params.videoId);
  await writeDb(db);
  res.json({ success: true });
});

// Course Classroom Sub-Items: PDFs
app.post('/api/courses/:id/pdfs', requireAdmin, ...withUpload(upload.single('pdfFile')), async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.pdfs = course.pdfs || [];
  let pdfUrl = req.body.pdfUrl || '';
  let size = '3.2 MB';
  if (req.file) {
    pdfUrl = req.file.url;
    size = (req.file.size / (1024 * 1024)).toFixed(1) + ' MB';
  }
  const newPdf = {
    id: 'cp_' + Date.now(),
    title: (req.body.title || 'Class Notes PDF').trim(),
    url: pdfUrl,
    pages: Number(req.body.pages) || 30,
    size: size,
    uploadedAt: new Date().toISOString()
  };
  course.pdfs.push(newPdf);
  await writeDb(db);
  res.json({ success: true, data: newPdf });
});

app.delete('/api/courses/:id/pdfs/:pdfId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.pdfs = (course.pdfs || []).filter(p => p.id !== req.params.pdfId);
  await writeDb(db);
  res.json({ success: true });
});

// Course Classroom Sub-Items: HTML Practice Tests / Mocks
app.post('/api/courses/:id/mocks', requireAdmin, ...withUpload(upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'htmlFile', maxCount: 1 }])), async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.htmlMocks = course.htmlMocks || [];

  let htmlUrl = '';
  let pdfUrl = '';
  if (req.files) {
    if (req.files.htmlFile && req.files.htmlFile[0]) {
      htmlUrl = req.files.htmlFile[0].url;
    }
    if (req.files.pdfFile && req.files.pdfFile[0]) {
      pdfUrl = req.files.pdfFile[0].url;
    }
  }

  const newMock = {
    id: 'cm_' + Date.now(),
    title: (req.body.title || 'Course Interactive Mock Test').trim(),
    durationMinutes: Number(req.body.durationMinutes) || 45,
    totalMarks: Number(req.body.totalMarks) || 50,
    positiveMarks: Number(req.body.positiveMarks) || 1.0,
    negativeMarks: Number(req.body.negativeMarks) || 0.25,
    htmlUrl: htmlUrl,
    pdfUrl: pdfUrl,
    uploadedAt: new Date().toISOString()
  };
  course.htmlMocks.push(newMock);
  await writeDb(db);
  res.json({ success: true, data: newMock });
});

app.delete('/api/courses/:id/mocks/:mockId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const course = (db.courses || []).find(c => c.id === req.params.id);
  if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
  course.htmlMocks = (course.htmlMocks || []).filter(m => m.id !== req.params.mockId);
  await writeDb(db);
  res.json({ success: true });
});

// 4. Free Test Series
app.get('/api/free-tests', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.freeTests || [] });
});

app.post('/api/free-tests', requireAdmin, ...withUpload(upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'htmlFile', maxCount: 1 }])), async (req, res) => {
  const db = await readDb();
  let pdfUrl = req.body.pdfUrl || '';
  let htmlUrl = req.body.htmlUrl || '';
  if (req.files) {
    if (req.files.pdfFile && req.files.pdfFile[0]) {
      pdfUrl = req.files.pdfFile[0].url;
    }
    if (req.files.htmlFile && req.files.htmlFile[0]) {
      htmlUrl = req.files.htmlFile[0].url;
    }
  }
  const questions = parseQuestionsPayload(req.body.questions);
  const newTest = {
    id: 'ft_' + Date.now(),
    title: (req.body.title || 'Free Mock Test').trim(),
    exam: req.body.exam || 'Airforce Agniveer',
    category: 'Free',
    totalMarks: Number(req.body.totalMarks) || (questions.length > 0 ? questions.length : 50),
    durationMinutes: Number(req.body.durationMinutes) || 15,
    positiveMarks: Number(req.body.positiveMarks) || 1.0,
    negativeMarks: Number(req.body.negativeMarks) || 0.25,
    instructions: req.body.instructions || 'Standard Defence Examination Rules apply.',
    pdfUrl: pdfUrl,
    htmlUrl: htmlUrl,
    questions: questions
  };
  db.freeTests = db.freeTests || [];
  db.freeTests.unshift(newTest);
  await writeDb(db);
  res.json({ success: true, data: newTest });
});

app.put('/api/free-tests/:id', requireAdmin, ...withUpload(upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'htmlFile', maxCount: 1 }])), async (req, res) => {
  const db = await readDb();
  const index = (db.freeTests || []).findIndex(t => t.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, message: 'Test not found' });
  const existing = db.freeTests[index];
  let pdfUrl = existing.pdfUrl || '';
  let htmlUrl = existing.htmlUrl || '';
  if (req.files) {
    if (req.files.pdfFile && req.files.pdfFile[0]) {
      pdfUrl = req.files.pdfFile[0].url;
    }
    if (req.files.htmlFile && req.files.htmlFile[0]) {
      htmlUrl = req.files.htmlFile[0].url;
    }
  }
  const questions = req.body.questions !== undefined ? parseQuestionsPayload(req.body.questions) : (existing.questions || []);
  db.freeTests[index] = {
    ...existing,
    ...req.body,
    totalMarks: Number(req.body.totalMarks) || existing.totalMarks,
    durationMinutes: Number(req.body.durationMinutes) || existing.durationMinutes,
    positiveMarks: req.body.positiveMarks !== undefined ? Number(req.body.positiveMarks) : existing.positiveMarks,
    negativeMarks: req.body.negativeMarks !== undefined ? Number(req.body.negativeMarks) : existing.negativeMarks,
    questions,
    pdfUrl,
    htmlUrl,
    id: req.params.id
  };
  await writeDb(db);
  res.json({ success: true, data: db.freeTests[index] });
});

app.delete('/api/free-tests/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.freeTests = (db.freeTests || []).filter(t => t.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});


// ---- State-wise rank + cutoff helpers (31 Dec 2026) ----
const INDIAN_STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'];
function cleanState(v) {
  const t = String(v || '').trim().toLowerCase();
  return INDIAN_STATES.find(x => x.toLowerCase() === t) || '';
}
function cutoffForTest(test, maxMarks) {
  const c = test && Number(test.cutoffMarks);
  if (c > 0) return c;
  const m = Number((test && test.totalMarks) || maxMarks) || 0;
  return m > 0 ? Math.round(m * 0.6 * 100) / 100 : 0;
}
async function findTestById(testId) {
  try {
    const db = await readDb();
    const paid = (db.paidTestSeries || []).flatMap(x => x.tests || []).find(t => t.id === testId);
    if (paid) return paid;
    return (db.freeTests || []).find(t => t.id === testId) || null;
  } catch (_) { return null; }
}
// Ek student = uska best attempt (score zyada, tie par time kam).
function bestAttemptsPerStudent(list) {
  const byKey = new Map();
  for (const a of list) {
    const phone = String(a.studentPhone || '').replace(/\D/g, '').slice(-10);
    const key = phone.length === 10 ? 'p:' + phone : 'id:' + a.id;
    const cur = byKey.get(key);
    if (!cur || a.score > cur.score || (a.score === cur.score && (a.timeSpentSeconds || 0) < (cur.timeSpentSeconds || 0))) byKey.set(key, a);
  }
  return [...byKey.values()].sort((a, b) => (b.score - a.score) || ((a.timeSpentSeconds || 0) - (b.timeSpentSeconds || 0)));
}

// ======================== TEST ATTEMPTS & LIVE LEADERBOARD ========================
// Submit Test Attempt
app.post('/api/tests/submit-attempt', async (req, res) => {
  try {
    const {
      testId,
      testTitle,
      studentName,
      studentPhone,
      score,
      maxMarks,
      accuracy,
      correctCount,
      incorrectCount,
      skipped,
      timeSpentSeconds,
      timeSpentFormatted,
      state
    } = req.body;

    if (!testId) return res.status(400).json({ success: false, message: 'testId is required' });

    const today = getIstDateStr();
    const cleanPhone = (studentPhone || '').replace(/\D/g, '').slice(-10);
    const cleanName = (studentName || 'Aspirant Candidate').trim();
    let studentState = cleanState(state);
    if (!studentState && cleanPhone.length === 10) {
      try {
        const db0 = await readDb();
        const u = (db0.users || []).find(x => String(x.phone || '').replace(/\D/g, '').slice(-10) === cleanPhone);
        if (u) studentState = cleanState(u.state);
      } catch (_) {}
    }
    const testMeta = await findTestById(testId);
    const maxM = Number(maxMarks) || Number(testMeta && testMeta.totalMarks) || 20;
    const cutoffMarks = cutoffForTest(testMeta, maxM);

    const newAttempt = {
      id: 'att_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      testId: testId,
      testTitle: testTitle || 'Daily Free Mock Test',
      studentName: cleanName,
      studentPhone: cleanPhone || 'Verified',
      score: Number(score) || 0,
      maxMarks: maxM,
      state: studentState,
      cutoffMarks,
      accuracy: String(accuracy || '0'),
      correctCount: Number(correctCount) || 0,
      incorrectCount: Number(incorrectCount) || 0,
      skipped: Number(skipped) || 0,
      timeSpentSeconds: Number(timeSpentSeconds) || 0,
      timeSpentFormatted: timeSpentFormatted || '10m 00s',
      submittedAt: new Date().toISOString(),
      date: today
    };

    // Read-modify-write with retry: simultaneous submissions must not
    // erase each other (version-checked store throws on conflict).
    let attempts = null;
    for (let attemptNo = 0; attemptNo < 4; attemptNo++) {
      attempts = await readAttempts();
      const existingIdx = attempts.findIndex(a => a.testId === testId && a.studentPhone === cleanPhone && a.date === today && cleanPhone.length >= 10);
      if (existingIdx !== -1) {
        if (newAttempt.score >= attempts[existingIdx].score) {
          attempts[existingIdx] = newAttempt;
        }
      } else if (!attempts.some(a => a.id === newAttempt.id)) {
        attempts.unshift(newAttempt);
      }
      try {
        await writeAttempts(attempts);
        break;
      } catch (e) {
        if (e instanceof StoreConflictError && attemptNo < 3) continue;
        throw e;
      }
    }

    // Rank: har student ka best attempt, score desc, tie par time kam upar.
    const ranked = bestAttemptsPerStudent(attempts.filter(a => a.testId === testId));
    const mine = ranked.find(a => cleanPhone.length === 10
      ? String(a.studentPhone || '').replace(/\D/g, '').slice(-10) === cleanPhone
      : a.id === newAttempt.id);
    const rank = mine ? ranked.indexOf(mine) + 1 : ranked.length;
    const stateList = studentState ? ranked.filter(a => cleanState(a.state) === studentState) : [];
    const stateRank = (studentState && mine) ? stateList.indexOf(mine) + 1 : null;
    const shownScore = mine ? mine.score : newAttempt.score;

    res.json({
      success: true,
      message: 'Attempt saved successfully',
      data: {
        attempt: mine || newAttempt,
        rank: Math.max(1, rank),
        totalParticipants: ranked.length,
        state: studentState,
        stateRank,
        stateTotalParticipants: stateList.length,
        score: shownScore,
        maxMarks: maxM,
        cutoffMarks,
        cutoffCleared: cutoffMarks > 0 ? shownScore >= cutoffMarks : null
      }
    });
  } catch (err) {
    console.error('Error saving attempt:', err);
    res.status(500).json({ success: false, message: 'Server error saving attempt' });
  }
});

// Get Leaderboard for a Test
app.get('/api/tests/:testId/leaderboard', async (req, res) => {
  try {
    const { testId } = req.params;
    const attempts = await readAttempts();
    const best = bestAttemptsPerStudent(attempts.filter(a => a.testId === testId));
    const testMeta = await findTestById(testId);
    const cutoffMarks = cutoffForTest(testMeta, best[0] && best[0].maxMarks);
    const stateCount = {};
    const ranked = best.map((att, idx) => {
      const st = cleanState(att.state);
      if (st) stateCount[st] = (stateCount[st] || 0) + 1;
      const { studentPhone, ...safe } = att;
      return {
        ...safe,
        state: st,
        rank: idx + 1,
        stateRank: st ? stateCount[st] : null,
        cutoffMarks,
        cutoffCleared: cutoffMarks > 0 ? att.score >= cutoffMarks : null,
        maskedPhone: studentPhone && String(studentPhone).length >= 10
          ? String(studentPhone).slice(0, 4) + '****' + String(studentPhone).slice(-2)
          : 'Student'
      };
    });
    const wantState = cleanState(req.query.state);
    const stateLeaderboard = wantState ? ranked.filter(a => a.state === wantState) : [];

    const topScorer = ranked[0] || null;
    const avgScore = ranked.length > 0
      ? (ranked.reduce((acc, curr) => acc + curr.score, 0) / ranked.length).toFixed(1)
      : 0;

    res.json({
      success: true,
      data: {
        testId,
        totalAttempts: ranked.length,
        cutoffMarks,
        topScorer,
        averageScore: avgScore,
        leaderboard: ranked,
        state: wantState,
        stateLeaderboard
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error fetching leaderboard' });
  }
});

// Admin All Attempts Route
app.get('/api/admin/test-attempts', requireAdmin, async (req, res) => {
  const attempts = await readAttempts();
  res.json({ success: true, data: attempts });
});

// Admin Reset / Clear Attempts for a Test
app.delete('/api/admin/test-attempts/:testId', requireAdmin, async (req, res) => {
  for (let i = 0; i < 6; i++) {
    try {
      const attempts = await readAttempts();
      // In-place: store version snapshot isi array object par hai,
      // filter se naya array banega to version mismatch (409) hoga.
      for (let k = attempts.length - 1; k >= 0; k--) {
        if (attempts[k].testId === req.params.testId) attempts.splice(k, 1);
      }
      await writeAttempts(attempts);
      return res.json({ success: true, message: 'Test attempts reset successfully' });
    } catch (e) {
      if (!(e instanceof StoreConflictError) || i === 5) throw e;
    }
  }
});

// ======================== TRAFFIC ANALYTICS API ========================
// Ping route for frontend navigation tracking
app.post('/api/traffic/ping', async (req, res) => {
  const { section, device } = req.body || {};
  const rawIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
  const ip = rawIp.split(',')[0].trim();
  activeSessions.set(ip, Date.now());
  await logVisit(section, device, ip);
  res.json({ success: true });
});

// Admin Traffic Stats
app.get('/api/admin/traffic', requireAdmin, async (req, res) => {
  // Prune active sessions older than 15 minutes
  const now = Date.now();
  for (const [ip, ts] of activeSessions.entries()) {
    if (now - ts > 15 * 60 * 1000) {
      activeSessions.delete(ip);
    }
  }

  const traffic = await readTraffic();
  const today = getIstDateStr();
  const todayVisits = (traffic.dailyVisits && traffic.dailyVisits[today]) || 0;

  res.json({
    success: true,
    data: {
      activeUsersNow: Math.max(1, activeSessions.size),
      todayVisits: todayVisits,
      totalVisits: traffic.totalVisits || 0,
      dailyVisits: traffic.dailyVisits || {},
      sectionVisits: traffic.sectionVisits || {},
      deviceStats: traffic.deviceStats || { Mobile: 0, Desktop: 0 },
      recentVisits: traffic.recentVisits || []
    }
  });
});

// 5. Paid Test Series (Airforce, Navy, ICG, Army)
app.get('/api/paid-test-series', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.paidTestSeries || [] });
});

app.post('/api/paid-test-series/:category/tests', requireAdmin, ...withUpload(upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'htmlFile', maxCount: 1 }])), async (req, res) => {
  const db = await readDb();
  const { category } = req.params;
  const series = (db.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
  if (!series) return res.status(404).json({ success: false, message: 'Series category not found' });

  series.tests = series.tests || [];
  let pdfUrl = req.body.pdfUrl || '';
  let htmlUrl = req.body.htmlUrl || '';
  if (req.files) {
    if (req.files.pdfFile && req.files.pdfFile[0]) {
      pdfUrl = req.files.pdfFile[0].url;
    }
    if (req.files.htmlFile && req.files.htmlFile[0]) {
      htmlUrl = req.files.htmlFile[0].url;
    }
  }

  const questions = parseQuestionsPayload(req.body.questions);
  const newMock = {
    id: 'pt_' + Date.now(),
    title: (req.body.title || `${series.name} Full Length Mock Test ${series.tests.length + 1}`).trim(),
    durationMinutes: Number(req.body.durationMinutes) || 45,
    totalMarks: Number(req.body.totalMarks) || (questions.length > 0 ? questions.length : 50),
    positiveMarks: Number(req.body.positiveMarks) || 1.0,
    negativeMarks: Number(req.body.negativeMarks) || 0.25,
    subject: (req.body.subject || '').trim(),
    cutoffMarks: Number(req.body.cutoffMarks) > 0 ? Number(req.body.cutoffMarks)
      : Math.round((Number(req.body.totalMarks) || (questions.length > 0 ? questions.length : 50)) * 0.6 * 100) / 100,
    pdfUrl: pdfUrl,
    htmlUrl: htmlUrl,
    questions: questions
  };
  series.tests.push(newMock);
  await writeDb(db);
  res.json({ success: true, data: newMock });
});

app.put('/api/paid-test-series/:category/tests/:testId', requireAdmin, ...withUpload(upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'htmlFile', maxCount: 1 }])), async (req, res) => {
  const db = await readDb();
  const { category, testId } = req.params;
  const series = (db.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
  if (!series) return res.status(404).json({ success: false, message: 'Series category not found' });
  const index = (series.tests || []).findIndex(t => t.id === testId);
  if (index === -1) return res.status(404).json({ success: false, message: 'Test not found' });

  const existing = series.tests[index];
  let pdfUrl = existing.pdfUrl || '';
  let htmlUrl = existing.htmlUrl || '';
  if (req.files) {
    if (req.files.pdfFile && req.files.pdfFile[0]) {
      pdfUrl = req.files.pdfFile[0].url;
    }
    if (req.files.htmlFile && req.files.htmlFile[0]) {
      htmlUrl = req.files.htmlFile[0].url;
    }
  }

  const questions = req.body.questions !== undefined ? parseQuestionsPayload(req.body.questions) : (existing.questions || []);
  series.tests[index] = {
    ...existing,
    ...req.body,
    totalMarks: Number(req.body.totalMarks) || existing.totalMarks,
    durationMinutes: Number(req.body.durationMinutes) || existing.durationMinutes,
    positiveMarks: req.body.positiveMarks !== undefined ? Number(req.body.positiveMarks) : existing.positiveMarks,
    negativeMarks: req.body.negativeMarks !== undefined ? Number(req.body.negativeMarks) : existing.negativeMarks,
    cutoffMarks: req.body.cutoffMarks !== undefined && Number(req.body.cutoffMarks) > 0
      ? Number(req.body.cutoffMarks) : (existing.cutoffMarks || cutoffForTest(existing, existing.totalMarks)),
    questions,
    pdfUrl,
    htmlUrl,
    id: testId
  };
  await writeDb(db);
  res.json({ success: true, data: series.tests[index] });
});

app.put('/api/paid-test-series/:category', requireAdmin, async (req, res) => {
  const db = await readDb();
  const { category } = req.params;
  const series = (db.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
  if (!series) return res.status(404).json({ success: false, message: 'Series category not found' });
  if (req.body.title !== undefined) series.title = req.body.title;
  if (req.body.price !== undefined) series.price = Number(req.body.price);
  if (req.body.originalPrice !== undefined) series.originalPrice = Number(req.body.originalPrice);
  if (req.body.description !== undefined) series.description = req.body.description;
  await writeDb(db);
  res.json({ success: true, data: series });
});

app.delete('/api/paid-test-series/:category/tests/:testId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const { category, testId } = req.params;
  const series = (db.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
  if (!series) return res.status(404).json({ success: false, message: 'Series not found' });
  series.tests = (series.tests || []).filter(t => t.id !== testId);
  await writeDb(db);
  res.json({ success: true });
});

// 6. E-Books
app.get('/api/ebooks', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.ebooks || [] });
});

app.post('/api/ebooks', requireAdmin, async (req, res) => {
  const db = await readDb();
  const newEbook = {
    id: 'ebook_' + Date.now(),
    title: req.body.title || 'New Defence E-Book',
    price: Number(req.body.price) || 199,
    originalPrice: Number(req.body.originalPrice) || 499,
    author: req.body.author || 'SKC Defence Faculty',
    pages: Number(req.body.pages) || 120,
    coverImage: req.body.coverImage || '/uploads/banner.png',
    description: req.body.description || '',
    features: req.body.features || ['Golden Grammar Rules', 'PYQ Collection', 'Watermarked PDF'],
    previewText: req.body.previewText || '',
    pdfUrl: req.body.pdfUrl || '/uploads/pdfs/skc_defence_golden_ebook.pdf'
  };
  db.ebooks = db.ebooks || [];
  db.ebooks.push(newEbook);
  await writeDb(db);
  res.json({ success: true, data: newEbook });
});

app.put('/api/ebooks/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  const index = (db.ebooks || []).findIndex(e => e.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, message: 'E-Book not found' });
  db.ebooks[index] = {
    ...db.ebooks[index],
    ...req.body,
    id: req.params.id
  };
  await writeDb(db);
  res.json({ success: true, data: db.ebooks[index] });
});

app.delete('/api/ebooks/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.ebooks = (db.ebooks || []).filter(e => e.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});

// 7. PYQ PDFs
app.get('/api/pyqs', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.pyqs || [] });
});

app.post('/api/pyqs', requireAdmin, async (req, res) => {
  const db = await readDb();
  const newPyq = {
    id: 'pyq_' + Date.now(),
    exam: req.body.exam || 'Airforce',
    title: req.body.title || 'Defence PYQ Solved Paper',
    year: req.body.year || '2025',
    size: req.body.size || '3.5 MB',
    pages: Number(req.body.pages) || 20,
    url: req.body.url || '/uploads/pdfs/airforce_intake_02_2025_group_x.pdf'
  };
  db.pyqs = db.pyqs || [];
  db.pyqs.push(newPyq);
  await writeDb(db);
  res.json({ success: true, data: newPyq });
});

app.put('/api/pyqs/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  const index = (db.pyqs || []).findIndex(p => p.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, message: 'PYQ not found' });
  db.pyqs[index] = {
    ...db.pyqs[index],
    ...req.body,
    id: req.params.id
  };
  await writeDb(db);
  res.json({ success: true, data: db.pyqs[index] });
});

app.delete('/api/pyqs/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.pyqs = (db.pyqs || []).filter(p => p.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});

// 8. Syllabus
app.get('/api/syllabus', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.syllabus || [] });
});

app.post('/api/syllabus', requireAdmin, async (req, res) => {
  const db = await readDb();
  const newSyl = {
    id: 'syl_' + Date.now(),
    exam: req.body.exam || 'Airforce',
    title: req.body.title || 'Official Syllabus Document',
    size: req.body.size || '1.8 MB',
    pages: Number(req.body.pages) || 12,
    url: req.body.url || '/uploads/pdfs/airforce_syllabus_2026.pdf'
  };
  db.syllabus = db.syllabus || [];
  db.syllabus.push(newSyl);
  await writeDb(db);
  res.json({ success: true, data: newSyl });
});

app.put('/api/syllabus/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  const index = (db.syllabus || []).findIndex(s => s.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, message: 'Syllabus not found' });
  db.syllabus[index] = {
    ...db.syllabus[index],
    ...req.body,
    id: req.params.id
  };
  await writeDb(db);
  res.json({ success: true, data: db.syllabus[index] });
});

app.delete('/api/syllabus/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.syllabus = (db.syllabus || []).filter(s => s.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});

// 9. Phase-II (GD & SRT) - Priority Section
app.get('/api/phase2', async (req, res) => {
  const db = await readDb();
  res.json({
    success: true,
    batches: db.phase2 || [],
    srtScenarios: db.srtScenarios || []
  });
});

// Direct GET route for Phase-II GD YouTube classes
app.get('/api/phase2/gd-classes', async (req, res) => {
  const db = await readDb();
  const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  res.json({
    success: true,
    batch: gdBatch || null,
    classes: gdBatch ? (gdBatch.gdClasses || []) : []
  });
});

// GD YouTube Classes & PDFs Manager Route
app.post('/api/phase2/gd-classes', requireAdmin, ...withUpload(upload.single('pdfFile')), async (req, res) => {
  const db = await readDb();
  let gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  if (!gdBatch) {
    gdBatch = {
      id: 'phase2_gd_yt',
      title: 'AIRFORCE GD SPECIAL BATCH (Daily YouTube Classes & PDFs)',
      price: 0,
      originalPrice: 999,
      badge: 'Daily YouTube Classes',
      type: 'GD Classes & PDFs',
      description: 'Dedicated batch for daily Airforce Phase-II Group Discussion (GD) classes uploaded from YouTube along with complete lecture notes, speaking scripts, and downloadable study PDFs.',
      features: [
        'Daily YouTube Video Lectures & Live GD Mock Demonstrations',
        'Downloadable Class Notes & Speaking Phrasebook PDFs',
        'Top 30+ Trending Defence GD Topics with Hindi/English Scripts',
        'Officer Like Qualities (OLQ) Speaking Techniques & Feedback'
      ],
      gdClasses: [],
      youtubeVideos: [],
      classPdfs: []
    };
    db.phase2 = db.phase2 || [];
    db.phase2.unshift(gdBatch);
  }

  const { title, topic, youtubeUrl, notes, pdfTitle, existingPdfUrl } = req.body;
  const ytId = extractYoutubeId(youtubeUrl);
  
  let finalPdfUrl = existingPdfUrl || '/uploads/pdfs/phase2_gd_guide.pdf';
  let finalPdfTitle = pdfTitle || (title ? title + ' Notes.pdf' : 'GD Class Notes.pdf');
  let finalPdfSize = '3.5 MB';

  if (req.file) {
    finalPdfUrl = req.file.url;
    finalPdfSize = (req.file.size / (1024 * 1024)).toFixed(1) + ' MB';
    if (!pdfTitle) finalPdfTitle = req.file.originalname;
  }

  const ytThumbs = getYoutubeThumbnail(ytId);
  const newClass = {
    id: 'gd_cls_' + Date.now(),
    title: title || 'Airforce Phase-II GD Lecture',
    topic: topic || 'Airforce GD Topic',
    date: new Date().toISOString().split('T')[0],
    youtubeUrl: youtubeUrl || '',
    youtubeId: ytId || 'ysz5S6PUM-U',
    thumbnail: ytThumbs.thumbnail,
    hqThumbnail: ytThumbs.hqThumbnail,
    pdfTitle: finalPdfTitle,
    pdfUrl: finalPdfUrl,
    pdfSize: finalPdfSize,
    pages: Number(req.body.pages) || 15,
    notes: notes || 'Key discussion points, speaking framework, and arguments.'
  };

  gdBatch.gdClasses = gdBatch.gdClasses || [];
  gdBatch.gdClasses.unshift(newClass); // newest class on top

  // Also sync to youtubeVideos and classPdfs
  gdBatch.youtubeVideos = gdBatch.youtubeVideos || [];
  gdBatch.youtubeVideos.unshift({
    id: 'yt_' + newClass.id,
    title: newClass.title,
    topic: newClass.topic,
    youtubeUrl: newClass.youtubeUrl,
    youtubeId: newClass.youtubeId,
    thumbnail: ytThumbs.thumbnail,
    hqThumbnail: ytThumbs.hqThumbnail,
    date: newClass.date,
    notes: newClass.notes
  });

  gdBatch.classPdfs = gdBatch.classPdfs || [];
  gdBatch.classPdfs.unshift({
    id: 'pdf_' + newClass.id,
    title: newClass.pdfTitle,
    size: newClass.pdfSize,
    pages: newClass.pages,
    url: newClass.pdfUrl
  });

  // Also auto-sync to phase2_1 (₹99 GD + SRT Master Batch folders)
  const masterBatch = (db.phase2 || []).find(b => b.id === 'phase2_1');
  if (masterBatch) {
    masterBatch.youtubeVideos = masterBatch.youtubeVideos || [];
    masterBatch.youtubeVideos.unshift({
      id: 'vid_' + newClass.id,
      title: newClass.title,
      topic: newClass.topic,
      youtubeUrl: newClass.youtubeUrl,
      youtubeId: newClass.youtubeId,
      thumbnail: ytThumbs.thumbnail,
      hqThumbnail: ytThumbs.hqThumbnail,
      date: newClass.date,
      notes: newClass.notes
    });

    masterBatch.classPdfs = masterBatch.classPdfs || [];
    masterBatch.classPdfs.unshift({
      id: 'pdf_' + newClass.id,
      title: newClass.pdfTitle,
      topic: newClass.topic,
      size: newClass.pdfSize,
      pages: newClass.pages,
      date: newClass.date,
      url: newClass.pdfUrl
    });
  }

  await writeDb(db);
  res.json({ success: true, data: newClass });
});

app.delete('/api/phase2/gd-classes/:classId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  const masterBatch = (db.phase2 || []).find(b => b.id === 'phase2_1');
  if (gdBatch) {
    gdBatch.gdClasses = (gdBatch.gdClasses || []).filter(c => c.id !== req.params.classId);
    gdBatch.youtubeVideos = (gdBatch.youtubeVideos || []).filter(v => !v.id.includes(req.params.classId));
    gdBatch.classPdfs = (gdBatch.classPdfs || []).filter(p => !p.id.includes(req.params.classId));
  }
  if (masterBatch) {
    masterBatch.youtubeVideos = (masterBatch.youtubeVideos || []).filter(v => !v.id.includes(req.params.classId));
    masterBatch.classPdfs = (masterBatch.classPdfs || []).filter(p => !p.id.includes(req.params.classId));
  }
  await writeDb(db);
  return res.json({ success: true, message: 'Class deleted successfully' });
});

app.post('/api/phase2/srt-scenarios', requireAdmin, async (req, res) => {
  const db = await readDb();
  const newScenario = {
    id: 'srt_' + Date.now(),
    situation: req.body.situation || '',
    options: req.body.options || [],
    bestAnswer: Number(req.body.bestAnswer) || 0,
    olq: req.body.olq || 'Effective Intelligence',
    explanation: req.body.explanation || ''
  };
  db.srtScenarios = db.srtScenarios || [];
  db.srtScenarios.push(newScenario);
  await writeDb(db);
  res.json({ success: true, data: newScenario });
});

app.post('/api/phase2/:batchId/topics', requireAdmin, async (req, res) => {
  const db = await readDb();
  const batch = (db.phase2 || []).find(b => b.id === req.params.batchId);
  if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });

  batch.gdTopics = batch.gdTopics || [];
  const newTopic = {
    id: 'gdt_' + Date.now(),
    title: req.body.title || 'New GD Topic',
    category: req.body.category || 'Defence',
    introduction: req.body.introduction || '',
    pros: req.body.pros || [],
    cons: req.body.cons || [],
    conclusion: req.body.conclusion || ''
  };
  batch.gdTopics.push(newTopic);
  await writeDb(db);
  res.json({ success: true, data: newTopic });
});

// Folder 1: YouTube Video Classes for Phase-2 Batches (GD + SRT)
app.post('/api/phase2/:batchId/videos', requireAdmin, async (req, res) => {
  const db = await readDb();
  const batch = (db.phase2 || []).find(b => b.id === req.params.batchId);
  if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });

  const { title, youtubeUrl, topic, notes } = req.body;
  if (!title || !youtubeUrl) {
    return res.status(400).json({ success: false, message: 'Title and YouTube URL are required' });
  }

  const ytId = extractYoutubeId(youtubeUrl);
  const ytThumbs = getYoutubeThumbnail(ytId);
  const newVideo = {
    id: 'vid_' + Date.now(),
    title: title.trim(),
    topic: topic || 'GD & SRT Strategy',
    youtubeUrl: youtubeUrl.trim(),
    youtubeId: ytId || 'ysz5S6PUM-U',
    thumbnail: ytThumbs.thumbnail,
    hqThumbnail: ytThumbs.hqThumbnail,
    date: new Date().toISOString().split('T')[0],
    notes: notes || 'Official discussion points, speaking framework, and arguments.'
  };

  batch.youtubeVideos = batch.youtubeVideos || [];
  batch.youtubeVideos.unshift(newVideo); // newest video on top

  // Also auto-sync to phase2_gd_yt if uploaded to phase2_1
  const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  if (gdBatch && batch.id === 'phase2_1') {
    gdBatch.youtubeVideos = gdBatch.youtubeVideos || [];
    gdBatch.youtubeVideos.unshift(newVideo);
    gdBatch.gdClasses = gdBatch.gdClasses || [];
    gdBatch.gdClasses.unshift({
      id: 'cls_' + newVideo.id,
      title: newVideo.title,
      topic: newVideo.topic,
      date: newVideo.date,
      youtubeUrl: newVideo.youtubeUrl,
      youtubeId: newVideo.youtubeId,
      thumbnail: ytThumbs.thumbnail,
      hqThumbnail: ytThumbs.hqThumbnail,
      pdfTitle: newVideo.title + ' Notes.pdf',
      pdfUrl: '/uploads/pdfs/phase2_gd_guide.pdf',
      pdfSize: '3.5 MB',
      pages: 15,
      notes: newVideo.notes
    });
  }

  // If this batch has gdClasses, keep it synced
  if (Array.isArray(batch.gdClasses)) {
    batch.gdClasses.unshift({
      id: 'cls_' + newVideo.id,
      title: newVideo.title,
      topic: newVideo.topic,
      date: newVideo.date,
      youtubeUrl: newVideo.youtubeUrl,
      youtubeId: newVideo.youtubeId,
      thumbnail: ytThumbs.thumbnail,
      hqThumbnail: ytThumbs.hqThumbnail,
      pdfTitle: newVideo.title + ' Notes.pdf',
      pdfUrl: '/uploads/pdfs/phase2_gd_guide.pdf',
      pdfSize: '3.5 MB',
      pages: 15,
      notes: newVideo.notes
    });
  }

  await writeDb(db);
  res.json({ success: true, message: 'YouTube video class added permanently to folder', data: newVideo });
});

app.delete('/api/phase2/:batchId/videos/:videoId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const batch = (db.phase2 || []).find(b => b.id === req.params.batchId);
  if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });

  const targetId = req.params.videoId;
  batch.youtubeVideos = (batch.youtubeVideos || []).filter(v => v.id !== targetId);
  if (Array.isArray(batch.gdClasses)) {
    batch.gdClasses = batch.gdClasses.filter(c => !c.id.includes(targetId));
  }

  // Also remove from synced batches if batch is phase2_1 or phase2_gd_yt
  if (batch.id === 'phase2_1' || batch.id === 'phase2_gd_yt') {
    const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
    const masterBatch = (db.phase2 || []).find(b => b.id === 'phase2_1');
    if (gdBatch && batch.id !== 'phase2_gd_yt') {
      gdBatch.youtubeVideos = (gdBatch.youtubeVideos || []).filter(v => v.id !== targetId && !v.id.includes(targetId));
      if (Array.isArray(gdBatch.gdClasses)) {
        gdBatch.gdClasses = gdBatch.gdClasses.filter(c => !c.id.includes(targetId));
      }
    }
    if (masterBatch && batch.id !== 'phase2_1') {
      masterBatch.youtubeVideos = (masterBatch.youtubeVideos || []).filter(v => v.id !== targetId && !v.id.includes(targetId));
    }
  }

  await writeDb(db);
  res.json({ success: true, message: 'Video removed from folder successfully' });
});

// Folder 2: PDF Study Materials & Notes for Phase-2 Batches (GD + SRT)
app.post('/api/phase2/:batchId/pdfs', requireAdmin, ...withUpload(upload.single('pdfFile')), async (req, res) => {
  const db = await readDb();
  const batch = (db.phase2 || []).find(b => b.id === req.params.batchId);
  if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });

  const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  const { title, pages, existingPdfUrl, topic } = req.body;
  let finalUrl = existingPdfUrl || '/uploads/pdfs/phase2_gd_guide.pdf';
  let finalTitle = title || 'Phase-II GD & SRT Study Notes.pdf';
  let finalSize = '4.2 MB';

  if (req.file) {
    finalUrl = req.file.url;
    finalSize = (req.file.size / (1024 * 1024)).toFixed(1) + ' MB';
    if (!title) finalTitle = req.file.originalname;
  }

  const newPdf = {
    id: 'p2pdf_' + Date.now(),
    title: finalTitle.trim(),
    topic: topic || 'GD & SRT Material',
    size: finalSize,
    pages: Number(pages) || 20,
    date: new Date().toISOString().split('T')[0],
    url: finalUrl
  };

  batch.classPdfs = batch.classPdfs || [];
  batch.classPdfs.unshift(newPdf); // newest PDF on top

  // Also auto-sync to phase2_gd_yt if uploaded to phase2_1
  if (gdBatch && batch.id !== 'phase2_gd_yt') {
    gdBatch.classPdfs = gdBatch.classPdfs || [];
    gdBatch.classPdfs.unshift(newPdf);
  }

  await writeDb(db);
  res.json({ success: true, message: 'PDF study material uploaded permanently to folder', data: newPdf });
});

app.delete('/api/phase2/:batchId/pdfs/:pdfId', requireAdmin, async (req, res) => {
  const db = await readDb();
  const batch = (db.phase2 || []).find(b => b.id === req.params.batchId);
  if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });

  const targetId = req.params.pdfId;
  const pdfItem = (batch.classPdfs || []).find(p => p.id === targetId);
  if (pdfItem && pdfItem.url && pdfItem.url.startsWith('/uploads/pdfs/')) {
    const filename = path.basename(pdfItem.url);
    const filePath = path.join(__dirname, 'public/uploads/pdfs', filename);
    if (fs.existsSync(filePath) && !filePath.includes('phase2_gd_guide.pdf') && !filePath.includes('phase2_srt_scenarios.pdf')) {
      try { fs.unlinkSync(filePath); } catch (e) {}
    }
  }

  batch.classPdfs = (batch.classPdfs || []).filter(p => p.id !== targetId);

  // Also remove from synced batches
  const gdBatch = (db.phase2 || []).find(b => b.id === 'phase2_gd_yt');
  const masterBatch = (db.phase2 || []).find(b => b.id === 'phase2_1');
  if (gdBatch && batch.id !== 'phase2_gd_yt') {
    gdBatch.classPdfs = (gdBatch.classPdfs || []).filter(p => p.id !== targetId && !p.id.includes(targetId));
  }
  if (masterBatch && batch.id !== 'phase2_1') {
    masterBatch.classPdfs = (masterBatch.classPdfs || []).filter(p => p.id !== targetId && !p.id.includes(targetId));
  }

  await writeDb(db);
  res.json({ success: true, message: 'PDF removed from folder successfully' });
});

// 10. Current Affairs
app.get('/api/current-affairs', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.currentAffairs || { weekly: [], monthly: [] } });
});

app.post('/api/current-affairs', requireAdmin, async (req, res) => {
  const { type, title, date, summary, highlights, pdfUrl, pages, size, month, week, questionsCount, durationMins, isFreeDemo, badge } = req.body;
  const db = await readDb();
  db.currentAffairs = db.currentAffairs || { weekly: [], monthly: [] };

  if (type === 'monthly') {
    const item = {
      id: 'ca_m_' + Date.now(),
      month: month || 'November 2026',
      title: title || 'Monthly Defence Digest & Practice Set',
      date: date || 'Current Month Edition',
      summary: summary || '',
      size: size || '6.5 MB',
      pages: Number(pages) || 75,
      badge: badge || 'Monthly Edition',
      pdfUrl: pdfUrl || '/uploads/pdfs/ca_monthly_nov_2026.pdf'
    };
    db.currentAffairs.monthly.unshift(item);
    await writeDb(db);
    return res.json({ success: true, data: item });
  } else {
    const item = {
      id: 'ca_w_' + Date.now(),
      month: month || 'November 2026',
      week: week || 'Week 1',
      title: title || 'Weekly Defence & National Mock Test',
      date: date || 'Current Week',
      questionsCount: Number(questionsCount) || 30,
      durationMins: Number(durationMins) || 25,
      isFreeDemo: !!isFreeDemo,
      badge: isFreeDemo ? 'Free Demo Mock' : (badge || 'Batch Exclusive'),
      summary: summary || '',
      highlights: highlights || [],
      pdfUrl: pdfUrl || '/uploads/pdfs/ca_weekly_nov_w1.pdf'
    };
    db.currentAffairs.weekly.unshift(item);
    await writeDb(db);
    return res.json({ success: true, data: item });
  }
});

app.put('/api/current-affairs/:type/:id', requireAdmin, async (req, res) => {
  const { type, id } = req.params;
  const db = await readDb();
  db.currentAffairs = db.currentAffairs || { weekly: [], monthly: [] };
  const list = type === 'monthly' ? db.currentAffairs.monthly : db.currentAffairs.weekly;
  if (!list) return res.status(400).json({ success: false, message: 'Invalid current affairs type' });
  const index = list.findIndex(item => item.id === id);
  if (index === -1) return res.status(404).json({ success: false, message: 'Current affairs item not found' });
  list[index] = {
    ...list[index],
    ...req.body,
    id
  };
  await writeDb(db);
  res.json({ success: true, data: list[index] });
});

app.delete('/api/current-affairs/:type/:id', requireAdmin, async (req, res) => {
  const { type, id } = req.params;
  const db = await readDb();
  db.currentAffairs = db.currentAffairs || { weekly: [], monthly: [] };
  if (type === 'monthly') {
    db.currentAffairs.monthly = (db.currentAffairs.monthly || []).filter(item => item.id !== id);
  } else {
    db.currentAffairs.weekly = (db.currentAffairs.weekly || []).filter(item => item.id !== id);
  }
  await writeDb(db);
  res.json({ success: true });
});

// 11. OUR Selections (Slideshow)
app.get('/api/selections', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.selections || [] });
});

app.post('/api/selections', requireAdmin, ...withUpload(upload.single('candidatePhoto')), async (req, res) => {
  const db = await readDb();
  let imagePath = '/uploads/selections/1780648688032.png';
  if (req.file) {
    imagePath = req.file.url;
  } else if (req.body.image) {
    imagePath = req.body.image;
  }

  const newSelection = {
    id: 'sel_' + Date.now(),
    name: (req.body.name || 'Candidate Name').trim(),
    exam: (req.body.exam || 'Airforce Agniveer Vayu').trim(),
    intake: (req.body.intake || 'Intake 02/2027').trim(),
    post: (req.body.post || 'Airmen').trim(),
    rollNo: (req.body.rollNo || '').trim(),
    image: imagePath,
    quote: req.body.quote || 'Selection achieved with SKC Defence Academy!'
  };
  db.selections = db.selections || [];
  db.selections.unshift(newSelection);
  await writeDb(db);
  res.json({ success: true, data: newSelection });
});

app.delete('/api/selections/:id', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.selections = (db.selections || []).filter(s => s.id !== req.params.id);
  await writeDb(db);
  res.json({ success: true });
});

app.delete('/api/selections-all/clear', requireAdmin, async (req, res) => {
  const db = await readDb();
  db.selections = [];
  await writeDb(db);
  res.json({ success: true });
});

// 12. Users Management & Onboarding Auth
app.post('/api/users/auth', async (req, res) => {
  const { name, phone, email, targetExam, state } = req.body;
  const studentState = cleanState(state);
  const cleanName = (name || '').trim();
  const db = await readDb();
  db.users = db.users || [];

  // Check if admin login: name matches skcadmin2026 (case-insensitive)
  if (cleanName.toLowerCase() === 'skcadmin2026') {
    return res.json({
      success: true,
      isAdmin: true,
      adminPin: 'skcadmin2026',
      user: {
        id: 'usr_admin',
        name: 'SKC Admin',
        phone: '9876543210',
        email: 'Skcdefenceacademy@gmail.com',
        role: 'admin',
        purchasedCourses: ['course_1', 'course_2', 'course_3', 'phase2_1', 'phase2_2', 'ebook_1'],
        purchasedTests: ['pts_airforce', 'pts_navy', 'pts_icg', 'pts_army']
      }
    });
  }

  // Clean phone to 10 digits
  const cleanPhone = (phone || '').replace(/\D/g, '').slice(-10);

  // Pre-approved student list with automatic batch assignment (Strictly Student role)
  const PRE_APPROVED_STUDENTS = [
    { name: 'birendra', phone: '7379936348', batchId: 'phase2_1' }, // ₹99 Airforce GD + SRT Special Batch
    { name: 'manoj', phone: '8838180433', batchId: 'phase2_2' },   // ₹49 AIRFORCE SRT Special Batch
    { name: 'princi', phone: '9304762295', batchId: 'phase2_2' },  // ₹49 AIRFORCE SRT Special Batch
    { name: 'roli', phone: '8840996960', batchId: 'phase2_2' },    // ₹49 AIRFORCE SRT Special Batch
    { name: 'ajay', phone: '8651146620', batchId: 'phase2_1' },    // ₹99 Airforce GD + SRT Special Batch
    { name: 'radhe', phone: '7500050584', batchId: 'phase2_1' },   // ₹99 Airforce GD + SRT Special Batch
    { name: 'g manjunath', phone: '6304954454', batchId: 'phase2_1' }, // ₹99 Airforce GD + SRT Special Batch
    { name: 'manjunath', phone: '6304954454', batchId: 'phase2_1' },   // ₹99 Airforce GD + SRT Special Batch
    { name: 'ajit', phone: '6266519006', batchId: 'phase2_1' }         // ₹99 Airforce GD + SRT Special Batch
  ];

  // Match by 10-digit phone OR by trimmed lowercase name
  let user = db.users.find(u => {
    const uPhone = (u.phone || '').replace(/\D/g, '').slice(-10);
    const matchPhone = cleanPhone && uPhone && cleanPhone === uPhone;
    const matchName = cleanName && u.name && u.name.trim().toLowerCase() === cleanName.toLowerCase();
    return matchPhone || matchName;
  });

  const matchedPreApproved = PRE_APPROVED_STUDENTS.find(p => 
    (cleanPhone && p.phone === cleanPhone) ||
    (cleanName && p.name === cleanName.toLowerCase())
  );

  if (!user) {
    user = {
      id: 'usr_' + Date.now(),
      name: cleanName || (matchedPreApproved ? matchedPreApproved.name : 'Student'),
      phone: phone || (matchedPreApproved ? matchedPreApproved.phone : ''),
      email: email || '',
      targetExam: targetExam || (matchedPreApproved ? 'phase2' : 'Airforce'),
      state: studentState,
      role: 'student', // ALWAYS student!
      purchasedCourses: matchedPreApproved ? [matchedPreApproved.batchId] : [],
      purchasedTests: [],
      purchasedEbooks: [],
      joinedDate: new Date().toISOString().replace('T', ' ').substring(0, 16),
      pendingBatches: []
    };
    db.users.push(user);
    await writeDb(db);
  } else {
    // Ensure role is student (never admin)
    user.role = 'student';
    if (cleanPhone && !user.phone) user.phone = phone;
    if (cleanName && (!user.name || user.name === 'Student')) user.name = cleanName;
    if (targetExam) {
      user.targetExam = targetExam;
    }
    if (studentState) user.state = studentState;
    if (matchedPreApproved) {
      user.purchasedCourses = user.purchasedCourses || [];
      if (!user.purchasedCourses.includes(matchedPreApproved.batchId)) {
        user.purchasedCourses.push(matchedPreApproved.batchId);
      }
      user.targetExam = 'phase2';
    }
    await writeDb(db);
  }

  res.json({ success: true, isAdmin: false, user });
});

app.get('/api/users', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.users || [] });
});

app.post('/api/users/:id/grant', requireAdmin, async (req, res) => {
  const { type, itemId } = req.body; // type: course | test | ebook
  const db = await readDb();
  const user = (db.users || []).find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });

  if (type === 'course') {
    user.purchasedCourses = user.purchasedCourses || [];
    if (!user.purchasedCourses.includes(itemId)) user.purchasedCourses.push(itemId);
    user.pendingBatches = (user.pendingBatches || []).filter(p => (typeof p === 'string' ? p !== itemId : p.itemId !== itemId));
    (db.orders || []).forEach(o => {
      if ((o.userId === user.id || o.studentPhone === user.phone) && o.itemId === itemId && o.status === 'PENDING_APPROVAL') {
        o.status = 'GRANTED';
        o.approvedAt = new Date().toISOString().replace('T', ' ').substring(0, 16);
      }
    });
  } else if (type === 'test') {
    user.purchasedTests = user.purchasedTests || [];
    if (!user.purchasedTests.includes(itemId)) user.purchasedTests.push(itemId);
  } else if (type === 'ebook') {
    user.purchasedEbooks = user.purchasedEbooks || [];
    if (!user.purchasedEbooks.includes(itemId)) user.purchasedEbooks.push(itemId);
  }
  await writeDb(db);
  res.json({ success: true, user });
});

app.post('/api/users/:id/revoke', requireAdmin, async (req, res) => {
  const { type, itemId } = req.body;
  const db = await readDb();
  const user = (db.users || []).find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });

  if (type === 'course') {
    user.purchasedCourses = (user.purchasedCourses || []).filter(id => id !== itemId);
  } else if (type === 'test') {
    user.purchasedTests = (user.purchasedTests || []).filter(id => id !== itemId);
  } else if (type === 'ebook') {
    user.purchasedEbooks = (user.purchasedEbooks || []).filter(id => id !== itemId);
  }
  await writeDb(db);
  res.json({ success: true, user });
});

// 13. Orders & Payment Dashboard
app.get('/api/orders', async (req, res) => {
  const db = await readDb();
  res.json({ success: true, data: db.orders || [] });
});

// Approve Batch Enrollment Request (Admin only)
app.post('/api/orders/:id/approve', requireAdmin, async (req, res) => {
  const db = await readDb();
  const order = (db.orders || []).find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order / Request not found' });

  order.status = 'GRANTED';
  order.approvedAt = new Date().toISOString().replace('T', ' ').substring(0, 16);

  // Find user by userId, phone, or name
  let user = (db.users || []).find(u => 
    (order.userId && u.id === order.userId) ||
    (order.studentPhone && u.phone && u.phone === order.studentPhone) ||
    (order.studentName && u.name && u.name.toLowerCase() === order.studentName.toLowerCase())
  );

  if (user) {
    const itType = order.itemType || 'course';
    if (itType === 'course') {
      user.purchasedCourses = user.purchasedCourses || [];
      if (order.itemId && !user.purchasedCourses.includes(order.itemId)) {
        user.purchasedCourses.push(order.itemId);
      }
      user.pendingBatches = (user.pendingBatches || []).filter(p => (typeof p === 'string' ? p !== order.itemId : p.itemId !== order.itemId));
    } else if (itType === 'test') {
      user.purchasedTests = user.purchasedTests || [];
      if (order.itemId && !user.purchasedTests.includes(order.itemId)) {
        user.purchasedTests.push(order.itemId);
      }
    } else if (itType === 'ebook') {
      user.purchasedEbooks = user.purchasedEbooks || [];
      if (order.itemId && !user.purchasedEbooks.includes(order.itemId)) {
        user.purchasedEbooks.push(order.itemId);
      }
    }
  }

  await writeDb(db);
  res.json({ success: true, message: 'Batch permission granted successfully!', order, user });
});

// Reject Batch Enrollment Request (Admin only)
app.post('/api/orders/:id/reject', requireAdmin, async (req, res) => {
  const db = await readDb();
  const order = (db.orders || []).find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order / Request not found' });

  order.status = 'REJECTED';
  order.rejectedAt = new Date().toISOString().replace('T', ' ').substring(0, 16);

  let user = (db.users || []).find(u => 
    (order.userId && u.id === order.userId) ||
    (order.studentPhone && u.phone && u.phone === order.studentPhone) ||
    (order.studentName && u.name && u.name.toLowerCase() === order.studentName.toLowerCase())
  );

  if (user && user.pendingBatches) {
    user.pendingBatches = user.pendingBatches.filter(p => (typeof p === 'string' ? p !== order.itemId : p.itemId !== order.itemId));
  }

  await writeDb(db);
  res.json({ success: true, message: 'Join request rejected.', order });
});

// 14. Checkout & Join Request Submission
app.post('/api/checkout', async (req, res) => {
  const { userId, itemId, itemTitle, itemType, amount, gateway, paymentRef, studentName, studentPhone, studentEmail } = req.body;
  const db = await readDb();
  let user = (db.users || []).find(u => u.id === userId);
  if (!user && studentPhone) {
    user = (db.users || []).find(u => u.phone === studentPhone);
  }

  const orderId = 'ord_' + Math.floor(100000 + Math.random() * 900000);
  const now = new Date();
  const dateStr = now.toISOString().replace('T', ' ').substring(0, 16);

  const isCourse = (itemType === 'course');

  const newOrder = {
    id: orderId,
    userId: user ? user.id : (userId || ''),
    studentName: (user && user.name) ? user.name : (studentName || 'Candidate'),
    studentPhone: (user && user.phone) ? user.phone : (studentPhone || ''),
    studentEmail: (user && user.email) ? user.email : (studentEmail || ''),
    itemId: itemId,
    item: itemTitle,
    itemType: itemType || 'course',
    amount: Number(amount) || 0,
    gateway: gateway || 'UPI / QR',
    status: isCourse ? 'PENDING_APPROVAL' : 'SUCCESS',
    paymentRef: paymentRef || 'TXN' + Date.now(),
    date: dateStr
  };

  db.orders = db.orders || [];
  db.orders.unshift(newOrder);

  if (user) {
    if (isCourse) {
      // STRICT OWNER RULE: Paid batches MUST NOT unlock automatically without admin granting permission!
      user.pendingBatches = user.pendingBatches || [];
      user.pendingBatches = user.pendingBatches.filter(p => (typeof p === 'string' ? p !== itemId : p.itemId !== itemId));
      user.pendingBatches.push({
        orderId,
        itemId,
        itemTitle,
        amount: Number(amount) || 0,
        gateway: newOrder.gateway,
        paymentRef: newOrder.paymentRef,
        status: 'PENDING_APPROVAL',
        requestedAt: dateStr
      });
    } else if (itemType === 'test') {
      user.purchasedTests = user.purchasedTests || [];
      if (!user.purchasedTests.includes(itemId)) user.purchasedTests.push(itemId);
    } else if (itemType === 'ebook') {
      user.purchasedEbooks = user.purchasedEbooks || [];
      if (!user.purchasedEbooks.includes(itemId)) user.purchasedEbooks.push(itemId);
    }
  }

  await writeDb(db);
  res.json({
    success: true,
    requiresApproval: isCourse,
    order: newOrder,
    user
  });
});

// 15. Dynamic PDF Watermarking Engine (Piracy Protection + Failsafe Lookup)
function resolvePdfFilePath(rawFileParam) {
  let decoded = String(rawFileParam || '');
  try { decoded = decodeURIComponent(decoded); } catch (e) {}
  const baseName = path.basename(decoded);
  const dirs = [path.join(UPLOADS_DIR, 'pdfs'), path.join(UPLOADS_DIR, 'srt_pdfs')];
  const candidates = [
    baseName,
    baseName.replace(/ /g, '_'),
    baseName.replace(/_/g, ' ')
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const c of candidates) {
      const candidatePath = path.join(dir, c);
      if (fs.existsSync(candidatePath)) return candidatePath;
    }
    // Case-insensitive & whitespace-normalized fallback scan
    const normTarget = baseName.toLowerCase().replace(/\s+/g, '');
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      if (entry.toLowerCase() === baseName.toLowerCase() || entry.toLowerCase().replace(/\s+/g, '') === normTarget) {
        return path.join(dir, entry);
      }
    }
  }
  return null;
}

function toWinAnsiSafe(str, fallback = 'SKC DEFENCE') {
  const cleaned = String(str || '').replace(/[^\x20-\x7E]/g, '').trim();
  return cleaned || fallback;
}


// Download the test file itself (SRT/HTML mock ya PDF) as an attachment,
// taaki student test screen se wahi test phone me save kar sake. Sirf
// apni Blob storage ya /uploads path allowed hai (open proxy nahi).
app.get('/api/test/download', async (req, res) => {
  try {
    const fileStr = String(req.query.file || '');
    if (!fileStr) return res.status(400).send('File parameter missing');
    let bytes = null;
    let ext = '.html';
    if (/^https:\/\//.test(fileStr)) {
      const url = new URL(fileStr);
      if (!/\.public\.blob\.vercel-storage\.com$/.test(url.hostname)) {
        return res.status(400).send('Invalid file source');
      }
      const resp = await fetch(url);
      if (!resp.ok) return res.status(404).send('Test file not found');
      bytes = Buffer.from(await resp.arrayBuffer());
      ext = path.extname(url.pathname) || '.html';
    } else if (fileStr.startsWith('/uploads/') && !fileStr.includes('..')) {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const resp = await fetch(`${proto}://${host}${fileStr}`);
      if (!resp.ok) return res.status(404).send('Test file not found');
      bytes = Buffer.from(await resp.arrayBuffer());
      ext = path.extname(fileStr) || '.html';
    } else {
      return res.status(400).send('Invalid file source');
    }
    const safeName = String(req.query.name || 'SKC_Test').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'SKC_Test';
    res.set('Content-Type', ext === '.pdf' ? 'application/pdf' : 'text/html; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${safeName}${ext}"`);
    return res.send(bytes);
  } catch (err) {
    console.error('Test download failed:', err.message);
    return res.status(500).send('Download nahi ho paya, dobara try karo.');
  }
});

app.get('/api/pdf/download', async (req, res) => {
  try {
    const { file, studentName, studentPhone, studentId } = req.query;
    if (!file) return res.status(400).send('File parameter missing');

    // Source can be: a Blob URL (new uploads), a legacy /uploads/... path
    // (repo files, served as static on Vercel / from disk locally), or a
    // bare filename (legacy behaviour).
    let existingPdfBytes = null;
    let cleanFilename = '';
    const fileStr = String(file);
    if (/^https:\/\//.test(fileStr)) {
      const url = new URL(fileStr);
      if (!/\.public\.blob\.vercel-storage\.com$/.test(url.hostname)) {
        return res.status(400).send('Invalid PDF source');
      }
      const resp = await fetch(url);
      if (!resp.ok) return res.status(404).send('PDF file not found');
      existingPdfBytes = Buffer.from(await resp.arrayBuffer());
      cleanFilename = path.basename(url.pathname).replace(/["\r\n]/g, '');
    } else {
      const filePath = resolvePdfFilePath(fileStr);
      if (filePath && fs.existsSync(filePath)) {
        existingPdfBytes = fs.readFileSync(filePath);
        cleanFilename = path.basename(filePath).replace(/["\r\n]/g, '');
      } else if (fileStr.startsWith('/uploads/') && !fileStr.includes('..')) {
        // On Vercel the function bundle does not carry public/uploads;
        // fetch the static file from our own deployment instead.
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const resp = await fetch(`${proto}://${host}${fileStr}`);
        if (!resp.ok) return res.status(404).send('PDF file not found');
        existingPdfBytes = Buffer.from(await resp.arrayBuffer());
        cleanFilename = path.basename(fileStr).replace(/["\r\n]/g, '');
      } else {
        return res.status(404).send('PDF file not found');
      }
    }

    let outputBytes = existingPdfBytes;
    try {
      const pdfDoc = await PDFDocument.load(existingPdfBytes, { ignoreEncryption: true });
      const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pages = pdfDoc.getPages();

      const name = toWinAnsiSafe(studentName, 'SKC DEFENCE STUDENT');
      const phone = toWinAnsiSafe(studentPhone, 'VERIFIED ASPIRANT');
      const roll = toWinAnsiSafe(studentId, 'SKC-' + Math.floor(1000 + Math.random() * 9000));
      const footerNotice = `ANTI-PIRACY PROTECTED - LICENSED TO ${name} (${phone}) - DO NOT SHARE`;

      for (const page of pages) {
        const { width, height } = page.getSize();

        page.drawRectangle({
          x: 0,
          y: height - 16,
          width: width,
          height: 16,
          color: rgb(0.9, 0.15, 0.15),
          opacity: 0.85
        });
        page.drawText(footerNotice.substring(0, 85), {
          x: 20,
          y: height - 12,
          size: 7.5,
          font: font,
          color: rgb(1, 1, 1)
        });

        page.drawText('SKC DEFENCE ACADEMY', {
          x: Math.max(20, width / 2 - 200),
          y: Math.max(40, height / 2 - 50),
          size: 38,
          font: font,
          color: rgb(0.75, 0.15, 0.15),
          opacity: 0.14,
          rotate: degrees(45)
        });

        page.drawText(`LICENSED TO: ${name} [${roll}]`.substring(0, 60), {
          x: Math.max(20, width / 2 - 180),
          y: Math.max(20, height / 2 - 90),
          size: 20,
          font: font,
          color: rgb(0.1, 0.2, 0.5),
          opacity: 0.15,
          rotate: degrees(45)
        });

        page.drawText(`Watermark Verification ID: ${roll} - SKC Security Gate`.substring(0, 80), {
          x: 40,
          y: 12,
          size: 8,
          font: regularFont,
          color: rgb(0.6, 0.6, 0.6)
        });
      }

      outputBytes = Buffer.from(await pdfDoc.save());
    } catch (wmErr) {
      console.warn('Watermark skipped, serving original PDF:', wmErr.message);
      outputBytes = existingPdfBytes;
    }

    const safeDownloadName = `SKC_DEFENCE_${cleanFilename.replace(/\s+/g, '_')}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.setHeader('Content-Length', outputBytes.length);
    res.setHeader('Cache-Control', 'no-store');
    res.send(outputBytes);
  } catch (err) {
    console.error('PDF download error:', err);
    res.status(500).send('PDF download failed');
  }
});

// 15B. Admin Database Backup & Restore (Prevents Loss on Redeploy)
app.get('/api/admin/export-db', requireAdmin, async (req, res) => {
  try {
    const db = await readDb();
    const payload = JSON.stringify(db, null, 2);
    const dateTag = getIstDateStr();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="skc_backup_${dateTag}.json"`);
    res.send(payload);
  } catch (e) {
    res.status(500).json({ success: false, message: 'Failed to export database backup' });
  }
});

app.post('/api/admin/import-db', requireAdmin, async (req, res) => {
  try {
    const incoming = req.body && req.body.data ? req.body.data : req.body;
    if (!incoming || typeof incoming !== 'object' || !incoming.academy) {
      return res.status(400).json({ success: false, message: 'Invalid backup JSON file' });
    }
    await store.replaceDb(incoming);
    res.json({ success: true, message: 'Database restored successfully!' });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Failed to import database backup' });
  }
});

// 16. Multer File Uploads (Images & PDFs)
app.post('/api/upload', requireAdmin, ...withUpload(upload.single('file')), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });
  const relativeUrl = req.file.url;
  res.json({
    success: true,
    url: relativeUrl,
    filename: req.file.filename,
    originalName: req.file.originalname,
    size: (req.file.size / (1024 * 1024)).toFixed(2) + ' MB'
  });
});


// 16B. Direct browser -> Vercel Blob upload token (large PDFs bypass the
// 4.5MB function body limit). Admin pin required via header, same as
// every other admin route.
app.post('/api/upload/client-token', async (req, res) => {
  if (!BLOB_TOKEN) {
    return res.status(503).json({ success: false, message: 'File storage is not configured yet (BLOB_READ_WRITE_TOKEN missing).' });
  }
  try {
    const { handleUpload } = await import('@vercel/blob/client');
    const result = await handleUpload({
      token: BLOB_TOKEN,
      request: req,
      body: req.body,
      onBeforeGenerateToken: async (pathname) => {
        if (!isAdminRequest(req)) throw new Error('Access Denied: admin only');
        if (!pathname.startsWith('uploads/')) throw new Error('Invalid upload path');
        return {
          allowedContentTypes: [
            'application/pdf', 'text/html', 'image/png', 'image/jpeg',
            'image/webp', 'image/gif', 'application/octet-stream',
          ],
          maximumSizeInBytes: 200 * 1024 * 1024,
          addRandomSuffix: true,
        };
      },
      onUploadCompleted: async () => {
        // URL is returned to the browser, which sends it to the save
        // route; nothing to record here.
      },
    });
    res.json(result);
  } catch (err) {
    console.error('Client upload token failed:', err.message);
    res.status(400).json({ success: false, message: err.message || 'Upload token failed' });
  }
});

// 16C. Legacy uploads (31 Dec 2026 fix): purani files jo abhi bhi
// "/uploads/..." relative URL par hain, wo pehle Vercel rewrite se purani
// Render site par jaati thi — Render free tier slow wake + "Too Many
// Requests" (429) deta tha, isliye SRT mock kaale screen par atak jata tha.
// Ab ye files GitHub repo (jahan ye pehle se hain) se sahi content-type ke
// saath serve hoti hain aur CDN par cache hoti hain; Render par nirbharta
// khatm. Saath me admin migrate endpoint inhe Vercel Blob permanent storage
// par le jaakar DB ke URL badal deta hai, uske baad ye raasta sirf purane
// bache hue linkon ke liye safety-net rahega.
const LEGACY_UPLOAD_FOLDERS = new Set(['pdfs', 'selections', 'quizzes', 'courses', 'html_mocks', 'srt_mocks', 'srt_pdfs']);
const LEGACY_MIME = {
  '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
};
function legacyUploadPath(reqPath) {
  const m = /^\/uploads\/([a-z_]+)\/(.+)$/.exec(reqPath);
  if (!m || !LEGACY_UPLOAD_FOLDERS.has(m[1])) return null;
  const rel = decodeURIComponent(m[2]);
  if (!rel || rel.includes('..') || rel.startsWith('/')) return null;
  return `uploads/${m[1]}/${rel}`;
}
async function fetchLegacyUpload(relPath) {
  const encoded = relPath.split('/').map(encodeURIComponent).join('/');
  const sources = [
    `https://raw.githubusercontent.com/Panday260/skc-defence-academy/main/public/${encoded}`,
    `https://skc-defence-academy.onrender.com/${encoded}`,
  ];
  for (const src of sources) {
    try {
      const r = await fetch(src, { signal: AbortSignal.timeout(45000) });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
    } catch (_) { /* agla source try karo */ }
  }
  return null;
}
app.get('/uploads/:folder/*splat', async (req, res) => {
  const rel = legacyUploadPath(req.path);
  if (!rel) return res.status(404).send('Not found');
  const body = await fetchLegacyUpload(rel);
  if (!body) return res.status(404).send('Not found');
  res.set('Content-Type', LEGACY_MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream');
  res.set('Cache-Control', 'public, max-age=86400, s-maxage=31536000, immutable');
  res.send(body);
});

// Admin: legacy "/uploads/..." files ko ek-ek batch me Vercel Blob par
// migrate karke DB ke URL permanent Blob URL se badal do. Idempotent hai —
// jo URL pehle se Blob ka hai wo chhootta nahi; dobara chalane par sirf
// bachi hui files jaati hain. Ek call me ~25MB tak, taaki function timeout
// na ho. Data ka koi record delete/change nahi hota, sirf file ka pata
// badalta hai.
app.post('/api/admin/migrate-legacy-uploads', requireAdmin, async (req, res) => {
  if (!BLOB_TOKEN) return res.status(503).json({ success: false, message: 'Blob storage configured nahi hai.' });
  const db = await readDb();
  const found = new Set();
  for (const value of Object.values(db)) {
    const raw = JSON.stringify(value);
    for (const m of raw.matchAll(/"(\/uploads\/[a-z_]+\/[^"]+)"/g)) found.add(m[1]);
  }
  const pending = [...found].filter((u) => legacyUploadPath(u));
  const { put } = await import('@vercel/blob');
  const mapping = {};
  const failed = [];
  let bytes = 0;
  const batch = pending.slice(0, Math.min(12, Math.max(1, Number(req.body?.limit) || 12)));
  await Promise.all(batch.map(async (oldUrl) => {
    const rel = legacyUploadPath(oldUrl);
    const body = await fetchLegacyUpload(rel);
    if (!body) { failed.push(oldUrl); return; }
    const blob = await put(rel, body, {
      access: 'public', token: BLOB_TOKEN, addRandomSuffix: false, allowOverwrite: true,
      contentType: (LEGACY_MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream').split(';')[0],
    });
    mapping[oldUrl] = blob.url;
    bytes += body.length;
  }));
  if (Object.keys(mapping).length) {
    for (const [key, value] of Object.entries(db)) {
      let raw = JSON.stringify(value);
      const before = raw;
      for (const [oldUrl, newUrl] of Object.entries(mapping)) raw = raw.split(`"${oldUrl}"`).join(`"${newUrl}"`);
      if (raw !== before) db[key] = JSON.parse(raw);
    }
    await writeDb(db);
  }
  res.json({
    success: true,
    migrated: Object.keys(mapping).length,
    remaining: pending.length - Object.keys(mapping).length - failed.length,
    failed,
    mb: Math.round(bytes / 1024 / 1024 * 10) / 10,
  });
});

// 16D. Admin health/counts for cutover verification (no student details).
app.get('/api/admin/health', requireAdmin, async (req, res) => {
  const db = await readDb();
  const counts = {};
  for (const [key, value] of Object.entries(db)) {
    counts[key] = Array.isArray(value) ? value.length : typeof value;
  }
  res.json({
    success: true,
    data: {
      storageMode: store.mode,
      blobConfigured: !!BLOB_TOKEN,
      onVercel: IS_VERCEL,
      counts,
      ordersByStatus: (db.orders || []).reduce((acc, o) => {
        acc[o.status || 'UNKNOWN'] = (acc[o.status || 'UNKNOWN'] || 0) + 1;
        return acc;
      }, {}),
    },
  });
});

// Central error handler: a failed permanent save must surface as an API
// error (never a false "saved"). Express 5 forwards async rejections here.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof StoreConflictError || err.statusCode === 409) {
    return res.status(409).json({
      success: false,
      message: 'Ek aur save usi time par ho gaya. Kuch delete nahi hua hai — page refresh karke dobara try karo.',
    });
  }
  console.error('API error:', err.message);
  if (res.headersSent) return;
  res.status(err.statusCode || 500).json({
    success: false,
    message: 'Save nahi ho paya. Kuch delete nahi hua hai — dobara try karo.',
  });
});

// Catch-all: clean page URLs get the SPA shell; unknown API routes and
// missing static files get a real 404 instead of HTML.
const SPA_PAGE_PATHS = new Set([
  '/', '/home', '/current-affairs', '/paid-courses', '/free-test-series',
  '/our-selections', '/paid-test-series', '/ebooks', '/pyq-pdfs', '/syllabus',
  '/social-links', '/phase2', '/my-courses', '/admin-panel', '/login',
  '/course-classroom', '/phase2-classroom', '/quiz-portal',
  '/test-viewport', '/srt-viewport'
]);
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, message: 'API route not found' });
  }
  const cleanPath = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  if ((req.method === 'GET' || req.method === 'HEAD') && SPA_PAGE_PATHS.has(cleanPath)) {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(req.path)) {
    // Unknown clean URL: serve the shell, the client router lands on Home.
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  return res.status(404).send('Not found');
});

// Local / Render: run as a normal server. Vercel: api/index.js imports
// this app as a serverless function (no listen).
if (!IS_VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n======================================================`);
    console.log(`🚀 SKC DEFENCE ACADEMY SERVER RUNNING ON PORT ${PORT}`);
    console.log(`🌐 Local Access:   http://localhost:${PORT}`);
    console.log(`💾 Storage mode:   ${store.mode}${BLOB_TOKEN ? ' + Vercel Blob uploads' : ' + local uploads'}`);
    console.log(`======================================================\n`);
  });
}

export default app;
