const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function initDatabase(options = {}) {
  const dbPath = options.dbPath || process.env.DB_PATH || path.join(__dirname, 'dinelink.db');
  const legacyJsonPath = options.legacyJsonPath !== undefined
    ? options.legacyJsonPath
    : process.env.DINELINK_DISABLE_LEGACY_MIGRATION === '1'
      ? null
      : path.join(__dirname, 'db.json');

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL,
      image TEXT NOT NULL DEFAULT 'img/standard.jpg',
      stock INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'Main Course',
      cooking_time INTEGER NOT NULL DEFAULT 15,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tags (
      name TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS tables (
      table_number INTEGER PRIMARY KEY,
      label TEXT,
      token_secret TEXT,
      token_version INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tabs (
      id TEXT PRIMARY KEY,
      table_number INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      customer_name TEXT NOT NULL DEFAULT 'Guest',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE SET NULL,
      table_number INTEGER NOT NULL,
      customer_name TEXT NOT NULL DEFAULT 'Guest',
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      order_id TEXT PRIMARY KEY,
      parent_order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      cooking_time INTEGER NOT NULL DEFAULT 15,
      unit_price INTEGER NOT NULL,
      qty INTEGER NOT NULL,
      line_total INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      cancel_reason TEXT,
      order_time TEXT NOT NULL,
      status_at TEXT NOT NULL,
      paid_at TEXT,
      archived_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_order_items_parent ON order_items(parent_order_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_archived ON order_items(archived_at);
    CREATE INDEX IF NOT EXISTS idx_order_items_status ON order_items(status);

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      table_number INTEGER NOT NULL,
      amount_due INTEGER NOT NULL,
      amount_received INTEGER NOT NULL,
      change_given INTEGER NOT NULL,
      method TEXT NOT NULL DEFAULT 'cash',
      recorded_by TEXT NOT NULL,
      business_day_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref_id TEXT,
      actor TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS service_requests (
      id TEXT PRIMARY KEY,
      table_id TEXT NOT NULL,
      order_item_id TEXT,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      resolved_by TEXT
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS business_days (
      id TEXT PRIMARY KEY,
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      expected_cash INTEGER NOT NULL DEFAULT 0,
      counted_cash INTEGER,
      variance INTEGER,
      closed_by TEXT,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      rating INTEGER NOT NULL,
      customer_name TEXT NOT NULL DEFAULT 'Guest',
      table_number TEXT,
      session_id TEXT,
      comment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  migrateFromJsonIfNeeded(db, legacyJsonPath);
  ensureDefaultAdmin(db);

  return db;
}

function migrateFromJsonIfNeeded(db, legacyJsonPath) {
  const alreadyMigrated = db.prepare(`SELECT value FROM meta WHERE key = 'migrated_from_json'`).get();
  if (alreadyMigrated) return;

  const hasData = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM products) +
      (SELECT COUNT(*) FROM admins) +
      (SELECT COUNT(*) FROM order_items) AS total
  `).get();

  if (hasData && hasData.total > 0) {
    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_from_json', 'skipped_existing')`).run();
    return;
  }

  if (!legacyJsonPath || !fs.existsSync(legacyJsonPath)) {
    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_from_json', 'no_json_found')`).run();
    return;
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(legacyJsonPath, 'utf-8'));
  } catch (err) {
    console.error('[DB] Failed to parse legacy db.json during migration:', err.message);
    return;
  }

  const now = new Date().toISOString();

  const migrateTx = db.transaction(() => {
    const insertAdmin = db.prepare(`
      INSERT OR IGNORE INTO admins (id, username, password_hash, role, created_at)
      VALUES (?, ?, ?, 'admin', ?)
    `);
    for (const admin of raw.admins || []) {
      if (!admin || !admin.username || !admin.password) continue;
      insertAdmin.run(
        String(admin.id || crypto.randomUUID()),
        String(admin.username),
        hashPassword(admin.password),
        now
      );
    }

    const insertTag = db.prepare(`INSERT OR IGNORE INTO tags (name) VALUES (?)`);
    for (const tag of raw.tags || []) {
      if (tag && tag.name) insertTag.run(String(tag.name));
    }

    const insertProduct = db.prepare(`
      INSERT OR REPLACE INTO products (id, name, description, price, image, stock, category, cooking_time, tags_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of raw.products || []) {
      if (!p || p.id === undefined) continue;
      insertProduct.run(
        String(p.id),
        String(p.name || ''),
        String(p.description || ''),
        Math.round(Number(p.price) || 0),
        String(p.image || 'img/standard.jpg'),
        Math.round(Number(p.stock) || 0),
        String(p.category || 'Main Course'),
        Math.round(Number(p.cookingTime) || 15),
        JSON.stringify(Array.isArray(p.tags) ? p.tags : []),
        now,
        now
      );
    }

    const insertTab = db.prepare(`
      INSERT OR IGNORE INTO tabs (id, table_number, session_id, customer_name, status, created_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertOrder = db.prepare(`
      INSERT OR IGNORE INTO orders (id, tab_id, table_number, customer_name, session_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertItem = db.prepare(`
      INSERT OR IGNORE INTO order_items (
        order_id, parent_order_id, product_id, name, description, image, category,
        cooking_time, unit_price, qty, line_total, status, cancel_reason,
        order_time, status_at, paid_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const o of raw.orders || []) {
      if (!o || !o.id) continue;
      const orderId = String(o.id);
      const tableNum = parseInt(o.tableNumber, 10) || 0;
      const sessionId = String(o.sessionId || orderId);
      const customerName = String(o.customerName || 'Guest');
      const createdAt = o.createdAt || now;

      insertTab.run(orderId, tableNum, sessionId, customerName, 'open', createdAt, null);
      insertOrder.run(orderId, orderId, tableNum, customerName, sessionId, createdAt);

      for (const item of o.items || []) {
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const storedValue = Math.round(Number(item.price) || 0);
        const unitPrice = Math.max(0, Math.round(storedValue / qty));
        const lineTotal = unitPrice * qty;
        insertItem.run(
          String(item.orderId || `item_${crypto.randomUUID()}`),
          orderId,
          String(item.id || ''),
          String(item.name || ''),
          String(item.description || ''),
          String(item.image || ''),
          String(item.category || ''),
          Math.round(Number(item.cookingTime) || 15),
          unitPrice,
          qty,
          lineTotal,
          String(item.status || 'pending'),
          item.cancelReason || null,
          item.orderTime || createdAt,
          item.statusAt || item.orderTime || createdAt,
          item.paidAt || null,
          null
        );
      }
    }

    for (const h of raw.history || []) {
      if (!h) continue;
      const tableNum = parseInt(h.tableNumber, 10) || 0;
      const sessionId = String(h.sessionId || 'legacy');
      const parentOrderId = `${tableNum}_${sessionId}`;
      const orderTime = h.orderTime || h.paidAt || now;
      const paidAt = h.paidAt || null;
      const archivedAt = h.archivedAt || paidAt || orderTime;
      const qty = Math.max(1, parseInt(h.qty, 10) || 1);
      const unitPrice = Math.round(Number(h.price) || 0);
      const lineTotal = unitPrice * qty;

      insertTab.run(parentOrderId, tableNum, sessionId, String(h.customerName || 'Guest'), 'closed', orderTime, archivedAt);
      insertOrder.run(parentOrderId, parentOrderId, tableNum, String(h.customerName || 'Guest'), sessionId, orderTime);
      insertItem.run(
        String(h.orderId || `hist_${crypto.randomUUID()}`),
        parentOrderId,
        String(h.id || ''),
        String(h.name || ''),
        String(h.description || ''),
        String(h.image || ''),
        String(h.category || ''),
        Math.round(Number(h.cookingTime) || 15),
        unitPrice,
        qty,
        lineTotal,
        String(h.status || 'paid'),
        h.cancelReason || null,
        orderTime,
        h.statusAt || paidAt || orderTime,
        paidAt,
        archivedAt
      );
    }

    const insertFeedback = db.prepare(`
      INSERT OR IGNORE INTO feedback (id, rating, customer_name, table_number, session_id, comment, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const fb of raw.feedback || []) {
      if (!fb) continue;
      insertFeedback.run(
        String(fb.id || `fb_${crypto.randomUUID()}`),
        Math.max(1, Math.min(5, parseInt(fb.rating, 10) || 5)),
        String(fb.customerName || 'Guest'),
        fb.tableNumber !== undefined && fb.tableNumber !== null ? String(fb.tableNumber) : null,
        fb.sessionId ? String(fb.sessionId) : null,
        String(fb.comment || ''),
        fb.createdAt || now
      );
    }

    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_from_json', ?)`).run(now);
  });

  migrateTx();
  console.log('[DB] Migrated legacy db.json into SQLite successfully');
}

function ensureDefaultAdmin(db) {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM admins`).get();
  if (row.cnt > 0) return;

  const username = process.env.DINELINK_ADMIN_USER || 'admin';
  const password = process.env.DINELINK_ADMIN_PASSWORD || 'admin';
  db.prepare(`
    INSERT INTO admins (id, username, password_hash, role, created_at)
    VALUES (?, ?, ?, 'admin', ?)
  `).run('1', username, hashPassword(password), new Date().toISOString());

  if (!process.env.DINELINK_ADMIN_PASSWORD) {
    console.warn('[Auth] Seeded default admin user (change password before production use).');
  }
}

module.exports = {
  initDatabase,
  hashPassword,
  verifyPassword
};
