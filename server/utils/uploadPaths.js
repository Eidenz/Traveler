// server/utils/uploadPaths.js
// One place that knows where uploaded files live on disk.
//
// The database stores upload locations as URL-style paths rooted at /uploads
// ('/uploads/documents/document-123.pdf'). UPLOADS_DIR lets tests (and
// alternative deployments) keep the files somewhere other than the bundled
// server/uploads directory — the same idea as DB_PATH for the database.

const path = require('path');

const UPLOADS_ROOT = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, '..', 'uploads');

/**
 * Absolute location on disk of a stored '/uploads/...' path.
 *
 * Returns null when the stored value is empty (link documents have no file)
 * or would resolve outside the uploads directory, so callers can never be
 * steered into touching anything else. fs.existsSync(null) is simply false.
 */
const resolveUpload = (storedPath) => {
  if (typeof storedPath !== 'string' || storedPath.trim() === '') return null;
  const relative = storedPath.replace(/^[\\/]*uploads[\\/]+/, '');
  if (relative === storedPath) return null; // not an /uploads/... path
  const absolute = path.resolve(UPLOADS_ROOT, relative);
  if (!absolute.startsWith(UPLOADS_ROOT + path.sep)) return null;
  return absolute;
};

module.exports = { UPLOADS_ROOT, resolveUpload };
