// Vercel serverless entry: all /api/* traffic is rewritten here
// (see vercel.json). The Express app itself lives in ../server.js and
// also runs standalone with `node server.js` for local / Render backup.
import app from '../server.js';

export default app;
