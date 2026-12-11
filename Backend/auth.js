const crypto = require('crypto');
const { verifyPassword } = require('./db');

const SESSION_COOKIE_NAME = 'dinelink_staff_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function extractTokenFromRequest(req) {
  const authHeader = req.headers && req.headers.authorization;
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookies = parseCookies(req.headers && req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }

  // Fallback for WebSocket upgrade query param when cookie cannot be attached
  if (req.url && req.url.includes('?')) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const queryToken = parsed.searchParams.get('token');
      if (queryToken) return queryToken;
    } catch {
      // Ignore malformed URL
    }
  }

  return null;
}

function createAuthHelpers(db) {
  const findAdminStmt = db.prepare(`SELECT id, username, password_hash, role FROM admins WHERE username = ?`);
  const insertSessionStmt = db.prepare(`
    INSERT INTO staff_sessions (token_hash, admin_id, username, role, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const findSessionStmt = db.prepare(`
    SELECT token_hash, admin_id, username, role, expires_at
    FROM staff_sessions
    WHERE token_hash = ?
  `);
  const deleteSessionStmt = db.prepare(`DELETE FROM staff_sessions WHERE token_hash = ?`);
  const pruneExpiredStmt = db.prepare(`DELETE FROM staff_sessions WHERE expires_at <= ?`);

  function authenticateCredentials(username, password) {
    if (!username || !password) return null;
    const admin = findAdminStmt.get(String(username).trim());
    if (!admin) return null;
    if (!verifyPassword(String(password), admin.password_hash)) return null;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);

    db.transaction(() => {
      pruneExpiredStmt.run(now.toISOString());
      insertSessionStmt.run(
        tokenHash,
        admin.id,
        admin.username,
        admin.role,
        now.toISOString(),
        expiresAt.toISOString()
      );
    }).immediate();

    return {
      token,
      expiresAt: expiresAt.toISOString(),
      user: {
        id: admin.id,
        username: admin.username,
        role: admin.role
      }
    };
  }

  function verifyRequestSession(req) {
    const token = extractTokenFromRequest(req);
    if (!token) return null;

    const tokenHash = hashToken(token);
    const session = findSessionStmt.get(tokenHash);
    if (!session) return null;

    if (new Date(session.expires_at).getTime() <= Date.now()) {
      deleteSessionStmt.run(tokenHash);
      return null;
    }

    return {
      tokenHash,
      id: session.admin_id,
      username: session.username,
      role: session.role
    };
  }

  function revokeRequestSession(req) {
    const token = extractTokenFromRequest(req);
    if (!token) return;
    deleteSessionStmt.run(hashToken(token));
  }

  function requireAdmin(req, res, next) {
    const staff = verifyRequestSession(req);
    if (!staff) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.staff = staff;
    return next();
  }

  return {
    SESSION_COOKIE_NAME,
    SESSION_TTL_MS,
    authenticateCredentials,
    verifyRequestSession,
    revokeRequestSession,
    requireAdmin
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  createAuthHelpers,
  extractTokenFromRequest
};
